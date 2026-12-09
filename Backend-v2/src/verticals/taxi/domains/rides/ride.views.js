import crypto from 'node:crypto';
import { parcelPublic, parcelOffer } from './parcel.js';
import { outstationPublic, outstationOffer } from './outstation.js';
import { boostStepsFor } from './boost.js';

/**
 * What each side of a ride may see. One stored ride, three views:
 *   passenger  their own ride: the trip PIN (until the trip starts), the driver and vehicle once assigned, the price lines
 *   driver     the ride assigned to them: the passenger's name and phone, the fare; NEVER the PIN or the delivery code (the server checks them)
 *   admin      everything an operator needs, without the PIN or the frozen rule internals
 * Old field names are kept: the apps read pickupLocation.coordinates, liveStatus, fare, baseFare, waitingChargeAmount ...
 */
const idOf = (v) => (v ? String(v._id || v) : null);
const num = (v) => Number(v || 0);

const trip = (r) => ({
    id: idOf(r._id), _id: idOf(r._id), rideId: idOf(r._id), request_id: r.request_id,
    status: r.status, liveStatus: r.liveStatus, serviceType: r.serviceType, transport_type: r.transport_type, bookingMode: r.bookingMode,
    pickupLocation: r.pickupLocation, dropLocation: r.dropLocation, pickupAddress: r.pickupAddress || '', dropAddress: r.dropAddress || '', stops: r.stops || [], scheduledFor: r.scheduledFor || null,
    estimatedDistanceMeters: num(r.estimatedDistanceMeters), estimatedDurationMinutes: num(r.estimatedDurationMinutes),
    fare: num(r.fare), baseFare: num(r.baseFare), waitingChargeAmount: num(r.waitingChargeAmount), timeChargeAmount: num(r.timeChargeAmount),
    distanceChargeAmount: num(r.distanceChargeAmount), additionalCharge: num(r.additionalCharge), recovered_cancellation_due: num(r.recovered_cancellation_due), insurance_fee: num(r.insurance_fee),
    paymentMethod: r.paymentMethod, paymentVia: r.paymentVia || '', paymentStatus: r.paymentStatus,
    vehicleTypeId: idOf(r.vehicleTypeId), vehicleIconType: r.vehicleIconType || '', vehicleIconUrl: r.vehicleIconUrl || '',
    acceptedAt: r.acceptedAt || null, arrivedAt: r.arrivedAt || null, startedAt: r.startedAt || null, destinationArrivedAt: r.destinationArrivedAt || null, completedAt: r.completedAt || null,
    cancelled_by: r.cancelled_by || '', cancellation_reason: r.cancellation_reason || '', cancellation_time: r.cancellation_time || null, cancellation_charge: num(r.cancellation_charge), cancellation_status: r.cancellation_status || '',
    lastDriverLocation: r.lastDriverLocation?.coordinates?.length ? r.lastDriverLocation : null,
    // how old that position is, so a map can say so instead of showing an old place as live
    lastDriverLocationAgeSeconds: r.lastDriverLocationAt ? Math.max(0, Math.round((Date.now() - new Date(r.lastDriverLocationAt).getTime()) / 1000)) : null,
    feedback: r.feedback?.rating ? { rating: r.feedback.rating, comment: r.feedback.comment || '', at: r.feedback.at } : null,
    scheduledAt: null, promo: null,
    parcel: parcelPublic(r.parcel),
    outstation: outstationPublic(r.outstation),
    createdAt: r.createdAt, updatedAt: r.updatedAt,
});

/** The price lines a rider may see: no rule values, no commission. */
const publicPricing = (r) => {
    const s = r.fareSnapshot;
    if (!s) return null;
    return { agreed_fare: s.agreed_fare, fare: s.fare, surge: s.surge, insurance: s.insurance ? { name: s.insurance.name, premium: s.insurance.premium, cover_amount: s.insurance.cover_amount } : null, distanceMeters: s.inputs?.distanceMeters, durationMinutes: s.inputs?.durationMinutes };
};

const driverCard = (d) => (d ? {
    id: idOf(d._id), _id: idOf(d._id), name: d.name, phone: d.phone, rating: num(d.rating), ratingCount: num(d.ratingCount),
    photo: d.profile_picture || d.profileImage || '', // the driver's profile picture, so the passenger sees who is coming
    vehicle: { number: d.vehicleNumber || '', make: d.vehicleMake || '', model: d.vehicleModel || '', color: d.vehicleColor || '', iconType: d.vehicleIconType || '', typeId: idOf(d.vehicleTypeId) },
    vehicleNumber: d.vehicleNumber || '', vehicleModel: d.vehicleModel || '', vehicleColor: d.vehicleColor || '',
    location: d.location?.coordinates?.length === 2 ? d.location : null,
} : null);

