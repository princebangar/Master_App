import { logger } from '../../../../platform/logger/logger.js';
import { getPushService } from '../../../../core/notifications/push.js';
import { pushAllowed } from '../../../../core/notifications/preferences.js';
import { closeRequest } from '../../../../core/notifications/requestClosed.js';
import { TaxiDriver } from '../people/drivers/driver.model.js';
import { signOfferPass } from '../rides/offerToken.js';
import { TaxiVehicle } from '../catalog/models/vehicle.models.js';

/**
 * Push + inbox for the ride events, in taxi's own words (Food's templates are about orders). One subscriber per engine:
 *
 *   ride.offered     every offered DRIVER         "New ride request" (short lived: an offer lasts seconds)
 *   ride.accepted    the passenger                "<driver> is on the way"
 *   ride.status      the passenger                driver arrived (arriving) / trip started
 *   ride.completed   passenger and driver         trip finished, with the fare
 *   ride.cancelled   the other side(s)            who cancelled and why (not the system's "no driver": that has its own line)
 *   ride.reopened    the passenger                the driver cancelled, we are finding another
 *   ride.no_driver   the passenger                nobody was available
 *
 * Best effort and never in the way: the engine publishes events after the database write and ignores a listener that
 * fails, and every send here is also wrapped, so a push problem is logged and the ride goes on. Each notification has a
 * dedupe key (ride + event + driver), so an event published twice produces one inbox row and one push. The passenger's
 * switch is the channel key `taxi.customer.ride` (the admin's Notification Channels; on unless switched off).
 */
export const TAXI_CHANNELS = Object.freeze({ CUSTOMER_RIDE: 'taxi.customer.ride', DRIVER_RIDE: 'taxi.driver.ride' });
const rupees = (n) => `Rs ${Math.round(Number(n) || 0)}`;
/** A parcel is a ride on the engine, but nobody rides it: the words say "parcel" (every ride event carries the ride). */
const isParcel = (e) => e?.ride?.serviceType === 'parcel';
const isOutstation = (e) => e?.ride?.serviceType === 'outstation';
const noun = (e) => (isParcel(e) ? 'parcel' : isOutstation(e) ? 'outstation trip' : 'ride');
const Noun = (e) => (isParcel(e) ? 'Parcel' : isOutstation(e) ? 'Outstation trip' : 'Ride');
const userLink = (rideId) => `/taxi/user/ride/detail/${rideId}`;
const driverLink = '/taxi/driver';

const whenLabel = (d) => new Date(d).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });

