import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { logger } from '../../../../platform/logger/logger.js';
import { TaxiVehicle } from '../catalog/models/vehicle.models.js';
import { TaxiRide, TaxiRideOffer } from './ride.model.js';
import { LIVE } from './ride.state.js';
import { radiusAt } from './dispatch.service.js';

/**
 * Another ride type, with the passenger's consent.
 *
 * A passenger books a Bike and no Bike driver can be found near the pickup. Instead of waiting for the search to time out, the app is offered the ride types that
 * DO have a driver close by ("Auto: 3 min away, ₹58"). Nothing changes until the passenger agrees: then the same ride becomes that type, is priced again for it, and
 * the search starts again for those drivers. If the passenger says no (or never answers), the search for the chosen type goes on as before.
 *
 *   sweep()                       (a job) finds searching rides that waited long enough with nobody left to ask, and stores what is available on the ride
 *   switchVehicle({...})          the passenger accepted one of the stored options (the server re-checks it and re-prices; the app's number is never trusted)
 *   dismiss({...})                "keep waiting for my ride type": no more suggestions for this search
 *
 * A promo code and a raised price belong to the type they were made for, so they do not carry over (the code's use is given back). A ride paid from the wallet needs
 * the new fare covered. Parcels and booked-for-later rides are never offered other types.
 */
const CHECK_EVERY_MS = 15_000;
const MAX_OPTIONS = 3;
const CITY_KMH = 25;

