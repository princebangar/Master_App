export const DELIVERY_FEE = 30;
export const FREE_DELIVERY_ABOVE = 499;
export const GST_RATE = 0.05;
/** Why a coupon cannot be used on this subtotal, or null when it can. */
export function couponError(coupon, subtotal) {
  if (!coupon) return null;
  return subtotal < coupon.min
    ? `Add ₹${coupon.min - subtotal} more to use ${coupon.code}`
    : null;
}
/** Single place the bill is computed so Cart, Checkout and Order detail always agree. */
export function computeBill(subtotal, coupon, { delivery = DELIVERY_FEE } = {}) {
  const valid = coupon && !couponError(coupon, subtotal) ? coupon : null;
  const fee =
    subtotal >= FREE_DELIVERY_ABOVE || valid?.freeDelivery ? 0 : delivery;
  let discount = 0;
  if (valid?.flat) discount = valid.flat;
  if (valid?.pct)
    discount = Math.min(Math.round((subtotal * valid.pct) / 100), valid.max);
  discount = Math.min(discount, subtotal);
  const tax = Math.round((subtotal - discount) * GST_RATE);
  return {
    subtotal,
    delivery: fee,
    discount,
    tax,
    total: subtotal - discount + tax + fee,
    coupon: valid?.code ?? null,
  };
}
/** Rupees with Indian digit grouping: 1250 -> "₹1,250", 125000 -> "₹1,25,000". Paise only when non-zero. */
export function formatINR(amount) {
  const n = Number(amount) || 0;
  const neg = n < 0;
  const [whole, paise] = Math.abs(n).toFixed(2).split('.');
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  const grouped = rest ? `${rest},${last3}` : last3;
  return `${neg ? '-' : ''}₹${grouped}${paise === '00' ? '' : `.${paise}`}`;
}

/**
 * The price per standard amount for a packed product, from its size label: "500 g" at 62 -> "₹12.4 / 100 g", "1 L" at 148 -> "₹14.8 / 100 ml",
 * "6 pcs" at 42 -> "₹7 / pc". Returns '' when the label has no amount we can compare (so nothing is shown rather than a guess).
 */
export function unitPrice(price, label) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(kg|g|gm|gms|l|ltr|litre|liter|ml|pcs|pc|pieces|piece)\b/i.exec(String(label || ''));
  const n = m ? Number(m[1]) : 0;
  const p = Number(price);
  if (!m || !(n > 0) || !(p > 0)) return '';
  const u = m[2].toLowerCase();
  let per; let name;
  if (u === 'kg' || u === 'g' || u === 'gm' || u === 'gms') {
    const grams = u === 'kg' ? n * 1000 : n;
    per = (p / grams) * 100; name = '100 g';
  } else if (u === 'ml' || u.startsWith('l')) {
    const ml = u === 'ml' ? n : n * 1000;
    per = (p / ml) * 100; name = '100 ml';
  } else {
    per = p / n; name = 'pc';
  }
  const shown = Math.round(per * 10) / 10;
  return `₹${Number.isInteger(shown) ? shown : shown.toFixed(1)} / ${name}`;
}