export const DRIVER_CARD_FIELDS = 'name phone profile_picture profileImage rating ratingCount vehicleNumber vehicleMake vehicleModel vehicleColor vehicleIconType vehicleTypeId location';

export const passengerView = (ride, driver = null) => ({
    ...trip(ride),
    otp: ['accepted', 'arriving'].includes(ride.liveStatus) ? ride.otp : '',
    // a parcel: the sender shares this code with the receiver, who tells it to the driver at the drop
    deliveryOtp: ride.serviceType === 'parcel' && ['accepted', 'arriving', 'started', 'arrived'].includes(ride.liveStatus) ? ride.deliveryOtp : '',
    driver: ride.driverId ? driverCard(driver) : null,
    pricingSnapshot: publicPricing(ride),
    fareBoost: num(ride.fareBoost), fareOffer: num(ride.fareOffer), boostSteps: boostStepsFor(ride),
    // other ride types on offer while no driver of the chosen type can be found (the passenger decides; see alternatives.js)
    alternatives: ride.liveStatus === 'searching' ? (ride.alternatives || []).map((a) => ({ vehicleTypeId: idOf(a.vehicleTypeId), name: a.name || '', icon: a.icon || '', image: a.image || '', fare: num(a.fare), etaMinutes: num(a.etaMinutes), drivers: num(a.drivers) })) : [],
    alternativesPromoDropped: ride.liveStatus === 'searching' && (ride.alternatives || []).length > 0 && Boolean(ride.fareSnapshot?.promo),
    vehicleSwitched: (ride.vehicleSwitches || []).length > 0,
});

export const driverView = (ride, passenger = null) => ({
    ...trip(ride),
    user: passenger ? { id: idOf(passenger._id), name: passenger.name || 'Customer', phone: passenger.phone || '' } : { id: idOf(ride.userId) },
    userId: idOf(ride.userId),
    pricingSnapshot: publicPricing(ride),
});

export const adminView = (ride, { passenger = null, driver = null } = {}) => ({
    ...trip(ride),
    userId: idOf(ride.userId), driverId: idOf(ride.driverId),
    user: passenger ? { id: idOf(passenger._id), name: passenger.name || '', phone: passenger.phone || '' } : null,
    driver: driverCard(driver),
    statusHistory: ride.statusHistory || [],
    zoneId: idOf(ride.zoneId), service_location_id: idOf(ride.service_location_id),
    dispatch: ride.dispatch || null, otpAttempts: num(ride.otpAttempts), driverCancelCount: num(ride.driverCancelCount),
    pricingSnapshot: ride.fareSnapshot ? { ...publicPricing(ride), inputs: ride.fareSnapshot.inputs, quotedAt: ride.fareSnapshot.quotedAt } : null,
});

/** What the offer shows a driver: where, how far, what they earn the trip for. No passenger identity until they accept. */
export const offerView = (ride, offer) => ({
    rideId: idOf(ride._id), request_id: ride.request_id, offerId: idOf(offer._id), round: offer.round,
    pickupLocation: ride.pickupLocation, dropLocation: ride.dropLocation, pickupAddress: ride.pickupAddress || '', dropAddress: ride.dropAddress || '', stops: ride.stops || [], scheduledFor: ride.scheduledFor || null,
    estimatedDistanceMeters: num(ride.estimatedDistanceMeters), estimatedDurationMinutes: num(ride.estimatedDurationMinutes), fare: num(ride.fare), paymentMethod: ride.paymentMethod,
    vehicleTypeId: idOf(ride.vehicleTypeId), vehicleIconType: ride.vehicleIconType || '',
    serviceType: ride.serviceType || 'ride', parcel: parcelOffer(ride.parcel), outstation: outstationOffer(ride.outstation),
    pickupDistanceMeters: Math.round(num(offer.distanceMeters)), expiresAt: offer.expiresAt, expiresInSeconds: Math.max(0, Math.round((new Date(offer.expiresAt).getTime() - new Date(offer.offeredAt).getTime()) / 1000)),
});

/** A stable-per-day opaque marker id for the passenger's map: lets the app animate one pin without learning who the driver is. */
export const anonymousMarkerId = (driverId, day) => crypto.createHash('sha256').update(`${driverId}:${day}`).digest('hex').slice(0, 10);