export const createAlternatives = ({ now = Date.now, events, fare, dispatch, settings, hooks = {}, walletBalance, log = logger } = {}) => {
    const at = () => new Date(now());
    const probeFor = (ride, vehicleTypeId) => ({ ...ride, vehicleTypeIds: [vehicleTypeId], vehicleTypeId: null });
    const radiusNow = (ride, cfg) => {
        const startedAt = ride.dispatch?.searchStartedAt || ride.createdAt || at();
        return radiusAt(now() - new Date(startedAt).getTime(), { initialKm: cfg.searchRadiusKm, maxKm: cfg.maxRadiusKm ?? cfg.searchRadiusKm, expandMs: (cfg.expandSeconds ?? 0) * 1000 });
    };
    const contextFor = (ride) => fare.buildContext({ pickup: ride.pickupLocation.coordinates, drop: ride.dropLocation.coordinates, stops: ride.stops || [], serviceLocationId: ride.service_location_id || null, at: at() });
    const etaMinutes = (ride, driver) => Math.max(1, Math.round((dispatch.distanceTo(ride, driver) * 1.4) / ((CITY_KMH * 1000) / 60)));

    /** Is there still a driver of the CHOSEN type the search can ask (not one who already said no, or has an open offer)? */
    const originalHasDrivers = async (ride, cfg, radiusKm) => {
        const prior = await TaxiRideOffer.find({ rideId: ride._id }).select('driverId status expiresAt').lean();
        // an offer whose time has run out is as good as expired (the sweep marks it a moment later): that driver can be asked again
        const live = (o) => o.status !== 'offered' || new Date(o.expiresAt).getTime() > now();
        const blocked = new Set(prior.filter((o) => ['rejected', 'accepted'].includes(o.status) || (o.status === 'offered' && live(o))).map((o) => String(o.driverId)));
        const pool = await dispatch.nearbyDrivers(ride, radiusKm, 40, { crossZone: cfg.crossZone });
        return pool.some((d) => !blocked.has(String(d._id)));
    };

    /** The other ride types that could take this ride now: priced for this trip, accepted for the payment, with a driver close by. */
    const optionsFor = async (ride, cfg, radiusKm) => {
        const ctx = await contextFor(ride);
        const vehicles = await TaxiVehicle.find({ transport_type: 'taxi', active: { $ne: false }, status: { $ne: 0 }, _id: { $ne: ride.vehicleTypeId } }).limit(20).lean();
        const out = [];
        for (const v of vehicles) {
            const priced = await fare.priceVehicle(ctx, v._id, { transportType: 'taxi' });
            if (!priced.available || !priced.allowedPaymentMethods.includes(ride.paymentMethod)) continue;
            if (ride.paymentVia === 'wallet' && Number(await walletBalance(ride.userId)) + 1e-9 < priced.fare.total) continue;
            const near = await dispatch.nearbyDrivers(probeFor(ride, v._id), radiusKm, 5, { crossZone: cfg.crossZone });
            if (!near.length) continue;
            out.push({ vehicleTypeId: v._id, name: v.name || 'Ride', icon: v.icon_types || '', image: v.map_icon || v.image || v.icon || '', fare: priced.fare.total, etaMinutes: etaMinutes(ride, near[0]), drivers: near.length });
        }
        return out.sort((a, b) => (a.etaMinutes - b.etaMinutes) || (a.fare - b.fare)).slice(0, MAX_OPTIONS);
    };

    const checkOne = async (ride, cfg) => {
        const live = await TaxiRideOffer.exists({ rideId: ride._id, status: 'offered', expiresAt: { $gt: at() } });
        if (live) return false; // somebody is still deciding: wait for the answer
        const radiusKm = radiusNow(ride, cfg);
        if (await originalHasDrivers(ride, cfg, radiusKm)) { await TaxiRide.updateOne({ _id: ride._id }, { $set: { alternativesCheckedAt: at() } }); return false; }
        const options = await optionsFor(ride, cfg, radiusKm);
        const stored = await TaxiRide.findOneAndUpdate(
            { _id: ride._id, liveStatus: LIVE.SEARCHING, driverId: null, alternativesDismissed: { $ne: true }, 'alternatives.0': { $exists: false } },
            { $set: { alternativesCheckedAt: at(), ...(options.length ? { alternatives: options, alternativesAt: at() } : {}) } },
            { new: true },
        ).lean();
        if (!stored || !options.length) return false;
        events.emit('ride.alternatives', { rideId: String(ride._id), userId: String(ride.userId), alternatives: options, ride: stored });
        return true;
    };

    const sweep = async () => {
        const cfg = await settings.transportRide();
        if (!cfg.suggestAlternative) return 0;
        const t = now();
        const waited = new Date(t - cfg.alternativeAfterSeconds * 1000);
        const rides = await TaxiRide.find({
            liveStatus: LIVE.SEARCHING, driverId: null, serviceType: { $nin: ['parcel', 'outstation'] }, alternativesDismissed: { $ne: true }, 'alternatives.0': { $exists: false },
            $and: [
                { $or: [{ 'dispatch.searchStartedAt': { $lte: waited } }, { 'dispatch.searchStartedAt': null, createdAt: { $lte: waited } }] },
                { $or: [{ alternativesCheckedAt: null }, { alternativesCheckedAt: { $lte: new Date(t - CHECK_EVERY_MS) } }] },
            ],
        }).limit(50).lean();
        let suggested = 0;
        for (const ride of rides) {
            try { if (await checkOne(ride, cfg)) suggested += 1; } catch (err) { log.warn(`alternatives: checking ${ride._id} failed: ${err?.message}`); }
        }
        return suggested;
    };

    const ownSearching = async (rideId, userId) => {
        if (!mongoose.Types.ObjectId.isValid(String(rideId))) throw ApiError.notFound('Ride not found');
        const ride = await TaxiRide.findOne({ _id: rideId, userId }).lean();
        if (!ride) throw ApiError.notFound('Ride not found');
        if (ride.liveStatus !== LIVE.SEARCHING || ride.driverId) throw ApiError.conflict('The ride type can only be changed while we are still finding a driver.');
        if (ride.serviceType === 'parcel') throw ApiError.badRequest('A parcel cannot change its vehicle.');
        return ride;
    };

    const switchVehicle = async ({ rideId, userId, vehicleTypeId }) => {
        const ride = await ownSearching(rideId, userId);
        const option = (ride.alternatives || []).find((a) => String(a.vehicleTypeId) === String(vehicleTypeId));
        if (!option) throw ApiError.conflict('That ride type is no longer on offer. Check the ride again.');
        const cfg = await settings.transportRide();
        const ctx = await contextFor(ride);
        const priced = await fare.priceVehicle(ctx, vehicleTypeId, { transportType: 'taxi' });
        const gone = async (message) => {
            await TaxiRide.updateOne({ _id: ride._id, userId, liveStatus: LIVE.SEARCHING }, { $pull: { alternatives: { vehicleTypeId: option.vehicleTypeId } } });
            throw ApiError.conflict(message);
        };
        if (!priced.available || !priced.allowedPaymentMethods.includes(ride.paymentMethod)) return gone('That ride type is not available for this trip any more.');
        const total = priced.fare.total;
        if (ride.paymentVia === 'wallet' && Number(await walletBalance(userId)) + 1e-9 < total) throw new ApiError(402, 'Your wallet balance is not enough for this ride type. Add money or pay cash.', { code: 'INSUFFICIENT_FUNDS' });
        const near = await dispatch.nearbyDrivers(probeFor(ride, option.vehicleTypeId), radiusNow(ride, cfg), 1, { crossZone: cfg.crossZone });
        if (!near.length) return gone('No driver of that type is nearby any more.');

        const snapshot = fare.snapshotFor(ctx, priced, {});
        const t = at();
        const moved = await TaxiRide.findOneAndUpdate(
            { _id: ride._id, userId, liveStatus: LIVE.SEARCHING, driverId: null },
            {
                $set: {
                    vehicleTypeId: priced.vehicle._id, vehicleTypeIds: [priced.vehicle._id], vehicleIconType: priced.vehicle.icon_types || '', vehicleIconUrl: priced.vehicle.map_icon || priced.vehicle.icon || '',
                    fare: total, baseFare: total, fareOffer: 0, fareBoost: 0, fareSnapshot: snapshot,
                    alternatives: [], alternativesDismissed: true, // no second round of suggestions: the passenger chose
                    'dispatch.searchStartedAt': t, 'dispatch.lastRoundAt': t,
                },
                $push: { vehicleSwitches: { from: ride.vehicleTypeId, to: priced.vehicle._id, fromFare: ride.fare, toFare: total, at: t } },
            },
            { new: true },
        ).lean();
        if (!moved) throw ApiError.conflict('This ride changed a moment ago. Check it and try again.');
        if (ride.fareSnapshot?.promo) await hooks.releasePromo?.({ rideId: ride._id }); // the code was for the old type
        await dispatch.closeOffers(moved._id, 'vehicle_switched');
        events.emit('ride.vehicle_switched', { rideId: String(moved._id), userId: String(userId), from: String(ride.vehicleTypeId), to: String(priced.vehicle._id), vehicleName: priced.vehicle.name || '', fare: total, promoDropped: Boolean(ride.fareSnapshot?.promo), ride: moved });
        await dispatch.dispatchRide(moved._id).catch((err) => log.warn(`dispatch after a vehicle switch failed for ${moved._id}: ${err?.message}`));
        return { rideId: String(moved._id), fare: total, name: priced.vehicle.name || '', promoDropped: Boolean(ride.fareSnapshot?.promo) };
    };

    const dismiss = async ({ rideId, userId }) => {
        const ride = await ownSearching(rideId, userId);
        await TaxiRide.updateOne({ _id: ride._id, userId, liveStatus: LIVE.SEARCHING }, { $set: { alternatives: [], alternativesDismissed: true } });
        return { rideId: String(ride._id), dismissed: true };
    };

    return { sweep, switchVehicle, dismiss, checkOne };
};
