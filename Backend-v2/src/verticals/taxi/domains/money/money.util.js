import { toPaise, fromPaise } from '../../../../core/ledger/ledger.js';

export { toPaise, fromPaise };

/**
 * The money rules of a finished ride as PURE functions (no database, no clock), in integer paise.
 *
 * Source of truth for money in Taxi = the core ledger (`payment_ledger_entries`, integer paise, balanced postings). The rides keep
 * rupees (the apps read rupees); a rupee amount is converted to paise ONCE, here, and never converted back and forth.
 *
 * LEDGER ACCOUNTS (credit minus debit = the account's balance, see core/ledger accountBalance):
 *   taxi_driver      a driver's wallet. Credits: earnings, top-ups, tips. Debits: commission on cash rides. MAY GO NEGATIVE (a driver
 *                    who collected cash owes the platform commission), which feeds the cash-in-hand block.
 *   taxi_platform    the platform's share (commission, recovered cancellation fees, platform-funded promos as a debit).
 *   taxi_insurance   ride insurance premiums owed to the insurer.
 *   taxi_collected   online / wallet payments held by the platform until the ride is settled.
 *   taxi_gateway     money that came in through Razorpay (a debit: the gateway owes us).
 *   taxi_customer_wallet / taxi_customer_refund   passenger wallet money used to pay, and compensation credited to them.
 */
export const ACCOUNT = Object.freeze({
    DRIVER: 'taxi_driver', PLATFORM: 'taxi_platform', INSURANCE: 'taxi_insurance', COLLECTED: 'taxi_collected',
    GATEWAY: 'taxi_gateway', CUSTOMER_WALLET: 'taxi_customer_wallet', CUSTOMER_REFUND: 'taxi_customer_refund', BANK: 'taxi_bank',
});

export const KIND = Object.freeze({
    SETTLEMENT: 'taxi.ride.settlement', COLLECT: 'taxi.ride.collect', TIP: 'taxi.ride.tip', CANCEL_FEE: 'taxi.ride.cancel_fee',
    DRIVER_CANCEL: 'taxi.ride.driver_cancel', REFUND: 'taxi.ride.refund', TOPUP: 'taxi.driver.topup', ADJUST: 'taxi.driver.adjust',
});

/** The keys of every ledger posting of a ride, in one place. */
export const key = Object.freeze({
    settle: (rideId) => `ride:${rideId}:settle`,
    collect: (rideId) => `ride:${rideId}:collect`,
    tip: (rideId, paymentId) => `ride:${rideId}:tip:${paymentId}`,
    cancelFee: (rideId) => `ride:${rideId}:cancel-fee`,
    driverCancel: (rideId, driverId) => `ride:${rideId}:driver-cancel:${driverId}`,
    refund: (rideId, n) => `ride:${rideId}:refund:${n}`,
    topup: (paymentId) => `driver-topup:${paymentId}`,
    adjust: (id) => `driver-adjust:${id}`,
});

const nonNeg = (v) => Math.max(0, Number(v) || 0);

/** admin_commission_type_from_driver: 1 = percent of the commissionable fare, anything else = a flat amount (rupees). */
export const commissionPaise = (base, rule = {}) => {
    const baseP = Math.max(0, Math.round(base));
    const value = nonNeg(rule.admin_commission_from_driver);
    if (!(value > 0) || baseP === 0) return 0;
    const type = Number(rule.admin_commission_type_from_driver ?? 1);
    const raw = type === 1 ? Math.round((baseP * value) / 100) : toPaise(value);
    return Math.min(baseP, Math.max(0, raw));
};

