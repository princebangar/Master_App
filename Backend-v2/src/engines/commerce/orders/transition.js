import mongoose from 'mongoose';
import { ApiError } from '../../../platform/errors/ApiError.js';
import { ACTORS, allowedFrom, isKnownStatus, isTerminal } from './orderStatus.js';
import { announceTransition } from './orderEvents.js';

/**
 * Move an order to a new status, atomically.
 *
 * THE RACE THIS CLOSES. The old code loaded the order, set `order.orderStatus` in memory and
 * called save(). Two actors acting at the same moment (the customer cancelling as the
 * restaurant accepts; two kitchen staff both tapping Accept; a timeout sweep against a late
 * accept) each started from the same status and both "succeeded", the last write winning and
 * the other's side effects (refund, rider dispatch, notification) already fired.
 *
 * Here the status check and the status change are ONE conditional MongoDB update: "set it to X
 * only if it is currently one of the statuses this actor may move it from". Exactly one of two
 * competing updates matches; the other matches nothing and is told what the order is now.
 * The audit row (`statusHistory`) is written by the same update, with `from` read from the
 * document as it was, so history can never disagree with what really happened.
 *
 * IDEMPOTENT. Asking for the status the order is already in (a double tap, a retry after a
 * timeout, a second staff member pressing the same button) is success with `changed: false`,
 * never an error and never a second set of side effects: the caller runs side effects only when
 * `changed` is true.
 *
 * @param {import('mongoose').Model} Order
 * @param {object} args
 * @param {string} args.orderId     Mongo _id
 * @param {string} args.to          target orderStatus
 * @param {{role: string, id?: string}} args.actor
 * @param {object} [args.scope]     extra filter that must match, e.g. { restaurantId } for a
 *                                  restaurant or { 'dispatch.deliveryPartnerId': riderId } for a
 *                                  rider. An order outside the scope is "not found", so one
 *                                  restaurant cannot learn that another's order exists.
 * @param {string} [args.note]
 * @param {object} [args.set]       more fields to set in the same update (deliveryState.*, ...)
 * @param {object} [args.require]   extra conditions on the order (e.g. the drop OTP is verified)
 * @param {string} [args.onlyFrom]  match only while the order is still in this exact status (see below)
 * @param {Date}   [args.now]
 * @returns {Promise<{ order: object, changed: boolean, from: string|null }>}
 */
export const transitionOrder = async (Order, { orderId, to, actor, scope = {}, note = '', set = {}, require: required = {}, onlyFrom = null, now = new Date() }) => {
    if (!mongoose.Types.ObjectId.isValid(String(orderId ?? ''))) throw ApiError.badRequest('Invalid order id');
    if (!isKnownStatus(to)) throw ApiError.badRequest(`Unknown order status '${to}'`);
    const role = String(actor?.role ?? '').toUpperCase();
    if (!Object.values(ACTORS).includes(role)) throw ApiError.forbidden('Not allowed');

    const _id = new mongoose.Types.ObjectId(String(orderId));
    const froms = allowedFrom(role, to);

    // The actor may never move an order to this status at all (a restaurant marking it delivered).
    if (!froms.length) throw ApiError.forbidden(`${role === ACTORS.DELIVERY_PARTNER ? 'Delivery partners' : 'This role'} cannot set an order to '${to}'.`);

    const byId = actor?.id && mongoose.Types.ObjectId.isValid(String(actor.id)) ? new mongoose.Types.ObjectId(String(actor.id)) : null;

    // `note` comes from the client: $literal stops a value that starts with "$" being read as a field path.
    const entry = {
        at: now,
        byRole: role,
        ...(byId ? { byId } : {}),
        from: '$orderStatus', // the document's status BEFORE this update
        to,
        note: { $literal: String(note ?? '').slice(0, 500) },
    };

    const updated = await Order.findOneAndUpdate(
        // `onlyFrom`: the caller decided (a cancellation fee, say) on the order as it stood in THIS status; if it has moved on
        // since, nothing matches and the caller re-reads and decides again rather than applying a stale decision.
        { _id, ...scope, ...required, orderStatus: { $in: onlyFrom ? froms.filter((f) => f === onlyFrom) : froms } },
        [{
            $set: {
                orderStatus: to,
                statusHistory: { $concatArrays: [{ $ifNull: ['$statusHistory', []] }, [entry]] },
                updatedAt: now,
                ...Object.fromEntries(Object.entries(set).map(([k, v]) => [k, { $literal: v }])),
            },
        }],
        { new: true },
    ).lean();

    if (updated) {
        const last = updated.statusHistory[updated.statusHistory.length - 1];
        // The write is applied and visible; only now is it announced to sockets and push.
        announceTransition(updated, { from: last?.from ?? null, to, actor: { role } });
        return { order: updated, changed: true, from: last?.from ?? null };
    }

    // Nothing matched. Say why, from the order as it is now.
    const current = await Order.findOne({ _id, ...scope }).lean();
    if (!current) throw ApiError.notFound('Order not found');

    if (current.orderStatus === to) return { order: current, changed: false, from: current.orderStatus };

    for (const [path, want] of Object.entries(required)) {
        const have = path.split('.').reduce((o, k) => o?.[k], current);
        if (have !== want) throw ApiError.conflict(`This order cannot be moved to '${to}' yet.`, { code: 'PRECONDITION_FAILED' });
    }

    const message = isTerminal(current.orderStatus)
        ? `This order is already ${current.orderStatus.replaceAll('_', ' ')} and cannot be changed.`
        : `This order is '${current.orderStatus}' and cannot be moved to '${to}' by ${role === ACTORS.DELIVERY_PARTNER ? 'a delivery partner' : role.toLowerCase()}.`;
    throw ApiError.conflict(message, { code: 'ILLEGAL_TRANSITION', details: { current: current.orderStatus, requested: to } });
};
