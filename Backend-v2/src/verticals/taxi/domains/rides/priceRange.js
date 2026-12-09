/**
 * "Set a price that works for you": before booking, the passenger may move the fare a little down or up from what the price rule gives.
 * The room comes from the admin's bid settings (rider low %, rider high %, step in rupees), so the shop decides how far it can go.
 * Pure rules, shared by the quote (which tells the app the range), the booking (which enforces it) and the tests.
 */
const money = (v) => Math.round(Number(v) * 100) / 100;

/** The lowest and highest fare the passenger may ask for, and the step of the slider. `suggested` is the price rule's own fare. */
export const priceRangeFor = (fare, { riderLowPercent = 10, riderHighPercent = 20, riderStepAmount = 10 } = {}) => {
    const f = money(fare);
    if (!(f > 0)) return null;
    const step = Math.max(1, Math.round(Number(riderStepAmount) || 10));
    const min = Math.max(1, Math.ceil(f * (1 - Math.min(100, Math.max(0, Number(riderLowPercent) || 0)) / 100)));
    const max = Math.floor(f * (1 + Math.max(0, Number(riderHighPercent) || 0) / 100));
    return { suggested: f, min: Math.min(min, f), max: Math.max(max, f), step };
};

/** The fare the passenger asked for, if it is allowed. Returns the signed change from the price rule's fare (0 = as quoted). Throws a plain Error message for the caller to turn into a 400. */
export const offerChange = (offered, fare, cfg) => {
    if (offered === undefined || offered === null || offered === '') return 0;
    const range = priceRangeFor(fare, cfg);
    const o = money(offered);
    if (!range || !Number.isFinite(o)) throw new Error('That price is not valid.');
    if (o < range.min || o > range.max) throw new Error(`Choose a price between ₹${range.min} and ₹${range.max}.`);
    return money(o - range.suggested);
};
