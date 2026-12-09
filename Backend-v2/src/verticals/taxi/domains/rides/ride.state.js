import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { TaxiRide } from './ride.model.js';

/**
 * The ride state machine: ONE table of allowed moves and ONE function that makes a move.
 *
 * A move is a single conditional atomic update (`findOneAndUpdate` filtered on the current live status), and the history
 * entry is appended in the same update with a pipeline, so two simultaneous moves cannot both win, a move can never be
 * recorded without happening, and an entry never claims a `from` the ride was not in. The loser gets null from
 * `moveRide` and decides what that means (see `explainRefusal`).
 */
export const LIVE = Object.freeze({ SCHEDULED: 'scheduled', SEARCHING: 'searching', ACCEPTED: 'accepted', ARRIVING: 'arriving', STARTED: 'started', ARRIVED: 'arrived', COMPLETED: 'completed', CANCELLED: 'cancelled' });

/** What `status` shows for each live status (the old backend's pairing, which the apps and the admin lists rely on). */
export const STATUS_OF = Object.freeze({ scheduled: 'scheduled', searching: 'searching', accepted: 'accepted', arriving: 'accepted', started: 'ongoing', arrived: 'ongoing', completed: 'completed', cancelled: 'cancelled' });

/**
 * from -> allowed to. A driver may start straight from `accepted` (the old backend allowed skipping "arriving"; the
 * apps' own flow goes through it). Cancelling is allowed only before the trip starts, except an admin, who may end any
 * live ride (see ADMIN_EXTRA). `completed` and `cancelled` are final.
 */
export const TRANSITIONS = Object.freeze({
    scheduled: ['searching', 'cancelled'], // booked for later: it starts searching shortly before the time (see dispatch.releaseDueScheduled), or it is cancelled
    searching: ['accepted', 'cancelled'],
    accepted: ['arriving', 'started', 'cancelled', 'searching'], // searching again = the driver cancelled and the ride is reopened to dispatch
    arriving: ['started', 'cancelled', 'searching'],
    started: ['arrived', 'completed'],
    arrived: ['completed'],
    completed: [],
    cancelled: [],
});
export const ADMIN_EXTRA = Object.freeze({ started: ['cancelled'], arrived: ['cancelled'] });

export const isFinal = (live) => live === LIVE.COMPLETED || live === LIVE.CANCELLED;
export const canMove = (from, to, { admin = false } = {}) => (TRANSITIONS[from] || []).includes(to) || (admin && (ADMIN_EXTRA[from] || []).includes(to));
/** Every live status a ride may be in for it to move to `to` (the filter of the atomic update). */
export const fromStatesFor = (to, { admin = false } = {}) => Object.keys(TRANSITIONS).filter((from) => canMove(from, to, { admin }));

const lit = (v) => ({ $literal: v });
/** A pipeline update is NOT cast by the schema, so an id given as a string would be stored as a string and never match an ObjectId filter. */
const oidOf = (v) => (typeof v === 'string' && mongoose.Types.ObjectId.isValid(v) ? new mongoose.Types.ObjectId(v) : v);
const ID_FIELDS = new Set(['driverId', 'userId']);

/**
 * Move a ride, atomically. `from` is the list of live statuses the ride must be in (default: every state the table allows
 * to reach `to`); `where` adds conditions (the driver owning it, no driver yet ...); `set` / `unset` are the other fields
 * written in the same step. Returns the updated ride, or null when the ride was not in a state that allows the move (or
 * the extra conditions failed): nothing was written.
 */
export const moveRide = async ({ rideId, to, from, where = {}, set = {}, unset = [], actor = { role: 'system', id: null }, reason = '', at = new Date(), admin = false }) => {
    const fromStates = from || fromStatesFor(to, { admin });
    if (!fromStates.length) return null;
    const entry = { from: '$liveStatus', to: lit(to), actorRole: lit(actor.role), actorId: actor.id ? lit(oidOf(String(actor.id))) : lit(null), at: lit(at), reason: lit(String(reason || '').slice(0, 300)) };
    const values = Object.fromEntries(Object.entries({ ...set, liveStatus: to, status: STATUS_OF[to] }).map(([k, v]) => [k, lit(ID_FIELDS.has(k) ? oidOf(v) : v)]));
    const stages = [{ $set: { ...values, statusHistory: { $concatArrays: [{ $ifNull: ['$statusHistory', []] }, [entry]] } } }];
    // A finished ride no longer holds its passenger's "one live ride" slot.
    const toUnset = [...unset, ...(isFinal(to) ? ['activeKey'] : [])];
    if (toUnset.length) stages.push({ $unset: toUnset });
    return TaxiRide.findOneAndUpdate({ _id: rideId, liveStatus: { $in: fromStates }, ...where }, stages, { new: true });
};

/** After `moveRide` returned null: the error that says why (ride missing, or not in a state that allows the move). */
export const explainRefusal = async (rideId, to) => {
    const ride = await TaxiRide.findById(rideId).select('liveStatus status').lean();
    if (!ride) return ApiError.notFound('Ride not found');
    if (ride.liveStatus === to) return ApiError.conflict(`Ride is already ${to}`);
    return ApiError.conflict(`Ride cannot move from ${ride.liveStatus} to ${to}`);
};
