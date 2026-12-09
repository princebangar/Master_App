/** A rupee amount on a card, as a whole number: "57", never "57.4" or "12.600000000000001". (Bills and checkout keep the exact amount.) */
export function formatMoney(n) {
  return String(Math.round(Number(n) || 0));
}

/** An amount that is actually charged (a fee, a bill, a payment button): the exact rupees, so "119.80" is never shown as "120" while 119.80 is taken. Whole amounts stay whole ("599"). */
export function formatExact(n) {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  return Number.isInteger(v) ? String(v) : v.toFixed(2);
}
