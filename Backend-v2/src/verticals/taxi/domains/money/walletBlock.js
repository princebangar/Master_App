/**
 * Can a driver take rides, as far as money goes? A pure function over the driver document, cheap enough for the dispatch
 * eligibility filter (it runs per candidate driver) and for "go online".
 *
 * It reads the denormalised `wallet` on the driver (balance in RUPEES, cashLimit in rupees). That copy is a CACHE of the
 * ledger (see driverWallet.service.js `refreshCache`): it is used here only for this advisory check, is rebuilt from the
 * ledger after every money movement and by the sweep, and no payout or settlement ever reads it.
 *
 * Rule enforced: the CASH-IN-HAND CEILING. A driver who collected cash owes the platform its commission, so a cash ride
 * debits his wallet and the balance goes negative; once he owes more than `cashLimit` he cannot take rides until he tops up
 * or settles. NOT enforced: the "minimum balance to get an order" setting (settings.wallet().driverMinBalanceForRide,
 * default Rs 100). Enforcing it with that default would stop every new driver (balance 0) from going online until he
 * topped up; the old backend did that with a joining bonus smaller than the minimum. That is a product decision (see the
 * slice 4A report), so the setting is shown in the wallet view but does not block.
 */
export const walletBlockReason = (driver) => {
    const w = driver?.wallet || {};
    const balance = Number(w.balance) || 0;
    const cashLimit = Math.max(0, Number(w.cashLimit ?? 500));
    if (balance < -cashLimit) {
        return `You owe Rs ${Math.round(-balance * 100) / 100} in cash commission, which is over your limit of Rs ${cashLimit}. Please top up your wallet to continue.`;
    }
    return null;
};
