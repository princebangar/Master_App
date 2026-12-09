import { publicApi } from '../api/client';
import { useAsync } from './useAsync';

/**
 * The admin's free-delivery rule for a service, or null when it is off (then nothing about free delivery is shown).
 * Read from the public fee settings: { minOrderAmount, maxDistanceKm }.
 */
export function useFreeDelivery(vertical) {
  const base = vertical === 'qc' ? '/qc' : '/food';
  const req = useAsync(vertical ? `feeinfo:${base}` : null, () => publicApi(`${base}/admin/fee-settings/public`), { enabled: !!vertical });
  const rule = req.data?.freeDelivery;
  return rule && Number(rule.minOrderAmount) > 0 ? { minOrderAmount: Number(rule.minOrderAmount), maxDistanceKm: rule.maxDistanceKm ?? null } : null;
}

/**
 * The admin's ceiling for a cash-on-delivery order (rupees), or null when there is none. The server refuses a cash order above it at
 * Place order, so the checkout hides cash above it instead of letting the customer find out at the very end.
 */
export function useCodLimit(vertical) {
  const base = vertical === 'qc' ? '/qc' : '/food';
  const req = useAsync(vertical ? `feeinfo:${base}` : null, () => publicApi(`${base}/admin/fee-settings/public`), { enabled: !!vertical });
  const n = Number(req.data?.codOrderLimit);
  return n > 0 ? n : null;
}

/** What is still needed for free delivery, given the cart's item total: { left, reached } or null when the admin has no such rule. */
export const freeDeliveryProgress = (rule, total) => {
  if (!rule) return null;
  const left = Math.max(0, Math.round((rule.minOrderAmount - total) * 100) / 100);
  return { left, reached: left === 0, pct: Math.min(1, total / rule.minOrderAmount) };
};

/** Money saved on the lines that have a real list price above what is charged (plain items only: sizes and add-ons change the price). */
export const cartSavings = items =>
  Math.round(
    items.reduce((n, i) => {
      const plain = !i.variantId && !(i.addonIds || []).length;
      return plain && i.mrp > i.price ? n + (i.mrp - i.price) * i.qty : n;
    }, 0) * 100,
  ) / 100;
