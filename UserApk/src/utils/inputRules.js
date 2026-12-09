// Shared input sanitizers and messages. Digits-only fields strip everything else (typing and paste)
// and cap at the exact length, so a value can never go past what the field allows.

export const digitsOnly = (t, max) => {
  const d = String(t ?? '').replace(/\D/g, '');
  return max ? d.slice(0, max) : d;
};

/** Whole-rupee amount: digits only, no leading zeros, capped at `maxDigits`. */
export const cleanAmount = (t, maxDigits = 6) => digitsOnly(t, maxDigits).replace(/^0+/, '');

export const PIN_LEN = 6;
export const PHONE_LEN = 10;

/** Indian PIN codes are 6 digits and never start with 0. Returns '' when fine. */
export function pincodeProblem(v) {
  if (!v) return 'Enter your 6-digit pincode';
  if (v.length < PIN_LEN) return `Pincode must be ${PIN_LEN} digits (${PIN_LEN - v.length} more to go)`;
  if (v[0] === '0') return 'Pincode cannot start with 0';
  return '';
}

export const phoneLengthProblem = v =>
  v && v.length < PHONE_LEN ? `Enter a ${PHONE_LEN}-digit mobile number (${PHONE_LEN - v.length} more to go)` : '';

/** Coupon codes: no spaces, upper case, capped. */
export const cleanCoupon = t => String(t ?? '').replace(/\s/g, '').toUpperCase().slice(0, 20);
