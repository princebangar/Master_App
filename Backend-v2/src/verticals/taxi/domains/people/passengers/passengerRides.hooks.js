/**
 * Where the passenger code asks "what rides does this person have?". Rides arrive in Slice 3; until then this answers
 * "none", so the admin pages and the account-deletion check work today and need no change later.
 *
 * Slice 3 calls `setPassengerRideSource({ ... })` once, at start-up, with any of:
 *
 *   listForPassenger(userId, { page, limit }) -> { results: [ride rows the admin page reads], total }
 *       a row: { request_id, trip_start_time, driver_id: { name }, is_completed, is_cancelled, is_paid, payment_type }
 *   summaryFor(userId) -> { total, completed, cancelled, ongoing, lastRideAt }
 *   hasActiveRide(userId) -> boolean        (account deletion is refused while true)
 */
const none = {
    listForPassenger: async () => ({ results: [], total: 0 }),
    summaryFor: async () => ({ total: 0, completed: 0, cancelled: 0, ongoing: 0, lastRideAt: null }),
    hasActiveRide: async () => false,
};

let source = none;

export const setPassengerRideSource = (impl = {}) => { source = { ...none, ...impl }; };
export const resetPassengerRideSource = () => { source = none; };

export const passengerRides = {
    list: (userId, opts) => source.listForPassenger(userId, opts),
    summary: (userId) => source.summaryFor(userId),
    hasActive: (userId) => source.hasActiveRide(userId),
};
