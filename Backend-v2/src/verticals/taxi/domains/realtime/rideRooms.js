/**
 * Room names of the taxi realtime layer. They cannot collide with Food's (`order:`, `rider:` ...) or with the core ones:
 *
 *   taxi-ride:<rideId>     the people of one ride (its passenger, its assigned driver, admins who asked and may read rides).
 *                          Only things safe for ALL of them go here (the driver's position, connection flags): anything that
 *                          differs per audience (the trip PIN, the passenger's phone) is sent to the person's own room.
 *   taxi-admin:rides       every admin who may read taxi rides (the live feed). Never `rooms.admin`: that one holds food admins too.
 *   taxi-admin:safety      admins who may read taxi_safety (SOS alerts)         taxi-admin:support   admins who may read taxi_support (chat inbox, tickets)
 *   taxi-chat:<key>        the two sides of ONE support-chat conversation (Slice 5B; joined only after an ownership check)
 *
 * Personal rooms are core's: `user:<id>` (a passenger) and `driver:<id>` (a taxi driver), decided from the token on connect.
 */
export const taxiRooms = Object.freeze({
    ride: (id) => `taxi-ride:${id}`,
    adminRides: 'taxi-admin:rides',
    adminSafety: 'taxi-admin:safety',
    adminSupport: 'taxi-admin:support',
    chat: (key) => `taxi-chat:${key}`,
});
