/**
 * The restaurant's "free item above an order amount" offer, as the server priced it (`pricing.freebie` + the free line in `items`).
 * `earned`: the order reached a reward ({ name, minOrderValue, claimed }); the customer still chooses to take it (claimFreebie).
 * `next`: the nearest reward not reached yet ({ name, amountAway }), for "Add Rs 40 more for a free Gulab Jamun".
 * Returns null when the restaurant has no such offer for this cart.
 */
export function freebieSummary(pricingFreebie, items) {
  const earned = pricingFreebie?.earned || null;
  const next = pricingFreebie?.next || null;
  if (!earned && !next) return null;
  const line = (items || []).find(l => l && l.isFreebie);
  const money = n => Math.max(0, Math.round((Number(n) || 0) * 100) / 100);
  return {
    earned: earned
      ? {
          name: String(earned.name || line?.name || 'item'),
          minOrderValue: money(earned.minOrderValue),
          claimed: !!earned.claimed,
        }
      : null,
    next: next ? { name: String(next.name || 'item'), amountAway: money(next.amountAway) } : null,
  };
}
