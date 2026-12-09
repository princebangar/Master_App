import { toPaise, fromPaise } from '../money.util.js';

export { toPaise, fromPaise };

/**
 * Pure helpers of the finance slice: ledger accounts/keys of a withdrawal, the status words, masking, amount parsing.
 *
 * LEDGER OF A WITHDRAWAL (integer paise, every posting balances, keyed once per request):
 *   hold     driver wallet  -amount  |  `taxi_withdrawal` +amount     at the request: the money is set aside, so the driver's balance already
 *                                                                      excludes it and a second request cannot spend it again
 *   paid     `taxi_withdrawal` -amount  |  `taxi_bank` +amount         the admin paid it out (manual transfer; a reference is recorded)
 *   release  `taxi_withdrawal` -amount  |  driver wallet +amount       rejected or cancelled: the hold goes back
 * `taxi_withdrawal` therefore always equals the sum of the requests still waiting (pending or approved).
 */
export const WITHDRAWAL_ACCOUNT = 'taxi_withdrawal';
export const WITHDRAWAL_KIND = Object.freeze({ HOLD: 'taxi.withdrawal.hold', PAID: 'taxi.withdrawal.paid', RELEASE: 'taxi.withdrawal.release' });
export const wkey = Object.freeze({
    hold: (id) => `withdrawal:${id}:hold`,
    paid: (id) => `withdrawal:${id}:paid`,
    release: (id) => `withdrawal:${id}:release`,
});

/** The old backend's `completed` is a request that was approved and paid; its `cancelled` is a rejected one. */
export const canonicalStatus = (s) => ({ completed: 'paid' }[s] || s || 'pending');
export const WAITING = ['pending', 'approved'];

/** The status words the old withdrawal list page filters by, to the canonical states they stand for. */
export const FILTER_STATES = Object.freeze({
    pending: ['pending', 'approved'], completed: ['paid', 'completed'], cancelled: ['rejected', 'cancelled'], approved: ['approved'], paid: ['paid', 'completed'], rejected: ['rejected'],
});

/** The three words the driver-grouped list page understands (it has no "approved" or "paid"). */
export const listStatusWord = (s) => ({ pending: 'pending', approved: 'pending', paid: 'completed', completed: 'completed', rejected: 'cancelled', cancelled: 'cancelled' }[s] || 'pending');

/** Rupees from a request body: finite, positive, at most 2 decimals, bounded. */
export const parseRupees = (v, { max = 1_000_000 } = {}) => {
    const n = typeof v === 'string' ? Number(v.trim()) : v;
    if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null;
    if (Math.abs(Math.round(n * 100) - n * 100) > 1e-6) return null;
    return n > max ? null : n;
};

/** A payout detail as shown after it was saved: only the last 4 characters of anything long. */
export const maskDetail = (v) => {
    const s = String(v ?? '').trim();
    if (!s) return '';
    return s.length <= 4 ? '*'.repeat(s.length) : `${'*'.repeat(Math.min(12, s.length - 4))}${s.slice(-4)}`;
};

export const maskPhone = (p) => { const s = String(p || ''); return s.length <= 4 ? s : `${'*'.repeat(Math.max(0, s.length - 4))}${s.slice(-4)}`; };

export const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
