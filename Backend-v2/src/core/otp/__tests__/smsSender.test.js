import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from '../../../../tests/helpers/testDb.js';
import { createOtpService, OtpChallenge } from '../otp.js';
import { renderTemplate, templateProblem, missingFields, sendViaProvider, createSmsSender, DEFAULT_URL } from '../smsSender.js';
import { createCredentials, smsFingerprint } from '../../settings/credentials.js';
import { config } from '../../../platform/config/env.js';

const TEMPLATE = 'Welcome to the ##var## powered by Appzeto.Your OTP for registration is ##var##.BGADEC';
const CFG = { url: '', apiKey: 'KEY-123', senderId: 'BGADEC', gwid: '2', templateId: '1007282516644508833', templateText: TEMPLATE, dltParam: '' };
const quiet = { warn() {}, error() {}, info() {} };
const reply = (body, status = 200) => async () => ({ ok: status < 400, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

describe('the SMS template', () => {
    test('the last ##var## is the code, an earlier one is the app name', () => {
        assert.equal(renderTemplate(TEMPLATE, { code: '4821', appName: 'Appzeto' }), 'Welcome to the Appzeto powered by Appzeto.Your OTP for registration is 4821.BGADEC');
        assert.equal(renderTemplate('Your OTP is ##var##', { code: '4821' }), 'Your OTP is 4821');
        assert.equal(renderTemplate('Code ##otp## for ##app##', { code: '4821', appName: 'Shop' }), 'Code 4821 for Shop');
    });
    test('a template with nowhere for the code is refused', () => {
        assert.ok(templateProblem('Hello there'));
        assert.ok(templateProblem(''));
        assert.equal(templateProblem(TEMPLATE), '');
    });
    test('missingFields says what to fill before the toggle can go on', () => {
        assert.deepEqual(missingFields({}), ['API key', 'sender id', 'DLT template id', 'template text']);
        assert.deepEqual(missingFields(CFG), []);
    });
});

describe('the provider call', () => {
    test('builds the request with the key, the number as 91xxxxxxxxxx, the sender, the rendered text and the DLT id', async () => {
        let seen;
        await sendViaProvider({ cfg: CFG, phone: '+91 98765-43210', text: 'hello 1234', fetchImpl: async (u) => { seen = new URL(u); return { ok: true, status: 200, text: async () => '{"ErrorCode":"000","ErrorMessage":"Success","JobId":"77"}' }; } });
        assert.equal(`${seen.origin}${seen.pathname}`, DEFAULT_URL.replace(/\/pushsms\.aspx$/, '/pushsms.aspx'));
        assert.equal(seen.searchParams.get('APIKey'), 'KEY-123');
        assert.equal(seen.searchParams.get('msisdn'), '919876543210');
        assert.equal(seen.searchParams.get('sid'), 'BGADEC');
        assert.equal(seen.searchParams.get('msg'), 'hello 1234');
        assert.equal(seen.searchParams.get('gwid'), '2');
        assert.equal(seen.searchParams.get('dlttemplateid'), '1007282516644508833');
    });
    test('the DLT parameter name can be changed', async () => {
        let seen;
        await sendViaProvider({ cfg: { ...CFG, dltParam: 'DLT_TE_ID' }, phone: '9876543210', text: 'x', fetchImpl: async (u) => { seen = new URL(u); return { ok: true, status: 200, text: async () => '{"ErrorCode":"000"}' }; } });
        assert.equal(seen.searchParams.get('DLT_TE_ID'), '1007282516644508833');
        assert.equal(seen.searchParams.get('dlttemplateid'), null);
    });
    test('a refusal, an HTTP error and a network failure all throw, and the message never holds the key or the code', async () => {
        await assert.rejects(sendViaProvider({ cfg: CFG, phone: '9876543210', text: 'code 5555', fetchImpl: reply({ ErrorCode: '006', ErrorMessage: 'Invalid Sender ID' }) }), (e) => /refused.*006.*Invalid Sender ID/.test(e.message) && !/KEY-123|5555/.test(e.message));
        await assert.rejects(sendViaProvider({ cfg: CFG, phone: '9876543210', text: 'x', fetchImpl: reply('boom', 500) }), /HTTP 500/);
        await assert.rejects(sendViaProvider({ cfg: CFG, phone: '9876543210', text: 'x', fetchImpl: async () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } }); } }), (e) => /could not reach/.test(e.message) && /ENOTFOUND/.test(e.message));
    });
});

