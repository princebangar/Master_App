import { takenAt } from '../utils/locationAge';
import { assetUrl } from './mappers';

/** A taxi ride from the server (the passenger's view) in the shape the order screens read. */

const RIDE_STAGE = { searching: 0, accepted: 1, arriving: 2, started: 3, arrived: 3, completed: 4 };

const point = loc => {
  const c = loc?.coordinates;
  return Array.isArray(c) && c.length >= 2 ? { lng: Number(c[0]), lat: Number(c[1]) } : null;
};

// "242, Sindhi Colony, Ujjain": a house number is not a place name, so the first part that is not one ("Sindhi Colony").
const addressParts = a => String(a || '').split(',').map(x => x.trim()).filter(Boolean);
export const placeName = a => {
  const parts = addressParts(a);
  return parts.find(x => !/\d/.test(x)) || parts[0] || '';
};
// Indian states and union territories: the part of an address that comes after the town.
const STATES = new Set(['andhra pradesh', 'arunachal pradesh', 'assam', 'bihar', 'chhattisgarh', 'goa', 'gujarat', 'haryana', 'himachal pradesh', 'jharkhand', 'karnataka', 'kerala', 'madhya pradesh', 'maharashtra', 'manipur', 'meghalaya', 'mizoram', 'nagaland', 'odisha', 'punjab', 'rajasthan', 'sikkim', 'tamil nadu', 'telangana', 'tripura', 'uttar pradesh', 'uttarakhand', 'west bengal', 'andaman and nicobar islands', 'chandigarh', 'dadra and nagar haveli and daman and diu', 'delhi', 'jammu and kashmir', 'ladakh', 'lakshadweep', 'puducherry']);
// An outstation trip is named after the town: the last part that is not the country, a state, a pincode or a house number.
export const cityName = a => {
  const parts = addressParts(a).filter(x => !/\d/.test(x) && !/^india$/i.test(x) && !STATES.has(x.toLowerCase()));
  return parts[parts.length - 1] || placeName(a);
};

export const mapRide = r => {
  const live = String(r.liveStatus || r.status || 'searching').toLowerCase();
  const cancelled = live === 'cancelled' || r.status === 'cancelled';
  const done = live === 'completed' || r.status === 'completed';
  const fare = Number(r.fare) || 0;
  const driver = r.driver || null;
  const vehicle = driver?.vehicle || {};
  const vehicleText = [vehicle.color, vehicle.make, vehicle.model].filter(Boolean).join(' ');
  return {
    id: String(r.id || r._id || r.rideId),
    code: r.request_id || '',
    vertical: 'taxi',
    type: 'ride',
    title: r.serviceType === 'parcel' ? (r.dropAddress ? `Parcel to ${placeName(r.dropAddress)}` : 'Parcel delivery') : r.serviceType === 'outstation' ? (r.dropAddress ? `Outstation to ${cityName(r.dropAddress)}` : 'Outstation trip') : r.dropAddress ? `To ${placeName(r.dropAddress)}` : 'Taxi ride',
    items: [],
    bill: {
      subtotal: fare - (Number(r.recovered_cancellation_due) || 0),
      cancellationDue: Number(r.recovered_cancellation_due) || 0,
      delivery: 0,
      discount: 0,
      tax: 0,
      total: fare,
      coupon: null,
    },
    payment: r.paymentMethod === 'cash' ? 'cod' : (r.paymentMethod === 'wallet' || r.paymentVia === 'wallet') ? 'wallet' : 'upi',
    // paid online after the trip (not from the wallet): when the ride is done and not yet paid, the passenger still has to pay
    payOnlineDue: r.paymentMethod !== 'cash' && r.paymentVia !== 'wallet' && live === 'completed' && r.paymentStatus !== 'paid',
    paid: r.paymentStatus === 'paid',
    paymentStatus: r.paymentStatus || '',
    address: null,
    note: '',
    stage: done ? 4 : RIDE_STAGE[live] ?? 0,
    status: cancelled ? 'cancelled' : done ? 'completed' : 'active',
    createdAt: r.createdAt ? new Date(r.createdAt).getTime() : Date.now(),
    rating: Number(r.feedback?.rating) || 0,
    partner: driver
      ? {
          name: driver.name || 'Your driver',
          phone: driver.phone || '',
          photo: assetUrl(driver.photo),
          vehicle: [vehicleText, driver.vehicleNumber || vehicle.number].filter(Boolean).join(' · '),
          rating: Number(driver.rating) || 0,
        }
      : null,
    vehicleImage: assetUrl(r.vehicleIconUrl),
    vehicleIcon: r.vehicleIconType || '',
    vehicleTypeId: r.vehicleTypeId ? String(r.vehicleTypeId) : '',
    otp: r.otp ? String(r.otp) : '',
    // a parcel keeps the ride's shape (same tracking, same server), with what is carried and the code the receiver gives the driver
    isParcel: r.serviceType === 'parcel',
    parcel: r.serviceType === 'parcel' ? r.parcel || null : null,
    deliveryOtp: r.deliveryOtp ? String(r.deliveryOtp) : '',
    // an outstation trip keeps the ride's shape (same tracking, same server), with how it goes: one way or round trip, the days, the return time
    isOutstation: r.serviceType === 'outstation',
    outstation: r.serviceType === 'outstation' && r.outstation ? { tripType: r.outstation.tripType, days: Number(r.outstation.days) || 1, passengers: Number(r.outstation.passengers) || 1, returnAt: r.outstation.returnAt ? new Date(r.outstation.returnAt).getTime() : null } : null,
    cancellation: { allowed: !cancelled && !done && !['started', 'arrived'].includes(live) },
    cancelReason: r.cancellation_reason || '',
    cancellationCharge: Number(r.cancellation_charge) || 0,
    serverStatus: live,
    // other ride types on offer while no driver of the chosen type can be found (the passenger decides)
    alternatives: (Array.isArray(r.alternatives) ? r.alternatives : []).map(a => ({ id: String(a.vehicleTypeId), name: a.name || 'Ride', icon: a.icon || '', image: assetUrl(a.image), fare: Number(a.fare) || 0, etaMinutes: Number(a.etaMinutes) || 0, drivers: Number(a.drivers) || 0 })),
    alternativesPromoDropped: !!r.alternativesPromoDropped,
    // A ride booked for later: its pickup time (ms) until it starts being matched. Until then it has no driver and no tracking.
    scheduled: live === 'scheduled',
    scheduledFor: r.scheduledFor ? new Date(r.scheduledFor).getTime() : null,
    extra: {
      pickup: r.pickupAddress || '',
      drop: r.dropAddress || '',
      distanceKm: r.estimatedDistanceMeters ? Math.round(r.estimatedDistanceMeters / 100) / 10 : 0,
      minutes: Number(r.estimatedDurationMinutes) || 0,
      stops: (r.stops || []).map(s => ({ lat: s.lat, lng: s.lng, text: s.address || '' })),
    },
    pickupLocation: point(r.pickupLocation),
    dropLocation: point(r.dropLocation),
    driverLocation: point(r.lastDriverLocation) || point(driver?.location),
    driverLocationAt: takenAt(r.lastDriverLocationAgeSeconds),
    fareBoost: Number(r.fareBoost) || 0,
    boostSteps: Array.isArray(r.boostSteps) ? r.boostSteps.map(Number) : [],
    raw: r,
  };
};
