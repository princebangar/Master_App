/**
 * Two verticals (food and quick commerce) answer the SAME socket events, because the shipped apps emit the same names for both. A customer's
 * `join-tracking <orderId>` therefore reaches both handlers, and only one of them owns that order. Each vertical registers here how to
 * recognise its own orders, so the one that does NOT own it stays silent instead of telling the customer "denied" for an order that is fine.
 */
const claimers = new Map();

export const orderClaims = {
    /** `owns(ref)` -> true when `ref` (an order id or display id) is an order of this vertical. */
    register(vertical, owns) { claimers.set(vertical, owns); },
    /** Does ANOTHER vertical own this order? */
    async claimedByAnother(vertical, ref) {
        for (const [name, owns] of claimers) {
            if (name === vertical) continue;
            try { if (await owns(ref)) return true; } catch { /* an unreachable check must not turn a denial into silence */ }
        }
        return false;
    },
};
