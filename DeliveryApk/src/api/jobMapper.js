/**
 * A ride or a parcel from the taxi engine (the driver's view, or an offer) in the shape the screens read.
 *
 *   kind     'ride' | 'parcel'
 *   step     where the driver is in the job:
 *              toPickup   accepted: drive to the pickup
 *              atPickup   "arrived at pickup": waiting for the pickup code
 *              toDrop     the passenger / parcel is on board
 *              atDrop     at the drop: collect the money (cash) and, for a parcel, the receiver's delivery code
 *              done       completed
 * The driver is never sent the pickup or delivery code; the server checks what the driver types.
 */
const point = loc => {
  const c = loc?.coordinates;
  return Array.isArray(c) && c.length >= 2 && Number.isFinite(Number(c[0])) ? { lng: Number(c[0]), lat: Number(c[1]) } : null;
};

/** The stops a passenger added between pickup and drop, in order. */
const stopsOf = list => (Array.isArray(list) ? list : []).map(s => ({ address: s?.address || 'Stop', point: Number.isFinite(Number(s?.lat)) && Number.isFinite(Number(s?.lng)) ? { lat: Number(s.lat), lng: Number(s.lng) } : null }));

const STEP = { accepted: 'toPickup', arriving: 'atPickup', started: 'toDrop', arrived: 'atDrop', completed: 'done' };

const payment = r => {
  const cash = String(r.paymentMethod || 'cash').toLowerCase() === 'cash';
  return { isCod: cash, label: cash ? 'Cash' : 'Online', paid: r.paymentStatus === 'paid' };
};

/** An outstation trip: one way or round trip, the days away, the return time, how many people. null for any other job. */
const outstationOf = o => (o ? {
  tripType: o.tripType === 'round_trip' ? 'round_trip' : 'one_way', days: Number(o.days) || 1, passengers: Number(o.passengers) || 1,
  returnAt: o.returnAt ? new Date(o.returnAt).getTime() : null, toAddress: o.toAddress || '',
} : null);

const parcelOf = p => (p ? {
  category: p.category || '', weight: p.weight || '', payer: p.payer || 'sender',
  senderName: p.senderName || '', senderMobile: p.senderMobile || '', receiverName: p.receiverName || '', receiverMobile: p.receiverMobile || '',
  description: p.description || '', instructions: p.instructions || '',
} : null);

/** An open offer (GET /taxi/rides/offers/pending). */
export const mapOffer = o => {
  const kind = o.serviceType === 'parcel' ? 'parcel' : 'ride';
  const expires = o.expiresAt ? new Date(o.expiresAt).getTime() : 0;
  return {
    key: `taxi:${o.rideId}`,
    id: String(o.rideId),
    vertical: 'taxi',
    kind,
    code: o.request_id || '',
    fare: Number(o.fare) || 0,
    payment: payment(o),
    pickup: { address: o.pickupAddress || 'Pickup', point: point(o.pickupLocation) },
    drop: { address: o.dropAddress || 'Drop', point: point(o.dropLocation) },
    stops: stopsOf(o.stops),
    km: { toPickup: (Number(o.pickupDistanceMeters) || 0) / 1000, trip: (Number(o.estimatedDistanceMeters) || 0) / 1000 },
    minutes: Number(o.estimatedDurationMinutes) || 0,
    parcel: kind === 'parcel' ? parcelOf(o.parcel) : null,
    isOutstation: o.serviceType === 'outstation',
    outstation: o.serviceType === 'outstation' ? outstationOf(o.outstation) : null,
    counterChoices: Array.isArray(o.counterChoices) ? o.counterChoices.map(Number).filter(n => n > 0) : [], // bidding vehicles: the higher prices the driver may ask for
    scheduledFor: o.scheduledFor || null, // a ride booked for later is offered a little before its time: the pickup time must be shown
    expiresAt: expires,
    seconds: Number(o.expiresInSeconds) || 0,
    offeredAt: expires && o.expiresInSeconds ? new Date(expires - o.expiresInSeconds * 1000).toISOString() : '',
  };
};

/** The job the driver holds (the driver's view of a ride). */
export const mapJob = r => {
  const live = String(r.liveStatus || r.status || 'accepted').toLowerCase();
  const kind = r.serviceType === 'parcel' ? 'parcel' : 'ride';
  const cancelled = live === 'cancelled' || r.status === 'cancelled';
  return {
    key: `taxi:${r.id || r._id || r.rideId}`,
    id: String(r.id || r._id || r.rideId),
    vertical: 'taxi',
    kind,
    code: r.request_id || '',
    live,
    step: cancelled ? 'cancelled' : STEP[live] || 'toPickup',
    fare: Number(r.fare) || 0,
    payment: payment(r),
    pickup: { address: r.pickupAddress || 'Pickup', point: point(r.pickupLocation) },
    drop: { address: r.dropAddress || 'Drop', point: point(r.dropLocation) },
    stops: stopsOf(r.stops),
    km: { trip: (Number(r.estimatedDistanceMeters) || 0) / 1000 },
    minutes: Number(r.estimatedDurationMinutes) || 0,
    customer: r.user ? { name: r.user.name || 'Customer', phone: r.user.phone || '' } : null,
    parcel: kind === 'parcel' ? parcelOf(r.parcel) : null,
    isOutstation: r.serviceType === 'outstation',
    outstation: r.serviceType === 'outstation' ? outstationOf(r.outstation) : null,
    scheduledFor: r.scheduledFor || null,
    createdAt: r.createdAt || null,
    completedAt: r.completedAt || null,
  };
};
