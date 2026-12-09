// One place for "what may be typed" and "why is it wrong" for numeric / ID inputs.
// <Field kind="phone" /> (screens/auth/ui.js) applies keyboard, maxLength, sanitising (typing + paste) and the blur-time message.

const L = /[A-Z]/;
const D = /[0-9]/;
const AN = /[A-Z0-9]/;
const NZ = /[1-9A-Z]/;
const upper = v => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Keeps only characters that fit the position classes, in order (so a PAN can never start with a digit). */
function mask(v, classes) {
  let out = '';
  for (const ch of upper(v)) {
    const re = classes[out.length];
    if (!re) break;
    if (re.test(ch)) out += ch;
  }
  return out;
}

const PAN = [L, L, L, L, L, D, D, D, D, L];
const IFSC = [L, L, L, L, /0/, AN, AN, AN, AN, AN, AN];
const GST = [D, D, L, L, L, L, L, D, D, D, D, L, NZ, /Z/, AN];

export const digitsOnly = (v, max = 99) => String(v ?? '').replace(/\D/g, '').slice(0, max);

/** Decimal with at most one dot, `dp` decimals and `int` whole digits (e.g. 99999.99). */
export function decimalOnly(v, int = 6, dp = 2) {
  let s = String(v ?? '').replace(/[^\d.]/g, '');
  const dot = s.indexOf('.');
  if (dot !== -1) s = s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, '');
  const [a, b] = s.split('.');
  const whole = a.slice(0, int);
  return b === undefined ? whole : `${whole}.${b.slice(0, dp)}`;
}

const need = (v, n, msg) => (v.length === n ? '' : msg);

export const RULES = {
  phone: {
    keyboardType: 'number-pad', maxLength: 10, sanitize: v => digitsOnly(v, 10),
    validate: v => (/^[6-9]\d{9}$/.test(v) ? '' : v.length < 10 ? `Enter a 10-digit mobile number (${v.length}/10)` : 'Mobile number must start with 6, 7, 8 or 9'),
  },
  pin: {
    keyboardType: 'number-pad', maxLength: 6, sanitize: v => digitsOnly(v, 6),
    validate: v => (/^[1-9]\d{5}$/.test(v) ? '' : v.length < 6 ? `PIN code must be 6 digits (${v.length}/6)` : 'PIN code cannot start with 0'),
  },
  pan: {
    keyboardType: 'default', maxLength: 10, autoCapitalize: 'characters', sanitize: v => mask(v, PAN),
    validate: v => (/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(v) ? '' : 'PAN format: ABCDE1234F (5 letters, 4 digits, 1 letter)'),
  },
  gst: {
    keyboardType: 'default', maxLength: 15, autoCapitalize: 'characters', sanitize: v => mask(v, GST),
    validate: v => (v.length === 15 ? '' : `GST number must be 15 characters, like 22ABCDE1234F1Z5 (${v.length}/15)`),
  },
  ifsc: {
    keyboardType: 'default', maxLength: 11, autoCapitalize: 'characters', sanitize: v => mask(v, IFSC),
    validate: v => (/^[A-Z]{4}0[A-Z0-9]{6}$/.test(v) ? '' : 'IFSC format: SBIN0001234 (4 letters, 0, then 6 letters or digits)'),
  },
  account: {
    keyboardType: 'number-pad', maxLength: 18, sanitize: v => digitsOnly(v, 18),
    validate: v => (/^\d{9,18}$/.test(v) ? '' : 'Account number must be 9–18 digits'),
  },
  fssai: {
    keyboardType: 'number-pad', maxLength: 14, sanitize: v => digitsOnly(v, 14),
    validate: v => need(v, 14, `FSSAI number must be 14 digits (${v.length}/14)`),
  },
  aadhaar: {
    keyboardType: 'number-pad', maxLength: 12, sanitize: v => digitsOnly(v, 12),
    validate: v => need(v, 12, `Aadhaar number must be 12 digits (${v.length}/12)`),
  },
  otp: {
    keyboardType: 'number-pad', maxLength: 6, sanitize: v => digitsOnly(v, 6),
    validate: v => need(v, 6, 'Enter the 6-digit code'),
  },
  // Whole numbers (quantities, minutes, counts). Pass `max` digits via the `digits` prop (default 4).
  int: { keyboardType: 'number-pad', maxLength: 4, sanitize: v => digitsOnly(v, 4), validate: () => '' },
  // Money / km / percent: one dot, 2 decimals.
  decimal: { keyboardType: 'decimal-pad', maxLength: 9, sanitize: v => decimalOnly(v, 6, 2), validate: v => (v === '.' ? 'Enter a valid number' : '') },
};

/** Message for `kind`, or '' when fine. Empty values are the form's job (required) so they pass here. */
export function ruleMessage(kind, value) {
  const r = RULES[kind];
  const v = String(value ?? '');
  if (!r || !v) return '';
  return r.validate(v);
}
