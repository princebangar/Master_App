import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);

/**
 * Password hashing with scrypt (built into Node, no native module to install).
 * Stored form: `scrypt$N$r$p$salt$hash` (salt and hash base64), so the cost can be raised later and old
 * hashes still verify. Comparison is constant time.
 */
const PARAMS = { N: 16384, r: 8, p: 1, keyLen: 64 };
const MAXMEM = 64 * 1024 * 1024;

export const hashPassword = async (password) => {
    const pw = String(password ?? '');
    if (!pw) throw new Error('password required');
    const salt = crypto.randomBytes(16);
    const hash = await scrypt(pw.normalize('NFKC'), salt, PARAMS.keyLen, { N: PARAMS.N, r: PARAMS.r, p: PARAMS.p, maxmem: MAXMEM });
    return `scrypt$${PARAMS.N}$${PARAMS.r}$${PARAMS.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
};

// A real hash of a random string, used to spend the same time when the account does not exist.
let dummy = null;
const dummyHash = async () => { dummy ||= await hashPassword(crypto.randomBytes(12).toString('hex')); return dummy; };

const parseStored = (stored) => {
    if (typeof stored !== 'string') return null;
    const [tag, N, r, p, saltB64, hashB64, ...extra] = stored.split('$');
    if (tag !== 'scrypt' || extra.length || !saltB64 || !hashB64) return null;
    const n = Number(N); const rr = Number(r); const pp = Number(p);
    // Bounded: a stored value is trusted, but a corrupted one must not ask scrypt for gigabytes.
    if (![n, rr, pp].every(Number.isInteger) || n < 2 || n > 2 ** 20 || (n & (n - 1)) !== 0 || rr < 1 || rr > 16 || pp < 1 || pp > 16) return null;
    const salt = Buffer.from(saltB64, 'base64'); const expected = Buffer.from(hashB64, 'base64');
    return salt.length && expected.length ? { n, r: rr, p: pp, salt, expected } : null;
};

export const verifyPassword = async (password, stored) => {
    const parsed = parseStored(stored);
    const target = parsed || parseStored(await dummyHash());
    const actual = await scrypt(String(password ?? '').normalize('NFKC'), target.salt, target.expected.length, { N: target.n, r: target.r, p: target.p, maxmem: MAXMEM });
    const same = actual.length === target.expected.length && crypto.timingSafeEqual(actual, target.expected);
    return Boolean(parsed) && same;
};

/** Policy for a NEW password: at least 8 characters, a letter and a digit, not absurdly long. */
export const passwordProblem = (pw) => {
    const s = String(pw ?? '');
    if (s.length < 8) return 'Password must be at least 8 characters';
    if (s.length > 128) return 'Password is too long';
    if (!/[A-Za-z]/.test(s) || !/\d/.test(s)) return 'Password must contain a letter and a number';
    return null;
};

export const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
