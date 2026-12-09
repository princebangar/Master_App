// One place for "what may be typed" and "why is it wrong" for every kind of input in the app.
// <Field kind="phone" /> (components/Field.js) applies the keyboard, the length, strips anything else while typing or pasting,
// and shows the message below once the rider leaves the field. A form-level `error` always wins.

const L = /[A-Z]/;
const D = /[0-9]/;
const AN = /[A-Z0-9]/;

const upperAlnum = v => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Keeps only the characters that fit each position, in order (so a PAN can never start with a digit). */
function mask(v, classes) {
  let out = '';
  for (const ch of upperAlnum(v)) {
    const re = classes[out.length];
    if (!re) break;
    if (re.test(ch)) out += ch;
  }
  return out;
}

const PAN = [L, L, L, L, L, D, D, D, D, L];
const IFSC = [L, L, L, L, /0/, AN, AN, AN, AN, AN, AN];

export const digitsOnly = (v, max = 99) => String(v ?? '').replace(/\D/g, '').slice(0, max);

/** A 10-digit Indian mobile number. A pasted +91 / 91 / 0 in front is dropped; typing digit by digit is never cut. */
export const indianMobile = t => {
  let d = String(t ?? '').replace(/\D/g, '');
  if (d.length > 10 && d.startsWith('91')) d = d.slice(2);
  if (d.length > 10 && d.startsWith('0')) d = d.slice(1);
  return d.slice(0, 10);
};

/** Money: digits plus at most one dot and two decimals. */
export const amountOnly = (t, max = 7) => {
  const clean = String(t ?? '').replace(/[^\d.]/g, '');
  const [int = '', ...rest] = clean.split('.');
  const out = rest.length ? `${int}.${rest.join('').slice(0, 2)}` : int;
  return out.slice(0, max);
};

const need = (v, n, label) => (v.length === n ? '' : `${label} must be ${n} digits (${v.length}/${n})`);

export const RULES = {
  phone: {
    keyboardType: 'number-pad', maxLength: 16, sanitize: indianMobile,
    validate: v => (/^[6-9]\d{9}$/.test(v) ? '' : v.length < 10 ? `Enter a 10-digit mobile number (${v.length}/10)` : 'Mobile number must start with 6, 7, 8 or 9'),
  },
  pin: {
    keyboardType: 'number-pad', maxLength: 6, sanitize: v => digitsOnly(v, 6),
    validate: v => (/^[1-9]\d{5}$/.test(v) ? '' : v.length < 6 ? `PIN code must be 6 digits (${v.length}/6)` : 'PIN code cannot start with 0'),
  },
  aadhaar: {
    keyboardType: 'number-pad', maxLength: 12, sanitize: v => digitsOnly(v, 12),
    validate: v => (v.length !== 12 ? need(v, 12, 'Aadhaar number') : /^[2-9]/.test(v) ? '' : 'Aadhaar number cannot start with 0 or 1'),
  },
  pan: {
    keyboardType: 'default', maxLength: 10, autoCapitalize: 'characters', sanitize: v => mask(v, PAN),
    validate: v => (/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(v) ? '' : 'PAN format: ABCDE1234F (5 letters, 4 digits, 1 letter)'),
  },
  // Driving licence: state code + RTO + year + serial, 15 or 16 letters and digits (MP09 2016 0048123). Spaces and dashes are dropped.
  licence: {
    keyboardType: 'default', maxLength: 16, autoCapitalize: 'characters', sanitize: v => upperAlnum(v).slice(0, 16),
    validate: v => (/^[A-Z]{2}\d{13}$/.test(v) || /^[A-Z]{2}\d{2}\d{4}\d{7}$/.test(v) ? '' : 'Licence format: MP09 2016 0048123 (state code + 13 digits)'),
  },
  // Vehicle registration number: MP09CZ4412.
  vehicle: {
    keyboardType: 'default', maxLength: 11, autoCapitalize: 'characters', sanitize: v => upperAlnum(v).slice(0, 11),
    validate: v => (/^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$/.test(v) ? '' : 'Vehicle number format: MP09CZ4412 (state, RTO, letters, 4 digits)'),
  },
  account: {
    keyboardType: 'number-pad', maxLength: 18, sanitize: v => digitsOnly(v, 18),
    validate: v => (/^\d{9,18}$/.test(v) ? '' : `Account number must be 9 to 18 digits (${v.length} entered)`),
  },
  ifsc: {
    keyboardType: 'default', maxLength: 11, autoCapitalize: 'characters', sanitize: v => mask(v, IFSC),
    validate: v => (/^[A-Z]{4}0[A-Z0-9]{6}$/.test(v) ? '' : 'IFSC format: SBIN0001234 (4 letters, 0, then 6 letters or digits)'),
  },
  upi: {
    keyboardType: 'email-address', maxLength: 60, autoCapitalize: 'none', sanitize: v => String(v ?? '').replace(/\s/g, '').slice(0, 60),
    validate: v => (/^[\w.\-]{2,}@[A-Za-z]{2,}$/.test(v) ? '' : 'UPI ID format: name@bank'),
  },
  name: {
    keyboardType: 'default', maxLength: 80, autoCapitalize: 'words', sanitize: v => String(v ?? '').replace(/[^A-Za-z .'-]/g, '').replace(/\s{2,}/g, ' ').slice(0, 80),
    validate: v => (v.trim().length >= 3 ? '' : 'Name must be at least 3 letters'),
  },
  email: {
    keyboardType: 'email-address', maxLength: 120, autoCapitalize: 'none', sanitize: v => String(v ?? '').replace(/\s/g, '').slice(0, 120),
    validate: v => (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) ? '' : 'Enter a valid email, e.g. name@gmail.com'),
  },
  // The 6-digit sign-in code and the customer's 4-digit delivery code.
  otp: {
    keyboardType: 'number-pad', maxLength: 6, sanitize: v => digitsOnly(v, 6),
    validate: v => need(v, 6, 'The code'),
  },
  otp4: {
    keyboardType: 'number-pad', maxLength: 4, sanitize: v => digitsOnly(v, 4),
    validate: v => need(v, 4, 'The delivery code'),
  },
  // Whole numbers (counts, minutes).
  int: { keyboardType: 'number-pad', maxLength: 4, sanitize: v => digitsOnly(v, 4), validate: () => '' },
  // Money: one dot, 2 decimals, up to 7 characters.
  amount: {
    keyboardType: 'decimal-pad', maxLength: 10, sanitize: v => amountOnly(v, 7),
    validate: v => (!v || v === '.' || Number.isNaN(parseFloat(v)) ? 'Enter a valid amount' : ''),
  },
};

/** Message for `kind`, or '' when fine. Empty values are the form's job (required) so they pass here. */
export function ruleMessage(kind, value) {
  const r = RULES[kind];
  const v = String(value ?? '');
  if (!r || !v) return '';
  return r.validate(v);
}
