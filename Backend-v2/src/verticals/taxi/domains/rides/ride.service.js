import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { logger } from '../../../../platform/logger/logger.js';
import { nextSequence } from '../../../../core/counters/counter.js';
import { Customer } from '../../../../core/customers/customer.model.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { TaxiDriver } from '../people/drivers/driver.model.js';
import { TaxiRide, TaxiRideOffer, TaxiRideBid, TaxiCancellationDue, ACTIVE_STATUSES } from './ride.model.js';
import { TaxiVehicle } from '../catalog/models/vehicle.models.js';
import { BID_WAIT_MS, biddingOn, counterChoices, counterProblem } from './bidding.js';
import { moveRide, explainRefusal, LIVE } from './ride.state.js';
import { computeCancellationFee } from './fare.js';
import { normalizeStops, toLngLat, toLatLng } from './trip.js';
import { getBalance as walletBalance } from '../../../../core/wallet/customerWallet.js';
import { boostStepsFor } from './boost.js';
import { priceRangeFor, offerChange } from './priceRange.js';
import { passengerView, driverView, adminView, anonymousMarkerId, DRIVER_CARD_FIELDS } from './ride.views.js';
import { SEARCH_HARD_CAP_MS, LOCATION_FRESH_MS, SCHEDULE_MIN_LEAD_MS, SCHEDULE_MAX_AHEAD_MS, SCHEDULE_MAX_PER_USER } from './dispatch.service.js';
import { normalizeParcel, resolveGoods, newCode } from './parcel.js';
import { normalizeOutstationTrip } from './outstation.js';

/**
 * Passenger-side ride operations: booking, own rides, cancelling, who is nearby, feedback; plus the admin functions Slice
 * 3B puts routes on (`listRidesForAdmin`, `getRideForAdmin`, `adminCancelRide`).
 *
 * Booking is idempotent and atomic: a retried request (same Idempotency-Key) returns the ride it already created, and
 * "one live ride per passenger" is a unique index on `activeKey`, so two simultaneous bookings cannot both succeed.
 * Parcel delivery (serviceType 'parcel', delivery vehicles) rides on the same engine: see parcel.js for what differs.
 * What is NOT here yet and is refused with a clear message: scheduled rides, bidding, intercity, pooling, rental,
 * promo codes (Slice 5), and any payment beyond recording the chosen method (Slice 4).
 */
const NOT_YET = 'is not available yet.';
const money = (v) => Math.round(Number(v) * 100) / 100;