export const startRideNotifications = ({ engine, push = () => getPushService(), log = logger, Driver = TaxiDriver } = {}) => {
    const send = async (type, id, spec, channel) => {
        if (!id) return;
        try {
            if (channel && !(await pushAllowed(channel))) return;
            await push().deliver({ type, id: String(id) }, spec);
        } catch (err) { log.warn(`taxi push to ${type}:${id} failed: ${err?.message}`); }
    };
    const toUser = (e, spec, dedupe) => send('USER', e.userId, { ...spec, link: userLink(e.rideId), category: 'ride', dedupeKey: `taxi:${dedupe}`, data: { type: 'taxi_ride', rideId: e.rideId, ...(spec.data || {}) } }, TAXI_CHANNELS.CUSTOMER_RIDE);
    const toDriver = (id, e, spec, dedupe) => send('DRIVER', id, { ...spec, link: driverLink, category: 'ride', dedupeKey: `taxi:${dedupe}`, data: { type: 'taxi_ride', rideId: e.rideId, ...(spec.data || {}) } }, TAXI_CHANNELS.DRIVER_RIDE);

    const offs = [
        engine.events.on('ride.offered', async (e) => {
            // a bidding vehicle: the request card offers a Bid button that opens the app on the prices
            const bidding = ['bidding', 'both'].includes(String((await TaxiVehicle.findById(e.ride.vehicleTypeId).select('dispatch_type').lean().catch(() => null))?.dispatch_type || ''));
            for (const o of e.offers) {
                // An offer lasts seconds: the push is worth as long as the offer is (and tells the phone when to stop ringing).
                const left = Math.max(5, Math.ceil((new Date(o.expiresAt).getTime() - Date.now()) / 1000) || 30);
                // Data-only: the driver app's own service (DeliveryApk android/.../DeliveryMessagingService.kt) rings and opens the request full screen
                // even when the app is closed. A push with a notification block would just sit in the tray, with no ring and no full screen.
                await toDriver(o.driverId, e, {
                    title: `New ${noun(e)} request`, message: `${e.ride.pickupAddress || 'Pickup nearby'} - ${rupees(e.ride.fare)}`, ttlSeconds: left, dataOnly: true,
                    // The phone builds its own alert (ring + overlay with Accept / Reject) from this: it needs the ride to answer, and the words.
                    data: { type: 'ride_request', offerId: o.offerId, rideId: e.rideId, kind: noun(e), title: `New ${noun(e)} request`, pickup: e.ride.pickupAddress || '', drop: e.ride.dropAddress || '', stops: (e.ride.stops || []).length, km: Math.round((Number(e.ride.estimatedDistanceMeters) || 0) / 100) / 10, pay: e.ride.paymentMethod === 'cash' ? 'cash' : 'online', fare: e.ride.fare, ...(bidding ? { bid: '1' } : {}), expiresInSeconds: left, pass: signOfferPass({ rideId: e.rideId, driverId: o.driverId, expiresAt: o.expiresAt }) },
                }, `offer:${o.offerId}`);
            }
        }),
        // taken, cancelled or refused: that driver's request card comes down (an expired offer needs nothing, the card counts down itself)
        engine.events.on('ride.offer_closed', async (e) => {
            if (e.reason !== 'expired') await closeRequest(push(), 'DRIVER', e.driverIds, { kind: 'ride', key: e.rideId });
        }),
        engine.events.on('ride.scheduled', (e) => toUser(e, { title: `${Noun(e)} scheduled`, message: `Your ${noun(e)} is booked for ${whenLabel(e.scheduledFor)}. We will start finding a driver shortly before.` }, `scheduled:${e.rideId}`)),
        engine.events.on('ride.released', (e) => toUser(e, { title: 'Finding your driver', message: `It is almost time for your scheduled ${noun(e)}. We are finding a driver now.` }, `released:${e.rideId}`)),
        engine.events.on('ride.alternatives', (e) => {
            const best = e.alternatives[0];
            return toUser(e, { title: 'No driver nearby for your ride type', message: `${best.name} is available: ${best.etaMinutes} min away, ${rupees(best.fare)}. Open the app to switch, or keep waiting.` }, `alternatives:${e.rideId}`);
        }),
        engine.events.on('ride.accepted', async (e) => {
            const d = await Driver.findById(e.driverId).select('name').lean();
            await toUser(e, { title: 'Driver on the way', message: `${d?.name || 'Your driver'} accepted your ${noun(e)} and is on the way.` }, `accepted:${e.rideId}:${e.driverId}`);
        }),
        engine.events.on('ride.status', async (e) => {
            if (e.to === 'arriving') await toUser(e, { title: 'Your driver has arrived', message: isParcel(e) ? 'Share the pickup code with the driver to hand over the parcel.' : 'Share your PIN with the driver to start the trip.' }, `status:${e.rideId}:${e.driverId}:arriving`);
            else if (e.to === 'started') await toUser(e, { title: isParcel(e) ? 'Parcel picked up' : 'Trip started', message: isParcel(e) ? 'Your parcel is on its way. Share the delivery code with the receiver.' : 'Have a safe ride.' }, `status:${e.rideId}:${e.driverId}:started`);
        }),
        engine.events.on('ride.completed', async (e) => {
            await toUser(e, { title: isParcel(e) ? 'Parcel delivered' : 'Ride completed', message: isParcel(e) ? `Your parcel was delivered. Total ${rupees(e.fare)}.` : `Your trip is complete. Total ${rupees(e.fare)}.` }, `completed:${e.rideId}`);
            await toDriver(e.driverId, e, { title: isParcel(e) ? 'Parcel delivered' : 'Trip completed', message: `Fare ${rupees(e.fare)}.` }, `completed-d:${e.rideId}`);
        }),
        engine.events.on('ride.cancelled', async (e) => {
            if (e.reason === 'no_driver_available') return; // ride.no_driver says it
            if (e.reason === 'scheduled_ride_missed') { await toUser(e, { title: 'Scheduled ride cancelled', message: `We could not start your scheduled ${noun(e)} because you were on another ride. Nothing was charged.` }, `cancelled:${e.rideId}`); return; }
            const why = e.reason ? ` Reason: ${e.reason}.` : '';
            if (e.by !== 'user') await toUser(e, { title: `${Noun(e)} cancelled`, message: `Your ${noun(e)} was cancelled by ${e.by === 'admin' ? 'support' : 'the system'}.${why}` }, `cancelled:${e.rideId}`);
            if (e.driverId && e.by !== 'driver') await toDriver(e.driverId, e, { title: `${Noun(e)} cancelled`, message: `${e.by === 'user' ? (isParcel(e) ? 'The sender' : 'The passenger') : 'Support'} cancelled this ${noun(e)}.${why}` }, `cancelled-d:${e.rideId}:${e.driverId}`);
        }),
        engine.events.on('ride.reopened', (e) => toUser(e, { title: 'Finding you another driver', message: 'Your driver cancelled. We are looking for another driver.' }, `reopened:${e.rideId}:${e.driverId}`)),
        // A driver offered a price on a bidding ride: the passenger opens the app to accept it (a bid is short lived).
        engine.events.on('ride.bid_received', async (e) => {
            const d = await Driver.findById(e.driverId).select('name').lean().catch(() => null);
            await toUser(e, { title: 'New offer from a driver', message: `${d?.name || 'A driver'} offered ${rupees(e.amount)} for your ${noun(e)}. Open the app to accept or wait for more.`, ttlSeconds: 120 }, `bid:${e.rideId}:${e.driverId}:${e.amount}`);
        }),
        engine.events.on('ride.no_driver', (e) => toUser(e, { title: 'No driver available', message: 'We could not find a driver nearby. Please try again.' }, `no-driver:${e.rideId}`)),
    ];
    return () => offs.forEach((off) => off());
};
