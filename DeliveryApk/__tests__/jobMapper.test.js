import { mapJob, mapOffer } from '../src/api/jobMapper';

const parcel = {
  senderName: 'Asha', senderMobile: '9811111111', receiverName: 'Ravi', receiverMobile: '9822222222',
  category: 'Documents', weight: '2 to 10 kg', payer: 'receiver', description: 'Blue folder', instructions: 'Call at the gate',
};

describe('rides and parcels: what the driver sees', () => {
  test('an offer for a parcel: where, how far, what it is and who pays, with no names or numbers', () => {
    const o = mapOffer({
      rideId: 'r1', request_id: 'TX000007', serviceType: 'parcel', fare: 240, paymentMethod: 'cash',
      pickupLocation: { coordinates: [75.86, 22.72] }, dropLocation: { coordinates: [75.9, 22.77] },
      pickupAddress: 'Vijay Nagar', dropAddress: 'Palasia', pickupDistanceMeters: 800, estimatedDistanceMeters: 5600, estimatedDurationMinutes: 14,
      expiresAt: new Date(Date.now() + 15000).toISOString(), expiresInSeconds: 15, parcel: { category: 'Documents', weight: '2 to 10 kg', payer: 'receiver' },
    });
    expect(o).toMatchObject({ key: 'taxi:r1', id: 'r1', kind: 'parcel', fare: 240, vertical: 'taxi' });
    expect(o.payment).toMatchObject({ isCod: true, label: 'Cash' });
    expect(o.pickup).toEqual({ address: 'Vijay Nagar', point: { lat: 22.72, lng: 75.86 } });
    expect(o.km.toPickup).toBeCloseTo(0.8);
    expect(o.parcel).toMatchObject({ category: 'Documents', payer: 'receiver' });
    expect(JSON.stringify(o)).not.toContain('Ravi');
  });

  test('a passenger ride is a ride, with no parcel', () => {
    const o = mapOffer({ rideId: 'r2', fare: 90, paymentMethod: 'online', pickupLocation: { coordinates: [75.86, 22.72] }, dropLocation: { coordinates: [75.87, 22.73] } });
    expect(o).toMatchObject({ kind: 'ride', parcel: null });
    expect(o.payment.isCod).toBe(false);
  });

  test.each([
    ['accepted', 'toPickup'], ['arriving', 'atPickup'], ['started', 'toDrop'], ['arrived', 'atDrop'], ['completed', 'done'], ['cancelled', 'cancelled'],
  ])('a job that is %s is at step %s', (live, step) => {
    expect(mapJob({ id: 'j1', liveStatus: live, status: live === 'started' || live === 'arrived' ? 'ongoing' : live, serviceType: 'parcel', parcel }).step).toBe(step);
  });

  test('the job in hand carries the sender and the receiver, and the driver is never given a code', () => {
    const j = mapJob({ id: 'j2', request_id: 'TX000008', liveStatus: 'accepted', serviceType: 'parcel', fare: 240, paymentMethod: 'cash', parcel, pickupLocation: { coordinates: [75.86, 22.72] }, dropLocation: { coordinates: [75.9, 22.77] } });
    expect(j.kind).toBe('parcel');
    expect(j.parcel).toMatchObject({ senderName: 'Asha', receiverMobile: '9822222222', payer: 'receiver', instructions: 'Call at the gate' });
    expect(j).not.toHaveProperty('otp');
    expect(j).not.toHaveProperty('deliveryOtp');
  });

  test('a passenger ride has the passenger, not a parcel', () => {
    const j = mapJob({ id: 'j3', liveStatus: 'arriving', user: { name: 'Meera', phone: '9876501234' }, fare: 120, paymentMethod: 'cash' });
    expect(j).toMatchObject({ kind: 'ride', step: 'atPickup', parcel: null, customer: { name: 'Meera', phone: '9876501234' } });
  });
});

describe('outstation: what the driver sees', () => {
  const base = { rideId: 'r9', request_id: 'TX000009', serviceType: 'outstation', fare: 8140, paymentMethod: 'cash',
    pickupLocation: { coordinates: [75.86, 22.72] }, dropLocation: { coordinates: [77.41, 23.26] }, pickupAddress: 'Vijay Nagar', dropAddress: 'Bhopal',
    estimatedDistanceMeters: 190000, estimatedDurationMinutes: 240 };
  const trip = { tripType: 'round_trip', days: 2, passengers: 3, returnAt: '2026-01-07T10:00:00Z', toAddress: 'Bhopal' };

  test('an offer is a ride (same flow, same pickup PIN) that carries the trip: round trip, days, people, return time', () => {
    const o = mapOffer({ ...base, outstation: trip, pickupDistanceMeters: 900, expiresAt: new Date(Date.now() + 15000).toISOString(), expiresInSeconds: 15 });
    expect(o).toMatchObject({ kind: 'ride', isOutstation: true, fare: 8140 });
    expect(o.outstation).toEqual({ tripType: 'round_trip', days: 2, passengers: 3, returnAt: Date.parse('2026-01-07T10:00:00Z'), toAddress: 'Bhopal' });
    expect(o.parcel).toBeNull();
    expect(o.km.trip).toBeCloseTo(190);
  });

  test('the job the driver holds keeps the trip too, and a one way trip has no return time', () => {
    const j = mapJob({ ...base, liveStatus: 'accepted', outstation: { tripType: 'one_way', days: 1, passengers: 1 } });
    expect(j).toMatchObject({ kind: 'ride', isOutstation: true, step: 'toPickup' });
    expect(j.outstation).toMatchObject({ tripType: 'one_way', days: 1, passengers: 1, returnAt: null });
  });

  test('a city ride and a parcel are not outstation trips', () => {
    expect(mapOffer({ rideId: 'r2', fare: 90, paymentMethod: 'cash', pickupLocation: { coordinates: [75.86, 22.72] }, dropLocation: { coordinates: [75.87, 22.73] } })).toMatchObject({ isOutstation: false, outstation: null });
    expect(mapJob({ id: 'r3', serviceType: 'parcel', liveStatus: 'accepted', pickupLocation: { coordinates: [75.86, 22.72] }, dropLocation: { coordinates: [75.87, 22.73] } })).toMatchObject({ kind: 'parcel', isOutstation: false });
  });

  test('a trip with no details still opens (an older server never sends them)', () => {
    expect(mapOffer({ ...base })).toMatchObject({ isOutstation: true, outstation: null });
  });
});

describe('a ride booked for later: the driver is told when the pickup is', () => {
  const base = { rideId: 'r9', fare: 41, paymentMethod: 'cash', pickupLocation: { coordinates: [75.86, 22.72] }, dropLocation: { coordinates: [75.87, 22.73] } };
  test('the offer and the job keep the pickup time; an ordinary ride has none', () => {
    const at = '2026-11-24T07:59:04.846Z';
    expect(mapOffer({ ...base, scheduledFor: at }).scheduledFor).toBe(at);
    expect(mapJob({ id: 'r9', ...base, scheduledFor: at, liveStatus: 'accepted' }).scheduledFor).toBe(at);
    expect(mapOffer(base).scheduledFor).toBeNull();
  });
});
