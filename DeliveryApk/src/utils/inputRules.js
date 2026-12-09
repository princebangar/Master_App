// Shared sanitizers + validators for text inputs. Sanitizers run in onChangeText
// (so typing and paste can never exceed the limit); validators return an error
// message string, or '' when the value is fine.

export const digitsOnly = (t, max) => String(t ?? '').replace(/\D/g, '').slice(0, max);
/**
 * A 10-digit Indian mobile number. The +91 is shown as a fixed prefix, so a value pasted with a country code
 * (+91 98765 43210, 919876543210) or a trunk 0 (09876543210) is trimmed to its 10 digits. Typing digit by digit is never
 * cut: only a value longer than 10 digits is trimmed.
 */
export const indianMobile = t => {
  let d = String(t ?? '').replace(/\D/g, '');
  if (d.length > 10 && d.startsWith('91')) d = d.slice(2);
  if (d.length > 10 && d.startsWith('0')) d = d.slice(1);
  return d.slice(0, 10);
};
export const alnumUpper = (t, max) =>
  String(t ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, max);
/** Amount: digits plus at most one dot and two decimals. */
export const amountOnly = (t, max = 7) => {
  const clean = String(t ?? '').replace(/[^\d.]/g, '');
  const [int = '', ...rest] = clean.split('.');
  const out = rest.length ? `${int}.${rest.join('').slice(0, 2)}` : int;
  return out.slice(0, max);
};
/** Vehicle plate / licence style: letters, digits, dash, space. */
export const plateOnly = (t, max = 16) =>
  String(t ?? '').replace(/[^A-Za-z0-9\- ]/g, '').toUpperCase().slice(0, max);
export const nameOnly = (t, max = 60) =>
  String(t ?? '').replace(/[^A-Za-z .'-]/g, '').slice(0, max);

export const LIMITS = { phone: 10, pin: 6, pan: 10, account: 18, ifsc: 11, aadhaar: 12, otp: 6 };

export const validate = {
  required: (v, label) => (String(v ?? '').trim() ? '' : `${label} is required`),
  name: v => {
    const t = String(v ?? '').trim();
    if (!t) return 'Full name is required';
    return t.length < 3 ? 'Name must be at least 3 letters' : '';
  },
  phone: v => {
    const t = String(v ?? '');
    if (!t) return 'Mobile number is required';
    if (t.length !== 10) return 'Enter a 10-digit mobile number';
    return /^[6-9]/.test(t) ? '' : 'Mobile number must start with 6, 7, 8 or 9';
  },
  email: v => {
    const t = String(v ?? '').trim();
    if (!t) return 'Email address is required';
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(t) ? '' : 'Enter a valid email, e.g. name@gmail.com';
  },
  pin: v => (/^[1-9]\d{5}$/.test(String(v ?? '')) ? '' : 'PIN code must be 6 digits'),
  pan: v => (/^[A-Z]{5}\d{4}[A-Z]$/.test(String(v ?? '')) ? '' : 'PAN format: ABCDE1234F'),
  aadhaar: v => (/^\d{12}$/.test(String(v ?? '')) ? '' : 'Aadhaar must be 12 digits'),
  account: v => (/^\d{9,18}$/.test(String(v ?? '')) ? '' : 'Account number must be 9–18 digits'),
  ifsc: v => (/^[A-Z]{4}0[A-Z0-9]{6}$/.test(String(v ?? '')) ? '' : 'IFSC format: SBIN0001234'),
  upi: v => {
    const t = String(v ?? '').trim();
    if (!t) return 'UPI ID is required';
    return /^[\w.\-]{2,}@[A-Za-z]{2,}$/.test(t) ? '' : 'UPI ID format: name@bank';
  },
  vehicleNo: v => {
    const t = String(v ?? '').replace(/[\s-]/g, '');
    if (!t) return 'Vehicle number is required';
    return /^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$/.test(t)
      ? ''
      : 'Vehicle number format: MP09CZ4412';
  },
  licence: v => {
    const t = String(v ?? '').replace(/[\s-]/g, '');
    if (!t) return 'Driving licence number is required';
    return /^[A-Z]{2}\d{2}\d{4}\d{7}$/.test(t) || /^[A-Z]{2}\d{13}$/.test(t)
      ? ''
      : 'Licence format: MP09 2016 0048123 (state + 13 digits)';
  },
  amount: (v, { max, min = 1 } = {}) => {
    const n = parseFloat(v);
    if (!v || Number.isNaN(n)) return 'Enter an amount';
    if (n < min) return `Minimum amount is ₹${min}`;
    if (max != null && n > max) return `Amount cannot exceed your balance of ₹${max}`;
    return '';
  },
};

// ---- dates typed as DD/MM/YYYY (no date-picker library in the app)
/** Keeps digits and inserts the slashes while typing: 12041995 -> 12/04/1995. */
export const dateInput = t => {
  const d = String(t ?? '').replace(/\D/g, '').slice(0, 8);
  if (d.length > 4) return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
  if (d.length > 2) return `${d.slice(0, 2)}/${d.slice(2)}`;
  return d;
};
/** 'DD/MM/YYYY' -> a UTC Date, or null when it is not a real calendar date. */
export const parseDmy = v => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(v ?? ''));
  if (!m) return null;
  const [dd, mm, yyyy] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(Date.UTC(yyyy, mm - 1, dd));
  return d.getUTCFullYear() === yyyy && d.getUTCMonth() === mm - 1 && d.getUTCDate() === dd ? d : null;
};
export const isoDay = d => d.toISOString().slice(0, 10);
/** 'YYYY-MM-DD...' or a Date -> 'DD/MM/YYYY' ('' when empty). */
export const toDmy = v => {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;
};
const todayUtc = () => { const n = new Date(); return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate())); };
export const dateRules = {
  dob: v => {
    const d = parseDmy(v);
    if (!d) return 'Enter your date of birth as DD/MM/YYYY';
    const t = todayUtc();
    let age = t.getUTCFullYear() - d.getUTCFullYear();
    if (t.getUTCMonth() < d.getUTCMonth() || (t.getUTCMonth() === d.getUTCMonth() && t.getUTCDate() < d.getUTCDate())) age -= 1;
    if (d > t) return 'Date of birth cannot be in the future';
    if (age < 18) return 'You must be 18 or older to register';
    return age > 80 ? 'Check the year of birth' : '';
  },
  licenceExpiry: v => {
    const d = parseDmy(v);
    if (!d) return 'Enter the expiry date as DD/MM/YYYY';
    if (d < todayUtc()) return 'This licence has expired. Renew it to register';
    return d.getUTCFullYear() > todayUtc().getUTCFullYear() + 50 ? 'Check the expiry year' : '';
  },
};