export const createRideService = ({ now = Date.now, events, fare, dispatch, settings, hooks = {}, log = logger }) => {
    const at = () => new Date(now());
    // Promo codes (Slice 5C): `hooks.applyPromo` / `hooks.releasePromo` are installed after the engine exists (operations/promos), so they are read at call time.
    const applyPromo = (args) => (hooks.applyPromo ? hooks.applyPromo(args) : Promise.reject(ApiError.badRequest('Promo codes are not available yet.')));
    const releasePromo = (args) => (hooks.releasePromo ? hooks.releasePromo(args).catch((err) => log.warn(`promo release failed for ${args.rideId}: ${err?.message}`)) : Promise.resolve());

    const ownRide = async (rideId, userId) => {
        if (!mongoose.Types.ObjectId.isValid(String(rideId))) throw ApiError.notFound('Ride not found');
        const ride = await TaxiRide.findOne({ _id: rideId, userId }).lean();
        if (!ride) throw ApiError.notFound('Ride not found'); // 404 for someone else's ride too: never confirm it exists
        return ride;
    };
    const driverFor = (ride) => (ride.driverId ? TaxiDriver.findById(ride.driverId).select(DRIVER_CARD_FIELDS).lean() : null);
    const viewFor = async (ride) => passengerView(ride, await driverFor(ride));

    const assertPassenger = async (userId) => {
        const c = await Customer.findById(userId).select('isActive deletedAt').lean();
        if (!c || c.deletedAt || c.isActive === false) throw ApiError.forbidden('Your account cannot book rides.');
    };

    /** The pickup time a passenger chose for a ride booked ahead, as a Date, or null for a ride that starts now. */
    const scheduleOf = (b) => {
        if (b.scheduledAt === undefined || b.scheduledAt === null || b.scheduledAt === '') return null;
        const when = new Date(b.scheduledAt);
        if (Number.isNaN(when.getTime())) throw ApiError.badRequest('Choose a valid pickup time.');
        const ahead = when.getTime() - now();
        if (ahead < SCHEDULE_MIN_LEAD_MS) throw ApiError.badRequest(`Choose a pickup time at least ${Math.round(SCHEDULE_MIN_LEAD_MS / 60000)} minutes from now, or book the ride for now.`);
        if (ahead > SCHEDULE_MAX_AHEAD_MS) throw ApiError.badRequest(`You can book a ride up to ${Math.round(SCHEDULE_MAX_AHEAD_MS / 86400000)} days ahead.`);
        return when;
    };

    const isParcel = (b) => String(b.serviceType || 'ride').toLowerCase() === 'parcel';
    const isOutstation = (b) => String(b.serviceType || 'ride').toLowerCase() === 'outstation';
    /** The outstation trip a request describes, checked against when it leaves and the admin's round-trip switch. */
    const outstationTripOf = async (b, leaveAt) => normalizeOutstationTrip({
        input: b.outstation, pickupAt: leaveAt,
        roundTripEnabled: settings.outstation ? (await settings.outstation()).roundTripEnabled : true,
    });
    const refuseUnsupported = (b) => {
        const service = String(b.serviceType || 'ride').toLowerCase();
        if (service !== 'ride' && service !== 'parcel' && service !== 'outstation') throw ApiError.badRequest(`${service} rides ${NOT_YET}`);
        if (b.intercity) throw ApiError.badRequest(`Intercity rides ${NOT_YET}`);
        if (String(b.bookingMode || 'normal').toLowerCase() !== 'normal') throw ApiError.badRequest(`Bidding rides ${NOT_YET}`);
        scheduleOf(b); // a scheduled pickup time is allowed; a bad one is refused here
        // A parcel is carried by a delivery vehicle, a passenger by a taxi: the two are never mixed.
        const transport = String(b.transport_type || (isParcel(b) ? 'delivery' : 'taxi')).toLowerCase(); // an outstation trip is carried by a taxi
        if (transport !== (isParcel(b) ? 'delivery' : 'taxi')) throw ApiError.badRequest(`${transport} rides ${NOT_YET}`);
    };

    const createRide = async ({ userId, body, idempotencyKey = '' }) => {
        await assertPassenger(userId);
        refuseUnsupported(body);
        const key = String(idempotencyKey || body.clientRequestId || '').trim().slice(0, 100) || undefined;
        if (key) {
            const prior = await TaxiRide.findOne({ userId, idempotencyKey: key }).lean();
            if (prior) return { ride: await viewFor(prior), replayed: true };
        }
        // A ride booked for later does not need the live-ride slot (it takes it when it starts), so a passenger on a ride may still book one.
        const live = scheduleOf(body) ? null : await TaxiRide.findOne({ activeKey: String(userId) }).lean();
        if (live) {
            // A retry of THIS booking whose first attempt finished between the check above and this one: the same ride, not a conflict.
            if (key && live.idempotencyKey === key) return { ride: await viewFor(live), replayed: true };
            throw ApiError.conflict('You already have a ride in progress.', { details: { rideId: String(live._id) } });
        }

        const vehicleTypeId = body.vehicleTypeId || body.vehicleTypeIds?.[0];
        if (!vehicleTypeId) throw ApiError.badRequest('Choose a vehicle type.');
        // A parcel: the people and the goods are checked (and the weight band priced from the database) before anything is priced or created.
        let parcelDoc = null; let goodsExtra = 0;
        if (isParcel(body)) {
            if (!body.parcel) throw ApiError.badRequest('Add the sender, the receiver and what you are sending.');
            const booker = await Customer.findById(userId).select('name phone').lean();
            const details = normalizeParcel(body.parcel, { bookerName: booker?.name || '', bookerPhone: booker?.phone || '' });
            const g = await resolveGoods({ goodsTypeId: body.parcel.goodsTypeId, weightSlotId: body.parcel.weightSlotId });
            goodsExtra = g.extra;
            parcelDoc = { ...details, goodsTypeId: g.goods._id, category: g.category, weightSlotId: g.slot?._id || null, weight: g.weight, extra: g.extra };
        }
        // An outstation trip: how it is made (one way / round trip, the days away) is checked first, then priced from the outstation rates.
        const outstationTrip = isOutstation(body) ? await outstationTripOf(body, scheduleOf(body) || at()) : null;
        const ctx = await fare.buildContext({ pickup: body.pickup, drop: body.drop, stops: body.stops, serviceLocationId: body.service_location_id || null, at: at(), outstation: Boolean(outstationTrip) });
        const priced = await fare.priceVehicle(ctx, vehicleTypeId, { transportType: parcelDoc ? 'delivery' : 'taxi', extra: goodsExtra, outstation: outstationTrip });
        if (!priced.available) throw ApiError.badRequest(parcelDoc ? 'This delivery vehicle is not available for this trip.' : outstationTrip ? 'This vehicle is not available for outstation trips from here.' : 'This vehicle type is not available for this trip.');

        const wanted = String(body.paymentMethod || 'cash').trim().toLowerCase();
        const method = wanted === 'cash' ? 'cash' : (wanted === 'online' || wanted === 'wallet') ? 'online' : null;
        if (!method) throw ApiError.badRequest('Choose cash or online payment.');
        // The receiver pays the driver in cash at the drop; an online payment is the sender's, made while booking.
        if (parcelDoc?.payer === 'receiver' && method !== 'cash') throw ApiError.badRequest('When the receiver pays, the payment is cash to the driver at the drop.');
        if (!priced.allowedPaymentMethods.includes(method)) throw ApiError.badRequest(`${method === 'cash' ? 'Cash' : 'Online'} payment is not accepted for this ride.`);

        // Slice 5C, promo codes. The code is checked first (a refused code costs nothing); everything that can fail is done BEFORE a use is
        // taken; the use is taken (atomically) right before the ride is created, with the ride's id, and given back if the creation fails.
        const promoCode = String(body.promo_code || '').trim();
        const promoContext = { zoneId: ctx.zone._id, serviceLocationId: ctx.serviceLocationId, vehicleTypeId: priced.vehicle._id, paymentMethod: method, at: ctx.at };
        if (promoCode) await applyPromo({ userId, code: promoCode, fare: priced.fare, context: promoContext });
        const snapshot = fare.snapshotFor(ctx, priced, { insurancePlanId: body.insurancePlanId || null });
        const cfg = await settings.transportRide();
        const maxMs = Math.min(cfg.maxSearchSeconds * 1000, SEARCH_HARD_CAP_MS);
        const seq = await nextSequence('taxi_ride_request');
        const rideId = new mongoose.Types.ObjectId();
        let promo = null;
        if (promoCode) promo = await applyPromo({ userId, code: promoCode, fare: priced.fare, context: promoContext, reserve: { rideId, idempotencyKey: key || '' } });
        const quotedPayable = promo ? promo.payable : priced.fare.total;
        // "Set a price that works for you": a price the passenger moved within the admin's range. Checked against the fare the rule gave, never trusted from the app.
        let fareOffer = 0;
        if (body.offeredFare !== undefined && body.offeredFare !== null) {
            try { fareOffer = offerChange(body.offeredFare, quotedPayable, await settings.bidRide()); } catch (err) {
                if (promo) await releasePromo({ rideId });
                throw ApiError.badRequest(err.message);
            }
        }
        const payable = money(quotedPayable + fareOffer);
        // Paying from the wallet: the balance must cover the fare now (it is taken when the ride completes), so a ride is never booked that cannot be paid.
        const payVia = wanted === 'wallet' ? 'wallet' : '';
        if (payVia === 'wallet' && Number(await walletBalance(userId)) + 1e-9 < payable) {
            if (promo) await releasePromo({ rideId });
            throw new ApiError(402, 'Your wallet balance is not enough for this ride. Add money or pay cash.', { code: 'INSUFFICIENT_FUNDS' });
        }
        if (fareOffer !== 0) snapshot.agreed_fare = payable; // what the ride is finally charged starts from the price the passenger chose
        if (promo) { snapshot.promo = { promoId: promo.promoId, code: promo.code, discount: promo.discount, fareBeforeDiscount: priced.fare.total, payable }; snapshot.agreed_fare = payable; }
        const t = at();
        const scheduledFor = scheduleOf(body);
        if (scheduledFor && (await TaxiRide.countDocuments({ userId, liveStatus: LIVE.SCHEDULED })) >= SCHEDULE_MAX_PER_USER) {
            if (promo) await releasePromo({ rideId });
            throw ApiError.conflict(`You can keep ${SCHEDULE_MAX_PER_USER} scheduled rides at a time. Cancel one to book another.`);
        }
        const doc = {
            _id: rideId, request_id: `TX${String(seq).padStart(6, '0')}`, userId, vehicleTypeId: priced.vehicle._id, vehicleTypeIds: [priced.vehicle._id],
            vehicleIconType: priced.vehicle.icon_types || '', vehicleIconUrl: priced.vehicle.map_icon || priced.vehicle.icon || '',
            service_location_id: ctx.serviceLocationId, zoneId: ctx.zone._id,
            pickupLocation: { type: 'Point', coordinates: toLngLat(ctx.from) }, dropLocation: { type: 'Point', coordinates: toLngLat(ctx.to) },
            pickupAddress: String(body.pickupAddress || '').slice(0, 300), dropAddress: String(body.dropAddress || '').slice(0, 300), stops: ctx.stops,
            estimatedDistanceMeters: Math.round(ctx.trip.distanceMeters), estimatedDurationMinutes: money(ctx.trip.durationMinutes), distanceSource: ctx.trip.source,
            fare: payable, baseFare: payable, fareOffer, fareSnapshot: snapshot, paymentMethod: method, paymentVia: payVia,
            ...(parcelDoc ? { serviceType: 'parcel', transport_type: 'delivery', parcel: parcelDoc, deliveryOtp: newCode() } : {}),
            ...(outstationTrip ? { serviceType: 'outstation', transport_type: 'taxi', outstation: { ...outstationTrip, fromAddress: String(body.pickupAddress || '').slice(0, 300), toAddress: String(body.dropAddress || '').slice(0, 300) } } : {}),
            status: scheduledFor ? 'scheduled' : 'searching', liveStatus: scheduledFor ? 'scheduled' : 'searching', otp: String(crypto.randomInt(1000, 10000)),
            statusHistory: [{ from: '', to: scheduledFor ? 'scheduled' : 'searching', actorRole: 'user', actorId: userId, at: t, reason: scheduledFor ? 'booked for later' : 'booked' }],
            // A ride booked for later has no search yet and does not take the passenger's one live-ride slot (they may ride now meanwhile): both start when the ride is released.
            ...(scheduledFor ? { scheduledFor, bookingMode: 'scheduled', dispatch: { round: 0, mode: cfg.dispatchMode, radiusKm: cfg.searchRadiusKm } }
                : { dispatch: { round: 0, lastRoundAt: t, searchStartedAt: t, searchExpiresAt: new Date(t.getTime() + maxMs), mode: cfg.dispatchMode, radiusKm: cfg.searchRadiusKm }, activeKey: String(userId) }),
            idempotencyKey: key,
        };
        let ride;
        try { ride = (await TaxiRide.create(doc)).toObject(); } catch (err) {
            if (promo) await releasePromo({ rideId }); // the ride was not created: the use goes back
            if (err?.code !== 11000) throw err;
            const again = key ? await TaxiRide.findOne({ userId, idempotencyKey: key }).lean() : null;
            if (again) return { ride: await viewFor(again), replayed: true };
            const other = await TaxiRide.findOne({ activeKey: String(userId) }).lean();
            throw ApiError.conflict('You already have a ride in progress.', { details: { rideId: other ? String(other._id) : null } });
        }
        if (scheduledFor) {
            events.emit('ride.scheduled', { rideId: String(ride._id), userId: String(userId), scheduledFor, ride });
            return { ride: await viewFor(ride), replayed: false };
        }
        events.emit('ride.requested', { rideId: String(ride._id), userId: String(userId), ride });
        await dispatch.dispatchRide(ride._id).catch((err) => log.warn(`first dispatch failed for ${ride._id}: ${err?.message}`));
        const fresh = await TaxiRide.findById(ride._id).lean();
        return { ride: await viewFor(fresh), replayed: false };
    };

    /** The quote, with the passenger's promo code (if any) judged by the same check the booking uses. */
    const quote = async ({ userId, promo_code = '', paymentMethod = '', serviceType = 'ride', outstation = null, scheduledAt = null, ...trip }) => {
        const code = String(promo_code || '').trim();
        const wanted = String(paymentMethod || '').trim().toLowerCase();
        const method = wanted === 'cash' ? 'cash' : (wanted === 'online' || wanted === 'wallet') ? 'online' : null;
        // An outstation quote is priced for the trip as described (one way, or the days away from the pickup time to the return time).
        const outstationTrip = String(serviceType || '').toLowerCase() === 'outstation' ? await outstationTripOf({ outstation }, scheduleOf({ scheduledAt }) || at()) : null;
        const out = await fare.quote({ ...trip, ...(outstationTrip ? { serviceType: 'outstation', outstation: outstationTrip } : {}), ...(code ? { promo: { userId, code, paymentMethod: method, evaluate: applyPromo } } : {}) });
        const bid = await settings.bidRide();
        for (const q of out.quotes) q.priceRange = q.available && q.payable ? priceRangeFor(q.payable, bid) : null; // what the "set your price" slider may cover
        return out;
    };

    const getRideForPassenger = async (rideId, userId) => viewFor(await ownRide(rideId, userId));

    const activeRideForPassenger = async (userId) => {
        const ride = await TaxiRide.findOne({ userId, status: { $in: ACTIVE_STATUSES } }).sort({ createdAt: -1 }).lean();
        return ride ? { ...(await viewFor(ride)), rideId: String(ride._id) } : null;
    };

    const CATEGORY = { ongoing: ['scheduled', 'searching', 'accepted', 'ongoing'], scheduled: ['scheduled'], completed: ['completed'], cancelled: ['cancelled'] };
    const listForPassenger = async (userId, { page = 1, limit = 20, category = 'all' } = {}) => {
        const filter = { userId, ...(CATEGORY[category] ? { status: { $in: CATEGORY[category] } } : {}) };
        const [rows, total] = await Promise.all([
            TaxiRide.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
            TaxiRide.countDocuments(filter),
        ]);
        const drivers = new Map((await TaxiDriver.find({ _id: { $in: rows.map((r) => r.driverId).filter(Boolean) } }).select(DRIVER_CARD_FIELDS).lean()).map((d) => [String(d._id), d]));
        return { results: rows.map((r) => passengerView(r, drivers.get(String(r.driverId)))), total, page, limit };
    };

    // ------------------------------------------------------------------------------------------------- raising the fare
    /** Passenger: add one step to the fare while no driver has accepted. Atomic on the fare it was judged against, so two taps cannot both pass the limit. */
    const boostFare = async ({ rideId, userId, amount }) => {
        const ride = await ownRide(rideId, userId);
        const add = Number(amount);
        const steps = boostStepsFor(ride);
        if (ride.liveStatus !== LIVE.SEARCHING || ride.driverId) throw ApiError.conflict('The fare can only be raised while we are still finding a driver.');
        if (!steps.includes(add)) throw ApiError.badRequest(steps.length ? `Choose one of: ${steps.map((s) => `₹${s}`).join(', ')}.` : 'The fare cannot be raised any more for this ride.');
        const moved = await TaxiRide.findOneAndUpdate(
            { _id: ride._id, userId, status: 'searching', liveStatus: LIVE.SEARCHING, driverId: null, fare: ride.fare },
            { $inc: { fare: add, baseFare: add, fareBoost: add } },
            { new: true },
        ).lean();
        if (!moved) throw ApiError.conflict('This ride changed a moment ago. Check it and try again.');
        events.emit('ride.fare_boosted', { rideId: String(moved._id), userId: String(userId), amount: add, fare: moved.fare, ride: moved });
        // a fresh round for drivers who have not been asked yet (those who already said no are not asked again)
        await dispatch.dispatchRide(moved._id).catch((err) => log.warn(`dispatch after a fare raise failed for ${moved._id}: ${err?.message}`));
        return { ride: await viewFor(await TaxiRide.findById(moved._id).lean()), added: add };
    };

    // ------------------------------------------------------------------------------------------------- bidding (counter-offers)
    const bidView = async (b, driverCache) => {
        let d = driverCache.get(String(b.driverId));
        if (!d) { d = await TaxiDriver.findById(b.driverId).select(DRIVER_CARD_FIELDS).lean(); driverCache.set(String(b.driverId), d); }
        return {
            id: String(b._id), amount: b.amount, expiresAt: b.expiresAt, expiresInSeconds: Math.max(0, Math.round((new Date(b.expiresAt).getTime() - at().getTime()) / 1000)),
            driver: d ? { name: d.name || 'Driver', rating: Number(d.rating) || 0, vehicle: [d.vehicleMake, d.vehicleModel].filter(Boolean).join(' '), vehicleNumber: d.vehicleNumber || '', photo: d.profile_picture || '' } : null,
            distanceMeters: Math.round(b.distanceMeters || 0),
        };
    };

    /** A driver who was offered the ride answers with a higher price. Replaces that driver's earlier counter. */
    const counterOffer = async ({ rideId, driverId, amount }) => {
        const ride = await TaxiRide.findById(rideId).lean();
        if (!ride) throw ApiError.notFound('Ride not found');
        if (ride.liveStatus !== LIVE.SEARCHING || ride.driverId) throw ApiError.conflict('This ride is no longer available.');
        const offer = await TaxiRideOffer.findOne({ rideId, driverId, status: { $in: ['offered', 'countered'] }, ...(false ? {} : {}) }).lean();
        if (!offer || (offer.status === 'offered' && new Date(offer.expiresAt) <= at())) throw ApiError.conflict('This request has expired or was taken by another driver.');
        const vehicle = await TaxiVehicle.findById(ride.vehicleTypeId).lean();
        const problem = counterProblem(vehicle, ride.fare, amount);
        if (problem) throw ApiError.badRequest(problem);
        const bid = await TaxiRideBid.findOneAndUpdate(
            { rideId, driverId },
            { $set: { amount: Number(amount), status: 'pending', expiresAt: new Date(at().getTime() + BID_WAIT_MS), respondedAt: null, distanceMeters: offer.distanceMeters || 0 } },
            { upsert: true, new: true },
        ).lean();
        // The driver's offer is answered (it will not lapse and send them to the next round of searching); the bid carries on.
        await TaxiRideOffer.updateOne({ _id: offer._id, status: 'offered' }, { $set: { status: 'countered', respondedAt: at() } });
        events.emit('ride.offer_closed', { rideId: String(rideId), driverIds: [String(driverId)], reason: 'countered' });
        events.emit('ride.bid_received', { rideId: String(rideId), userId: String(ride.userId), driverId: String(driverId), amount: bid.amount });
        return { bid: { id: String(bid._id), amount: bid.amount, expiresAt: bid.expiresAt, expiresInSeconds: Math.round(BID_WAIT_MS / 1000) } };
    };

    /** The counters waiting for the passenger on a ride that is still searching, cheapest first. */
    const listBids = async ({ rideId, userId }) => {
        const ride = await ownRide(rideId, userId);
        if (ride.liveStatus !== LIVE.SEARCHING || ride.driverId) return { results: [], fare: ride.fare, open: false };
        const rows = await TaxiRideBid.find({ rideId: ride._id, status: 'pending', expiresAt: { $gt: at() } }).sort({ amount: 1, createdAt: 1 }).limit(20).lean();
        const cache = new Map();
        return { results: await Promise.all(rows.map((b) => bidView(b, cache))), fare: ride.fare, open: true };
    };

    /** The passenger takes one counter: the fare becomes that price and that driver gets the ride. */
    const acceptBid = async ({ rideId, userId, bidId }) => {
        const ride = await ownRide(rideId, userId);
        if (ride.liveStatus !== LIVE.SEARCHING || ride.driverId) throw ApiError.conflict('This ride already has a driver or is no longer searching.');
        const bid = await TaxiRideBid.findOne({ _id: bidId, rideId: ride._id, status: 'pending', expiresAt: { $gt: at() } }).lean();
        if (!bid) throw ApiError.conflict('That offer has expired. Choose another one.');
        const diff = Math.round((bid.amount - ride.fare) * 100) / 100;
        if (diff < 0) throw ApiError.conflict('The fare changed. Ask the driver again.');
        // 1. the fare becomes the driver's price (once: only while it is still what the passenger saw)
        const priced = await TaxiRide.findOneAndUpdate(
            { _id: ride._id, userId, status: 'searching', liveStatus: LIVE.SEARCHING, driverId: null, fare: ride.fare },
            { $inc: { fare: diff, baseFare: diff, fareBoost: diff }, $set: { bidAmount: bid.amount, bidDriverId: bid.driverId } },
            { new: true },
        ).lean();
        if (!priced) throw ApiError.conflict('This ride changed a moment ago. Check it and try again.');
        const undo = () => TaxiRide.updateOne({ _id: ride._id, driverId: null }, { $inc: { fare: -diff, baseFare: -diff, fareBoost: -diff }, $unset: { bidAmount: 1, bidDriverId: 1 } });
        // 2. that driver's offer is opened for a moment and accepted for them (the same claim as a plain accept: the driver must still be free)
        await TaxiRideOffer.updateOne({ rideId: ride._id, driverId: bid.driverId, status: { $in: ['countered', 'offered', 'expired'] } }, { $set: { status: 'offered', expiresAt: new Date(at().getTime() + 30_000) } });
        try {
            await dispatch.acceptRide({ rideId: ride._id, driverId: bid.driverId });
        } catch (err) {
            await undo();
            await TaxiRideBid.updateOne({ _id: bid._id }, { $set: { status: 'expired' } });
            await TaxiRideOffer.updateOne({ rideId: ride._id, driverId: bid.driverId, status: 'offered' }, { $set: { status: 'closed' } });
            throw ApiError.conflict('That driver is no longer available. Choose another offer.');
        }
        await TaxiRideBid.updateOne({ _id: bid._id }, { $set: { status: 'accepted', respondedAt: at() } });
        await TaxiRideBid.updateMany({ rideId: ride._id, status: 'pending' }, { $set: { status: 'closed', respondedAt: at() } });
        return { ride: await viewFor(await TaxiRide.findById(ride._id).lean()), price: bid.amount };
    };

    /** The passenger says no to one counter (it disappears from their list; the driver is not asked again for this ride). */
    const rejectBid = async ({ rideId, userId, bidId }) => {
        const ride = await ownRide(rideId, userId);
        const r = await TaxiRideBid.updateOne({ _id: bidId, rideId: ride._id, status: 'pending' }, { $set: { status: 'rejected', respondedAt: at() } });
        return { rejected: r.modifiedCount > 0 };
    };

    /** What a driver needs to counter an offer: the prices they may ask for (empty when the vehicle takes no counters). */
    const counterChoicesForOffer = async (ride) => counterChoices(await TaxiVehicle.findById(ride.vehicleTypeId).lean(), ride.fare);

    // ------------------------------------------------------------------------------------------------- cancelling
    const recordDue = async (ride, fee) => {
        if (!(fee > 0)) return;
        await TaxiCancellationDue.updateOne({ rideId: ride._id }, { $setOnInsert: { userId: ride.userId, rideId: ride._id, amount: fee, status: 'pending' } }, { upsert: true });
    };

    /** Passenger cancel: only before the trip starts. A fee, if the fare rule asks for one, is recorded on the ride and as a pending due (Slice 4 collects it). */
    const cancelByPassenger = async ({ rideId, userId, reason = 'User cancelled' }) => {
        const ride = await ownRide(rideId, userId);
        if (ride.liveStatus === LIVE.CANCELLED) return { ride: await viewFor(ride), fee: ride.cancellation_charge || 0, replayed: true };
        if (['started', 'arrived', 'completed'].includes(ride.liveStatus)) throw ApiError.conflict('Ride cancellation is not allowed after the trip has started.');

        const { fee } = ride.driverId ? computeCancellationFee({ rule: ride.fareSnapshot?.rule || {}, ride, at: at() }) : { fee: 0 };
        const moved = await moveRide({
            rideId: ride._id, to: LIVE.CANCELLED, where: { userId },
            set: { cancelled_by: 'user', cancellation_reason: String(reason || 'User cancelled').trim().slice(0, 300), cancellation_time: at(), cancellation_charge: fee, cancellation_status: fee > 0 ? 'pending' : 'no_charge' },
            actor: { role: 'user', id: userId }, reason, at: at(),
        });
        if (!moved) {
            const err = await explainRefusal(ride._id, LIVE.CANCELLED);
            // Lost a race to "cancelled" itself: that is the answer the caller wanted.
            const cur = await TaxiRide.findById(ride._id).lean();
            if (cur?.liveStatus === LIVE.CANCELLED) return { ride: await viewFor(cur), fee: cur.cancellation_charge || 0, replayed: true };
            throw cur && ['started', 'arrived', 'completed'].includes(cur.liveStatus) ? ApiError.conflict('Ride cancellation is not allowed after the trip has started.') : err;
        }
        await recordDue(moved, fee);
        await dispatch.closeOffers(moved._id, 'cancelled');
        if (moved.driverId) await dispatch.releaseDriver(moved.driverId, moved._id);
        events.emit('ride.status', { rideId: String(moved._id), userId: String(userId), driverId: moved.driverId ? String(moved.driverId) : null, from: ride.liveStatus, to: LIVE.CANCELLED, status: moved.status, liveStatus: moved.liveStatus, ride: moved });
        events.emit('ride.cancelled', { rideId: String(moved._id), userId: String(userId), driverId: moved.driverId ? String(moved.driverId) : null, by: 'user', reason, fee, ride: moved });
        return { ride: await viewFor(moved), fee, replayed: false };
    };

    // ----------------------------------------------------------------------------------------- who is nearby
    /** Count, closest distance and ETA of drivers a passenger could be matched with, plus anonymous map markers: never a name, phone or id. */
    const availableDrivers = async ({ vehicleTypeId, lng, lat, serviceLocationId = null }) => {
        const point = toLatLng([lng, lat]);
        if (!point) throw ApiError.badRequest('A valid pickup location is required');
        const zone = await fare.zoneAt(point, serviceLocationId);
        const cfg = await settings.transportRide();
        const probe = { pickupLocation: { coordinates: [point.lng, point.lat] }, zoneId: zone?._id || null, vehicleTypeIds: vehicleTypeId ? [new mongoose.Types.ObjectId(String(vehicleTypeId))] : [], vehicleTypeId: null };
        const near = zone ? await dispatch.nearbyDrivers(probe, cfg.searchRadiusKm, 25, { crossZone: cfg.crossZone }) : [];
        const day = new Date(now()).toISOString().slice(0, 10);
        const drivers = near.map((d) => ({ id: anonymousMarkerId(d._id, day), location: d.location, vehicleTypeId: d.vehicleTypeId ? String(d.vehicleTypeId) : null, distanceMeters: Math.round(dispatch.distanceTo(probe, d)) }));
        const closest = drivers[0]?.distanceMeters ?? null;
        // the ride type lets the map draw each car as its own kind of vehicle
        return { drivers: drivers.map(({ id, location, vehicleTypeId }) => ({ id, location, vehicleTypeId })), totalDrivers: drivers.length, closestDriverDistanceMeters: closest, closestDriverEtaMinutes: closest === null ? null : Math.max(1, Math.round((closest / 1000 / 25) * 60)), allowedPaymentMethods: ['cash', 'online'], freshnessSeconds: LOCATION_FRESH_MS / 1000 };
    };

    const giveFeedback = async ({ rideId, userId, rating, comment = '' }) => {
        const ride = await ownRide(rideId, userId);
        if (ride.liveStatus !== LIVE.COMPLETED) throw ApiError.conflict('You can rate a ride after it is completed.');
        const r = await TaxiRide.updateOne({ _id: ride._id, userId, 'feedback.rating': { $exists: false } }, { $set: { feedback: { rating, comment: String(comment || '').slice(0, 500), at: at() } } });
        if (r.modifiedCount !== 1) throw ApiError.conflict('You have already rated this ride.');
        if (ride.driverId) await TaxiDriver.updateOne({ _id: ride.driverId }, [{ $set: { ratingCount: { $add: [{ $ifNull: ['$ratingCount', 0] }, 1] }, totalRatingScore: { $add: [{ $ifNull: ['$totalRatingScore', 0] }, rating] } } }, { $set: { rating: { $round: [{ $divide: ['$totalRatingScore', '$ratingCount'] }, 2] } } }]);
        return viewFor(await TaxiRide.findById(ride._id).lean());
    };

    // ------------------------------------------------------------------------------------------ admin functions
    const listRidesForAdmin = async ({ page = 1, limit = 20, status, liveStatus, userId, driverId, search, from, to, paymentMethod } = {}) => {
        const filter = {
            ...(status ? { status } : {}), ...(liveStatus ? { liveStatus } : {}), ...(paymentMethod ? { paymentMethod } : {}),
            ...(userId ? { userId: new mongoose.Types.ObjectId(String(userId)) } : {}), ...(driverId ? { driverId: new mongoose.Types.ObjectId(String(driverId)) } : {}),
            ...(search ? { request_id: new RegExp(`^${String(search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i') } : {}),
            ...((from || to) ? { createdAt: { ...(from ? { $gte: new Date(from) } : {}), ...(to ? { $lte: new Date(to) } : {}) } } : {}),
        };
        const lim = Math.min(Math.max(1, limit), 100);
        const [rows, total] = await Promise.all([TaxiRide.find(filter).sort({ createdAt: -1 }).skip((Math.max(1, page) - 1) * lim).limit(lim).lean(), TaxiRide.countDocuments(filter)]);
        const [users, drivers] = await Promise.all([
            Customer.find({ _id: { $in: rows.map((r) => r.userId) } }).select('name phone').lean(),
            TaxiDriver.find({ _id: { $in: rows.map((r) => r.driverId).filter(Boolean) } }).select(DRIVER_CARD_FIELDS).lean(),
        ]);
        const u = new Map(users.map((x) => [String(x._id), x])); const d = new Map(drivers.map((x) => [String(x._id), x]));
        return { results: rows.map((r) => adminView(r, { passenger: u.get(String(r.userId)), driver: d.get(String(r.driverId)) })), total, page, limit: lim };
    };

    const getRideForAdmin = async (rideId) => {
        if (!mongoose.Types.ObjectId.isValid(String(rideId))) throw ApiError.notFound('Ride not found');
        const ride = await TaxiRide.findById(rideId).lean();
        if (!ride) throw ApiError.notFound('Ride not found');
        const [passenger, driver, offers] = await Promise.all([Customer.findById(ride.userId).select('name phone').lean(), driverFor(ride), TaxiRideOffer.find({ rideId }).sort({ offeredAt: 1 }).limit(100).lean()]);
        return { ...adminView(ride, { passenger, driver }), offers: offers.map((o) => ({ driverId: String(o.driverId), round: o.round, status: o.status, offeredAt: o.offeredAt, expiresAt: o.expiresAt, respondedAt: o.respondedAt })) };
    };

    /** An admin ends any live ride. `actor` is a request-like `{ admin: { id, name } }` for the audit log. */
    const adminCancelRide = async ({ rideId, adminId, reason = 'Cancelled by admin', actor = null }) => {
        const before = await TaxiRide.findById(rideId).lean();
        if (!before) throw ApiError.notFound('Ride not found');
        if (before.liveStatus === LIVE.CANCELLED) return adminView(before);
        const moved = await moveRide({ rideId, to: LIVE.CANCELLED, admin: true, set: { cancelled_by: 'admin', cancellation_reason: String(reason).slice(0, 300), cancellation_time: at(), cancellation_status: 'no_charge' }, actor: { role: 'admin', id: adminId }, reason, at: at() });
        if (!moved) throw await explainRefusal(rideId, LIVE.CANCELLED);
        await dispatch.closeOffers(moved._id, 'cancelled');
        if (moved.driverId) await dispatch.releaseDriver(moved.driverId, moved._id);
        if (actor) await recordAudit(actor, 'taxi.ride.cancel', { entity: 'taxi_ride', entityId: String(moved._id), before: { liveStatus: before.liveStatus }, after: { liveStatus: moved.liveStatus }, meta: { reason } });
        events.emit('ride.status', { rideId: String(moved._id), userId: String(moved.userId), driverId: moved.driverId ? String(moved.driverId) : null, from: before.liveStatus, to: LIVE.CANCELLED, status: moved.status, liveStatus: moved.liveStatus, ride: moved });
        events.emit('ride.cancelled', { rideId: String(moved._id), userId: String(moved.userId), driverId: moved.driverId ? String(moved.driverId) : null, by: 'admin', reason, fee: 0, ride: moved });
        return adminView(moved);
    };

    /** Reassign = free the current driver and dispatch again (a new round of offers; the old driver is not offered it again). */
    const adminReassignRide = async ({ rideId, adminId, reason = 'Reassigned by admin', actor = null }) => {
        const before = await TaxiRide.findById(rideId).lean();
        if (!before) throw ApiError.notFound('Ride not found');
        if (!before.driverId || ![LIVE.ACCEPTED, LIVE.ARRIVING].includes(before.liveStatus)) throw ApiError.conflict('Only a ride with an assigned driver that has not started can be reassigned.');
        const ride = await dispatch.driverCancelRide({ rideId, driverId: before.driverId, reason, countAgainstDriver: false });
        if (actor) await recordAudit(actor, 'taxi.ride.reassign', { entity: 'taxi_ride', entityId: String(rideId), before: { driverId: String(before.driverId) }, after: { liveStatus: ride.liveStatus }, meta: { reason, adminId } });
        return adminView(await TaxiRide.findById(rideId).lean());
    };

    return { createRide, quote, getRideForPassenger, activeRideForPassenger, listForPassenger, boostFare, counterOffer, listBids, acceptBid, rejectBid, counterChoicesForOffer, cancelByPassenger, availableDrivers, giveFeedback, listRidesForAdmin, getRideForAdmin, adminCancelRide, adminReassignRide, ownRide, viewFor, normalizeStops };
};