describe('the OTP service with SMS on and off', () => {
    let db;
    before(async () => { db = await startTestDb(); await OtpChallenge.init(); });
    after(() => db.stop());
    beforeEach(() => db.clear());

    const cfgOf = (over) => ({ ...CFG, enabled: true, verified: true, brandName: '', source: 'master', ...over });
    const dev = { ...config, isProd: false, otp: { ...config.otp, fixedCode: '1234', relaxedLimits: true } };

    test('SMS ON: a real random code is made (not the dev fixed code), rendered into the template and sent', async () => {
        const calls = [];
        const sender = createSmsSender({ credentials: { sms: async () => cfgOf() }, config: dev, log: quiet, fetchImpl: async (u) => { calls.push(new URL(u)); return { ok: true, status: 200, text: async () => '{"ErrorCode":"000"}' }; } });
        const svc = createOtpService({ sender, config: dev });
        const codes = new Set();
        for (let i = 0; i < 6; i += 1) {
            await svc.request('login', `98765432${i}0`);
            const msg = calls.at(-1).searchParams.get('msg');
            const m = msg.match(/OTP for registration is (\d{4})\.BGADEC$/);
            assert.ok(m, msg);
            codes.add(m[1]);
        }
        assert.ok(codes.size > 1, 'the codes are random, not one fixed value');
        const msg = calls.at(-1).searchParams.get('msg');
        const phone = '9876543250';
        await svc.request('login', phone);
        const code = calls.at(-1).searchParams.get('msg').match(/is (\d{4})\./)[1];
        assert.deepEqual(await svc.verify('login', phone, code), { phone });
        assert.match(msg, /^Welcome to the Aodo powered by Appzeto\./);
    });

    test('SMS OFF (the mock): nothing is sent and the dev fixed code works', async () => {
        let hit = 0;
        const sender = createSmsSender({ credentials: { sms: async () => cfgOf({ enabled: false }) }, config: dev, log: quiet, fetchImpl: async () => { hit += 1; return { ok: true, status: 200, text: async () => '{}' }; } });
        const svc = createOtpService({ sender, config: dev });
        await svc.request('login', '9876543210');
        assert.equal(hit, 0);
        assert.deepEqual(await svc.verify('login', '9876543210', '1234'), { phone: '9876543210' });
    });

    test('SMS OFF in production refuses (no fixed code, no mock there)', async () => {
        const sender = createSmsSender({ credentials: { sms: async () => cfgOf({ enabled: false }) }, config: { ...config, isProd: true }, log: quiet });
        const svc = createOtpService({ sender, config: { ...config, isProd: true } });
        await assert.rejects(svc.request('login', '9876543210'), (e) => e.statusCode === 503);
    });

    test('SMS ON but not complete (no template id) behaves as OFF, never half-sends', async () => {
        let hit = 0;
        const sender = createSmsSender({ credentials: { sms: async () => cfgOf({ templateId: '' }) }, config: dev, log: quiet, fetchImpl: async () => { hit += 1; return { ok: true, status: 200, text: async () => '{}' }; } });
        assert.equal(await sender.isLive(), false);
        await createOtpService({ sender, config: dev }).request('login', '9876543210');
        assert.equal(hit, 0);
    });

    test('SMS ON and complete but never test-verified behaves as OFF: nothing is sent', async () => {
        let hit = 0;
        const sender = createSmsSender({ credentials: { sms: async () => cfgOf({ verified: false }) }, config: dev, log: quiet, fetchImpl: async () => { hit += 1; return { ok: true, status: 200, text: async () => '{}' }; } });
        assert.equal(await sender.isLive(), false);
        await createOtpService({ sender, config: dev }).request('login', '9876543210');
        assert.equal(hit, 0);
    });

    test('a provider failure makes the request fail and leaves no usable code behind', async () => {
        const sender = createSmsSender({ credentials: { sms: async () => cfgOf() }, config: dev, log: quiet, fetchImpl: reply({ ErrorCode: '013', ErrorMessage: 'Template mismatch' }) });
        const svc = createOtpService({ sender, config: dev });
        await assert.rejects(svc.request('login', '9876543210'), (e) => e.statusCode === 503);
        assert.equal(await OtpChallenge.countDocuments({}), 0);
    });
});

describe('credentials.sms()', () => {
    const profile = (sms) => ({ findById: () => ({ select: () => ({ lean: async () => ({ brand: { name: 'Shop' }, integrations: { sms } }) }) }) });
    test('the panel wins, .env fills the gaps, and .env alone never turns SMS on', async () => {
        const env = { SMS_INDIA_HUB_API_KEY: 'ENVKEY', SMS_INDIA_HUB_SENDER_ID: 'ENVSID', SMS_INDIA_HUB_GWID: '2' };
        const c = await createCredentials({ Model: profile({ senderId: 'PANEL' }), env, ttlMs: 0 }).sms();
        assert.equal(c.senderId, 'PANEL');
        assert.equal(c.apiKey, 'ENVKEY');
        assert.equal(c.gwid, '2');
        assert.equal(c.enabled, false);
        assert.equal(c.brandName, 'Shop');
        assert.equal((await createCredentials({ Model: profile({ enabled: true }), env, ttlMs: 0 }).sms()).enabled, true);
    });
    test('verified is true only while the settings in force are exactly the ones a test passed with', async () => {
        const env = {};
        const base = { apiKey: 'K', senderId: 'S', templateId: 'T', templateText: 'Your code ##var##', gwid: '2' };
        const cred = (sms) => createCredentials({ Model: profile(sms), env, ttlMs: 0 });
        const first = await cred(base).sms();
        assert.equal(first.verified, false);
        const hash = smsFingerprint(first);
        assert.equal((await cred({ ...base, verifiedHash: hash }).sms()).verified, true);
        for (const change of [{ apiKey: 'K2' }, { senderId: 'S2' }, { templateId: 'T2' }, { templateText: 'Your code is ##var##' }, { gwid: '3' }, { url: 'http://x.test/' }, { dltParam: 'tid' }]) {
            assert.equal((await cred({ ...base, ...change, verifiedHash: hash }).sms()).verified, false, `${Object.keys(change)[0]} must break the verification`);
        }
    });
});
