/**
 * Bidding rides: a passenger on a bidding vehicle sets a price and drivers may answer with a higher one ("counter"); the passenger picks.
 * The room for a counter comes from the vehicle type the admin set up (a step, how many steps, an overall cap). Pure rules, shared by the server and the tests.
 */
export const BID_WAIT_MS = 60_000; // how long a counter-offer stays open for the passenger to take

const money = (v) => Math.round(Number(v) * 100) / 100;

/** Does this vehicle type take counter-offers? ('bidding' or 'both' on the vehicle type) */
export const biddingOn = (vehicle) => ['bidding', 'both'].includes(String(vehicle?.dispatch_type || 'normal'));

/** The prices a driver may ask for on a ride at `fare`: the fare plus 1..N steps, never past the cap. [] when the vehicle takes no counters. */
export const counterChoices = (vehicle, fare) => {
    if (!biddingOn(vehicle)) return [];
    const step = Math.max(1, Number(vehicle.bid_step_amount) || 10);
    const count = Math.max(1, Number(vehicle.bid_step_count) || 4);
    const cap = Number(vehicle.bid_max_increase) > 0 ? Number(vehicle.bid_max_increase) : step * count;
    const out = [];
    for (let i = 1; i <= count; i += 1) if (step * i <= cap) out.push(money(Number(fare) + step * i));
    return out;
};

/** The first thing wrong with a counter of `amount` on a ride at `fare`, or ''. */
export const counterProblem = (vehicle, fare, amount) => {
    if (!biddingOn(vehicle)) return 'This ride does not take counter-offers.';
    if (!counterChoices(vehicle, fare).includes(money(amount))) return 'Choose one of the prices offered.';
    return '';
};
