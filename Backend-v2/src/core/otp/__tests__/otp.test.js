import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from '../../../../tests/helpers/testDb.js';
import { createOtpService, OtpChallenge, normalizePhone } from '../otp.js';
import { config } from '../../../platform/config/env.js';

let db;
let sent;
let clock;
let svc;
const sender = { send: async (m) => { sent.push(m); } };

before(async () => {
    db = await startTestDb();
    await OtpChallenge.init();
});
after(() => db.stop());
beforeEach(async () => {
    await db.clear();
    sent = [];
    clock = 1_700_000_000_000;
    svc = createOtpService({ sender, now: () => clock, config });
});

const lastCode = () => sent.at(-1).code;
const rejects = (p, code) => assert.rejects(p, (e) => (code ? e.code === code : true));

describe('phone numbers', () => {
    test('+91 and leading zero compare as the same 10 digits; junk is refused', () => {
        assert.equal(normalizePhone('+91 98765-43210'), '9876543210');
        assert.equal(normalizePhone('09876543210'), '9876543210');
        assert.equal(normalizePhone('12345'), null);
        assert.equal(normalizePhone(null), null);
        assert.equal(normalizePhone('9'.repeat(16)), null);
    });
});

describe('otp', () => {
    test('a correct code works once; the same code again is refused', async () => {
        await svc.request('login', '9876543210');
        assert.match(lastCode(), /^\d{4}$/);
        assert.deepEqual(await svc.verify('login', '+919876543210', lastCode()), { phone: '9876543210' });
        await rejects(svc.verify('login', '9876543210', lastCode()), 'OTP_EXPIRED');
    });

    test('the code is not stored in the clear', async () => {
        await svc.request('login', '9876543210');
        const row = await OtpChallenge.findOne().lean();
        assert.equal(row.code, undefined);
        assert.match(row.codeHash, /^[a-f0-9]{64}$/);
    });

    test('a code is bound to its purpose and phone', async () => {
        await svc.request('login', '9876543210');
        const code = lastCode();
        await rejects(svc.verify('phone-change', '9876543210', code), 'OTP_EXPIRED');
        await rejects(svc.verify('login', '9876543211', code), 'OTP_EXPIRED');
        await svc.verify('login', '9876543210', code);
    });

    test('five wrong guesses kill the code, even if the sixth is right', async () => {
        await svc.request('login', '9876543210');
        const right = lastCode();
        const wrong = right === '0000' ? '1111' : '0000';
        for (let i = 0; i < 5; i += 1) await rejects(svc.verify('login', '9876543210', wrong), 'OTP_WRONG');
        await rejects(svc.verify('login', '9876543210', right), 'OTP_ATTEMPTS');
    });

    test('parallel guesses cannot exceed the attempt cap', async () => {
        await svc.request('login', '9876543210');
        const right = lastCode();
        const wrong = right === '0000' ? '1111' : '0000';
        const results = await Promise.allSettled(Array.from({ length: 20 }, () => svc.verify('login', '9876543210', wrong)));
        assert.equal(results.filter((r) => r.reason?.code === 'OTP_WRONG').length, 5);
        assert.equal((await OtpChallenge.findOne().lean()).attempts, 5);
    });

    test('two simultaneous correct submissions: one wins', async () => {
        await svc.request('login', '9876543210');
        const results = await Promise.allSettled([svc.verify('login', '9876543210', lastCode()), svc.verify('login', '9876543210', lastCode())]);
        assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    });

    test('a code expires after five minutes', async () => {
        await svc.request('login', '9876543210');
        clock += 5 * 60_000 + 1;
        await rejects(svc.verify('login', '9876543210', lastCode()), 'OTP_EXPIRED');
    });

    test('asking again too soon is refused; after the cooldown the new code replaces the old one', async () => {
        await svc.request('login', '9876543210');
        const first = lastCode();
        await rejects(svc.request('login', '9876543210'), 'OTP_COOLDOWN');
        clock += 31_000;
        await svc.request('login', '9876543210');
        if (first !== lastCode()) await rejects(svc.verify('login', '9876543210', first), 'OTP_WRONG');
        await svc.verify('login', '9876543210', lastCode());
    });

    test('at most five codes an hour per number and purpose', async () => {
        for (let i = 0; i < 5; i += 1) { await svc.request('login', '9876543210'); clock += 31_000; }
        await rejects(svc.request('login', '9876543210'), 'OTP_LIMIT');
        await svc.request('login', '9876543211'); // another number is unaffected
        clock += 3600_000;
        await svc.request('login', '9876543210');
    });

    test('a sender that fails leaves no live code and does not count against the cooldown', async () => {
        const bad = createOtpService({ sender: { send: async () => { throw new Error('sms down'); } }, now: () => clock, config });
        await assert.rejects(bad.request('login', '9876543210'), (e) => e.statusCode === 503);
        assert.equal(await OtpChallenge.countDocuments(), 0);
        await svc.request('login', '9876543210');
    });

    test('garbage input is a 400, not a crash', async () => {
        await rejects(svc.request('login', 'abc'));
        await rejects(svc.verify('login', '9876543210', ''));
        await rejects(svc.verify('login', '9876543210', { $gt: '' }));
        await rejects(svc.verify('login', { $ne: null }, '1234'));
    });
});