/**
 * How the rider's money splits when a ride is settled. All numbers are paise.
 *
 *   fare        what the rider pays in total (the ride's final `fare`: agreed fare + waiting + extra + recovered cancellation due
 *               + insurance premium)
 *   recovered   a cancellation fee the rider owed from an earlier ride: the PLATFORM's, whoever it went to when it was incurred
 *   insurance   the premium, owed to the insurer: the platform's pass-through, out of what the driver is settled on
 *   promo       a platform-funded discount (Slice 5): the driver is settled on the pre-discount fare and the platform absorbs it
 *   gross       fare - recovered - insurance + promo: what the driver's earnings are computed from
 *   surge       the surge inside the fare (frozen at booking): NOT commissionable (the old rule)
 *   commission  the rule's "from driver" commission on (gross - surge), from the values frozen on the ride at booking
 *   earnings    gross - commission (never negative)
 *   platform    fare - earnings - insurance: commission + recovered fee - promo (negative when a promo costs more than the commission)
 *
 * earnings + platform + insurance = fare, always, by construction, so every ledger posting built from it balances.
 */
export const splitRide = (ride, { promoPaise = 0 } = {}) => {
    const snap = ride.fareSnapshot || {};
    const fare = Math.max(0, toPaise(ride.fare || 0));
    const recovered = Math.min(fare, Math.max(0, toPaise(ride.recovered_cancellation_due || 0)));
    const insurance = Math.min(Math.max(0, fare - recovered), Math.max(0, toPaise(ride.insurance_fee || 0)));
    const promo = Math.max(0, Math.round(promoPaise));
    const gross = Math.max(0, fare - recovered - insurance + promo);
    const surge = Math.min(gross, Math.max(0, toPaise(snap.surge?.amount || 0)));
    const commission = commissionPaise(gross - surge, snap.rule || {});
    const earnings = Math.max(0, gross - commission);
    const platform = fare - earnings - insurance;
    return { fare, recovered, insurance, promo, gross, surge, commissionable: gross - surge, commission, earnings, platform };
};

/**
 * The legs of a settlement. A CASH ride: the driver is holding the whole fare, so his wallet moves by `earnings - fare`
 * (a debit of commission + recovered fee + insurance). An ONLINE / wallet-paid ride: the platform holds the fare (the
 * `taxi_collected` account, filled when the payment was verified) and pays the driver his earnings.
 * A signed amount: positive = credit, negative = debit; zero legs are dropped by the ledger.
 */
export const settlementLegs = (split, { cash, driverId }) => {
    const signed = cash
        ? [
            { account: ACCOUNT.DRIVER, accountId: driverId, amount: split.earnings - split.fare },
            { account: ACCOUNT.PLATFORM, amount: split.platform },
            { account: ACCOUNT.INSURANCE, amount: split.insurance },
        ]
        : [
            { account: ACCOUNT.COLLECTED, amount: -split.fare },
            { account: ACCOUNT.DRIVER, accountId: driverId, amount: split.earnings },
            { account: ACCOUNT.PLATFORM, amount: split.platform },
            { account: ACCOUNT.INSURANCE, amount: split.insurance },
        ];
    return toLegs(signed);
};

/** Signed amounts (credit positive, debit negative) to ledger legs. They must net to zero: the caller's arithmetic guarantees it, the ledger enforces it. */
export const toLegs = (signed) => signed.filter((l) => l.amount !== 0).map((l) => ({
    account: l.account, accountId: l.accountId ?? null, direction: l.amount > 0 ? 'credit' : 'debit', amountPaise: Math.abs(l.amount),
}));

/** A cancellation or other fee from a fare rule: `type` 'percentage' (of the ride's fare) or a flat rupee amount; capped by `max` when given. Rupees to paise. */
export const feePaise = ({ type, value, base, max = 0 }) => {
    const v = nonNeg(value);
    if (!(v > 0)) return 0;
    const raw = String(type || '').toLowerCase().startsWith('percent') ? Math.round((Math.max(0, toPaise(base || 0)) * v) / 100) : toPaise(v);
    const cap = nonNeg(max) > 0 ? toPaise(max) : Infinity;
    return Math.max(0, Math.min(raw, cap));
};
