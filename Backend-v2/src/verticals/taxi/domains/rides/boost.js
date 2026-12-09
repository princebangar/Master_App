/**
 * "Add more for higher acceptance": while a ride is still looking for a driver the passenger may raise the fare in small steps.
 * The raise is added to the fare the driver will earn the trip for (and to the amount charged), never to the price rule.
 * Pure rules, so they are the same for the app, the server and the tests.
 */
export const BOOST_STEPS = [10, 20, 30, 50]; // rupees, one tap each
export const BOOST_MAX_SHARE = 0.5; // all the raises together stay within half of the original fare

const money = (v) => Math.round(Number(v) * 100) / 100;

/** The fare the passenger first agreed to (the fare now, less any raises so far). */
export const originalFareOf = (ride) => Math.max(0, money(Number(ride.fare || 0) - Number(ride.fareBoost || 0)));

/** The most the raises may add up to for this ride. */
export const maxBoostOf = (ride) => Math.floor(originalFareOf(ride) * BOOST_MAX_SHARE);

/** The steps still allowed right now: none unless the ride is still searching, and none that would pass the limit. */
export const boostStepsFor = (ride) => {
    if (!ride || ride.liveStatus !== 'searching' || ride.status !== 'searching' || ride.driverId) return [];
    const room = maxBoostOf(ride) - Number(ride.fareBoost || 0);
    return BOOST_STEPS.filter((s) => s <= room);
};
