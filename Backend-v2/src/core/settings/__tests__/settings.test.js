import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from '../../../../tests/helpers/testDb.js';
import { candidateScopes, pickWinner, explain, SCOPE_LEVELS } from '../scope.js';
import { coerce, assertScopeAllowed, isKnownKey, SETTINGS, defaultsFor } from '../registry.js';
import { createResolver, catalogue } from '../resolver.js';
import { PlatformSetting } from '../setting.model.js';

const row = (level, scopeId, value, key = 'finance.cashLimit') => ({ level, scopeId, key, value });
const quiet = { info() {}, warn() {}, error() {}, debug() {} };

describe('scope: precedence is partner > zone > vertical > global', () => {
    test('the levels, most specific first', () => {
        assert.deepEqual([...SCOPE_LEVELS], ['partner', 'zone', 'vertical', 'global']);
    });

    test('a level with no id is skipped, global is always last', () => {
        assert.deepEqual(candidateScopes({}), [{ level: 'global', scopeId: '*' }]);
        assert.deepEqual(candidateScopes({ zoneId: 'z1', vertical: 'food' }).map((s) => s.level), ['zone', 'vertical', 'global']);
        assert.deepEqual(candidateScopes({ partnerId: 'p', zoneId: 'z', vertical: 'v' }).map((s) => s.level), ['partner', 'zone', 'vertical', 'global']);
    });

    test('the most specific matching row wins, whatever order the database returns them in', () => {
        const rows = [row('global', '*', 1), row('vertical', 'food', 2), row('zone', 'z1', 3), row('partner', 'p1', 4)];
        const ctx = { partnerId: 'p1', zoneId: 'z1', vertical: 'food' };
        for (const order of [rows, [...rows].reverse(), [rows[2], rows[0], rows[3], rows[1]]]) {
            assert.equal(pickWinner(order, ctx).value, 4);
        }
        assert.equal(pickWinner(rows, { zoneId: 'z1', vertical: 'food' }).value, 3);
        assert.equal(pickWinner(rows, { vertical: 'food' }).value, 2);
        assert.equal(pickWinner(rows, {}).value, 1);
    });

    test('a row scoped to a DIFFERENT partner, zone or vertical never wins, even though it outranks global', () => {
        const rows = [row('global', '*', 1), row('partner', 'someone-else', 99), row('zone', 'other-zone', 98), row('vertical', 'taxi', 97)];
        const w = pickWinner(rows, { partnerId: 'p1', zoneId: 'z1', vertical: 'food' });
        assert.equal(w.value, 1);
        assert.equal(w.level, 'global');
    });

    test('a null or undefined value is "not set" and falls through; 0 and false are real values', () => {
        assert.equal(pickWinner([row('zone', 'z', null), row('global', '*', 5)], { zoneId: 'z' }).value, 5);
        assert.equal(pickWinner([row('zone', 'z', undefined), row('global', '*', 5)], { zoneId: 'z' }).value, 5);
        assert.equal(pickWinner([row('zone', 'z', 0), row('global', '*', 5)], { zoneId: 'z' }).value, 0);
        assert.equal(pickWinner([row('zone', 'z', false), row('global', '*', true)], { zoneId: 'z' }).value, false);
    });

    test('nothing set is found:false, and bad input is not a crash', () => {
        assert.equal(pickWinner([], {}).found, false);
        assert.equal(pickWinner(null, {}).found, false);
        assert.equal(pickWinner([null, undefined, {}], {}).found, false);
    });

    test('explain lists every level and marks the one in force', () => {
        const rows = [row('global', '*', 1), row('zone', 'z1', 3)];
        const e = explain(rows, { zoneId: 'z1', vertical: 'food' });
        assert.equal(e.effective, 3);
        assert.deepEqual(e.chain.map((c) => [c.level, c.set, c.effective]), [['zone', true, true], ['vertical', false, false], ['global', true, false]]);
        assert.equal(e.source, 'City / zone override');
    });
});

describe('registry: every value is validated before it is stored', () => {
    test('numbers: coerced, bounded, and a boolean or array is not a number', () => {
        assert.equal(coerce('fees.platformFee', '12.5'), 12.5);
        assert.equal(coerce('fees.platformFee', 0), 0);
        assert.throws(() => coerce('fees.platformFee', -1), /at least 0/);
        assert.throws(() => coerce('fees.platformFee', 1001), /at most 1000/);
        assert.throws(() => coerce('fees.platformFee', 'abc'), /must be a number/);
        assert.throws(() => coerce('fees.platformFee', NaN), /must be a number/);
        assert.throws(() => coerce('fees.platformFee', Infinity), /must be a number/);
        assert.throws(() => coerce('fees.platformFee', true), /must be a number/);
        assert.throws(() => coerce('fees.platformFee', [5]), /must be a number/);
        assert.equal(coerce('fees.platformFeeGstRate', 100), 100);
        assert.throws(() => coerce('fees.platformFeeGstRate', 100.01), /at most 100/);
    });

    test('booleans accept the spellings an admin form sends, and nothing else', () => {
        for (const t of [true, 'true', 'TRUE', '1', 'yes', 'on']) assert.equal(coerce('orders.cancelAfterAccept', t), true, String(t));
        for (const f of [false, 'false', '0', 'no', 'off']) assert.equal(coerce('orders.cancelAfterAccept', f), false, String(f));
        for (const bad of ['maybe', 2, {}]) assert.throws(() => coerce('orders.cancelAfterAccept', bad), /true or false/, String(bad));
    });

    test('null, undefined and "" CLEAR an override: that is not the same as zero', () => {
        for (const clear of [null, undefined, '']) assert.equal(coerce('finance.cashLimit', clear), null);
        assert.equal(coerce('finance.cashLimit', 0), 0);
    });

    test('an unknown key is refused (a typo must not persist)', () => {
        assert.throws(() => coerce('finance.cash_limt', 1), (e) => e.statusCode === 400 && /Unknown setting/.test(e.message));
        assert.equal(isKnownKey('toString'), false);
        assert.equal(isKnownKey('__proto__'), false);
    });

    test('the earning table is validated AND normalised (sorted, defaults filled)', () => {
        const out = coerce('earnings.distanceSlabs', [
            { minDistance: 5, maxDistance: null, commissionPerKm: 8, basePayout: 30 },
            { minDistance: 0, maxDistance: 5, commissionPerKm: 6, basePayout: 20, userDeliveryFee: 25 },
        ]);
        assert.deepEqual(out.map((b) => b.minDistance), [0, 5]);
        assert.equal(out[0].userDeliveryFee, 25);
        assert.equal(out[1].userDeliveryFee, 0);
        assert.equal(out[1].extraPerKm, 0);
        assert.equal(out[1].maxDistance, null);
    });

    test('earning table errors name the band', () => {
        const bad = (row2, re) => assert.throws(() => coerce('earnings.distanceSlabs', [row2]), re);
        bad({ minDistance: -1, commissionPerKm: 1, basePayout: 1 }, /Band 1: "from" must be 0 or more/);
        bad({ minDistance: 5, maxDistance: 5, commissionPerKm: 1, basePayout: 1 }, /"to" must be greater than "from"/);
        bad({ minDistance: 0, commissionPerKm: -1, basePayout: 1 }, /per-km rate/);
        bad({ minDistance: 0, commissionPerKm: 1, basePayout: 'x' }, /base payout/);
        assert.throws(() => coerce('earnings.distanceSlabs', []), /at least one distance band/);
        assert.throws(() => coerce('earnings.distanceSlabs', { not: 'a list' }), /list of distance bands/);
    });

    test('JSON text is accepted for objects, bad JSON is a clear error', () => {
        assert.deepEqual(coerce('earnings.incentive', '{"isEnabled":true,"minOrderAmount":300,"incentivePercent":5}'), { isEnabled: true, minOrderAmount: 300, incentivePercent: 5 });
        assert.throws(() => coerce('earnings.incentive', '{oops'), /valid JSON/);
    });

    test('the incentive rule is bounded', () => {
        assert.throws(() => coerce('earnings.incentive', { incentivePercent: 101 }), /between 0 and 100/);
        assert.throws(() => coerce('earnings.incentive', { minOrderAmount: -5 }), /0 or more/);
        assert.throws(() => coerce('earnings.incentive', [1]), /single rule/);
        assert.equal(coerce('earnings.incentive', {}).isEnabled, false);
    });

    test('the delivery formula goes through its own validation', () => {
        assert.throws(() => coerce('earnings.formula', { customer: { base: -1 }, rider: {} }), /Customer: base/);
        assert.equal(coerce('earnings.formula', { customer: { base: 20 }, rider: { base: 15 } }).customer.base, 20);
    });

    test('a key may only be set at the levels it allows', () => {
        assert.throws(() => assertScopeAllowed('platform.maintenanceMode', 'partner'), /cannot be set at the partner level/);
        assert.throws(() => assertScopeAllowed('promo.maxUsesPerUser', 'zone'), /Allowed: global, vertical/);
        assert.equal(assertScopeAllowed('finance.cashLimit', 'partner'), true);
        assert.throws(() => assertScopeAllowed('nope', 'global'), /Unknown setting/);
    });

    test('the registry cannot be edited at run time, and every entry is well formed', () => {
        assert.throws(() => { SETTINGS['fees.platformFee'].default = 99; }, TypeError, 'entries are frozen');
        for (const [key, def] of Object.entries(SETTINGS)) {
            assert.ok(['number', 'boolean', 'object'].includes(def.type), key);
            assert.ok(def.scopes.length && def.scopes.every((s) => SCOPE_LEVELS.includes(s)), key);
            assert.ok(def.label, key);
        }
    });

    test('defaultsFor and catalogue expose every key', () => {
        assert.equal(defaultsFor(['orders.holdSeconds'])['orders.holdSeconds'], 0);
        assert.equal(catalogue().length, Object.keys(SETTINGS).length);
    });
});

describe('resolver (real MongoDB)', () => {
    let db;
    before(async () => { db = await startTestDb(); await PlatformSetting.init(); }, { timeout: 180000 });
    after(async () => { await db?.stop(); });
    beforeEach(async () => { await db.clear(); });

    const mk = (opts = {}) => createResolver({ log: quiet, ...opts });

    test('nothing set returns the REGISTERED DEFAULT, not undefined and not an accidental zero', async () => {
        const r = await mk().get('finance.cashLimit');
        assert.deepEqual([r.value, r.isDefault, r.level], [0, true, null]);
        assert.equal((await mk().get('fees.platformFee')).value, null, 'unset means "service keeps its own", not 0');
        assert.equal((await mk().get('assignment.staleLocationMs')).value, 600000);
    });

    test('the chain against real rows: partner > zone > vertical > global', async () => {
        const s = mk();
        await s.set('finance.cashLimit', { level: 'global', value: 2000 });
        await s.set('finance.cashLimit', { level: 'vertical', scopeId: 'taxi', value: 2500 });
        await s.set('finance.cashLimit', { level: 'zone', scopeId: 'indore', value: 2200 });
        await s.set('finance.cashLimit', { level: 'partner', scopeId: 'rider-9', value: 1500 });

        const at = async (ctx) => (await s.get('finance.cashLimit', ctx)).value;
        assert.equal(await at({}), 2000);
        assert.equal(await at({ vertical: 'taxi' }), 2500);
        assert.equal(await at({ vertical: 'food' }), 2000, 'another vertical does not see taxi\'s override');
        assert.equal(await at({ vertical: 'taxi', zoneId: 'indore' }), 2200);
        assert.equal(await at({ vertical: 'taxi', zoneId: 'palampur' }), 2500, 'another zone does not see Indore\'s');
        assert.equal(await at({ vertical: 'taxi', zoneId: 'indore', partnerId: 'rider-9' }), 1500);
        assert.equal(await at({ partnerId: 'rider-1' }), 2000, 'another rider does not see rider-9\'s');
        const full = await s.get('finance.cashLimit', { vertical: 'taxi', zoneId: 'indore', partnerId: 'rider-9' });
        assert.equal(full.level, 'partner');
        assert.equal(full.source, 'Partner override');
        assert.equal(full.isDefault, false);
    });

    test('a write is visible immediately in the process that made it (no waiting out the cache)', async () => {
        const s = mk();
        assert.equal((await s.get('fees.platformFee')).value, null);
        await s.set('fees.platformFee', { level: 'global', value: 15, updatedBy: 'admin-1', reason: 'launch' });
        assert.equal((await s.get('fees.platformFee')).value, 15);
        const stored = await PlatformSetting.findOne({ key: 'fees.platformFee' }).lean();
        assert.deepEqual([stored.updatedBy, stored.reason, stored.scopeId], ['admin-1', 'launch', '*']);
    });

    test('clearing an override (value null) falls back to the next level and removes the row', async () => {
        const s = mk();
        await s.set('fees.platformFee', { level: 'global', value: 10 });
        await s.set('fees.platformFee', { level: 'zone', scopeId: 'z1', value: 20 });
        assert.equal((await s.get('fees.platformFee', { zoneId: 'z1' })).value, 20);
        assert.deepEqual(await s.set('fees.platformFee', { level: 'zone', scopeId: 'z1', value: null }), { key: 'fees.platformFee', level: 'zone', scopeId: 'z1', cleared: true });
        assert.equal((await s.get('fees.platformFee', { zoneId: 'z1' })).value, 10);
        assert.equal(await PlatformSetting.countDocuments({ key: 'fees.platformFee' }), 1);
    });

    test('0 is a real override: a zone with no platform fee beats a global one', async () => {
        const s = mk();
        await s.set('fees.platformFee', { level: 'global', value: 10 });
        await s.set('fees.platformFee', { level: 'zone', scopeId: 'free-zone', value: 0 });
        assert.equal((await s.get('fees.platformFee', { zoneId: 'free-zone' })).value, 0);
    });

    test('set() refuses: bad value, wrong level, missing scope id, unknown level, unknown key; and stores nothing', async () => {
        const s = mk();
        await assert.rejects(s.set('fees.platformFee', { level: 'global', value: 'abc' }), /must be a number/);
        await assert.rejects(s.set('platform.maintenanceMode', { level: 'partner', scopeId: 'p', value: true }), /cannot be set at the partner level/);
        await assert.rejects(s.set('finance.cashLimit', { level: 'zone', value: 5 }), /needs a zone id/);
        await assert.rejects(s.set('finance.cashLimit', { level: 'galaxy', scopeId: 'x', value: 5 }), /Unknown scope level/);
        await assert.rejects(s.set('nope', { level: 'global', value: 5 }), (e) => e.statusCode === 400);
        assert.equal(await PlatformSetting.countDocuments(), 0);
    });

    test('20 simultaneous saves of the same setting leave exactly one row (no setting that changes on refresh)', async () => {
        const s = mk();
        await Promise.all(Array.from({ length: 20 }, (_, i) => s.set('fees.platformFee', { level: 'global', value: i })));
        assert.equal(await PlatformSetting.countDocuments({ key: 'fees.platformFee' }), 1);
    });

    test('the cache holds for the TTL, then reads again', async () => {
        let t = 1_000_000;
        const s = mk({ ttlMs: 30_000, now: () => t });
        await PlatformSetting.create({ level: 'global', scopeId: '*', key: 'fees.platformFee', value: 10 });
        assert.equal((await s.get('fees.platformFee')).value, 10);
        await PlatformSetting.updateOne({ key: 'fees.platformFee' }, { value: 99 }); // changed behind its back
        assert.equal((await s.get('fees.platformFee')).value, 10, 'still cached');
        t += 29_999;
        assert.equal((await s.get('fees.platformFee')).value, 10);
        t += 2;
        assert.equal((await s.get('fees.platformFee')).value, 99, 'expired, re-read');
    });

    test('getMany resolves several keys in ONE query, and values() returns plain values', async () => {
        const s = mk();
        await PlatformSetting.create([
            { level: 'global', scopeId: '*', key: 'fees.platformFee', value: 10 },
            { level: 'vertical', scopeId: 'food', key: 'fees.platformFeeGstRate', value: 12 },
        ]);
        let queries = 0;
        const original = PlatformSetting.find;
        PlatformSetting.find = function patched(...args) { queries += 1; return original.apply(this, args); };
        try {
            const got = await s.getMany(['fees.platformFee', 'fees.platformFeeGstRate', 'orders.holdSeconds'], { vertical: 'food' });
            assert.equal(queries, 1);
            assert.deepEqual([got['fees.platformFee'].value, got['fees.platformFeeGstRate'].value, got['orders.holdSeconds'].value], [10, 12, 0]);
            assert.equal(got['orders.holdSeconds'].isDefault, true);
            await s.getMany(['fees.platformFee'], { vertical: 'food' });
            assert.equal(queries, 1, 'second call is served from the cache');
        } finally {
            PlatformSetting.find = original;
        }
        assert.deepEqual(await s.values(['fees.platformFee'], { vertical: 'food' }), { 'fees.platformFee': 10 });
    });

    test('an unknown key is a 400 for get, getMany and explainKey', async () => {
        const s = mk();
        await assert.rejects(s.get('nope'), (e) => e.statusCode === 400);
        await assert.rejects(s.getMany(['fees.platformFee', 'nope']), /Unknown setting\(s\): nope/);
        await assert.rejects(s.explainKey('nope'), (e) => e.statusCode === 400);
    });

    test('explainKey shows the whole chain and the registered default', async () => {
        const s = mk();
        await s.set('finance.cashLimit', { level: 'global', value: 2000 });
        await s.set('finance.cashLimit', { level: 'zone', scopeId: 'z1', value: 2200 });
        const e = await s.explainKey('finance.cashLimit', { zoneId: 'z1' });
        assert.equal(e.effective, 2200);
        assert.equal(e.registeredDefault, 0);
        assert.deepEqual(e.chain.map((c) => c.level), ['zone', 'global']);
        const none = await s.explainKey('fees.platformFee');
        assert.equal(none.effective, null);
        assert.equal(none.source, 'Registered default');
    });

    describe('when the database misbehaves, settings fail SAFE', () => {
        const withFind = async (replacement, fn) => {
            const original = PlatformSetting.find;
            PlatformSetting.find = replacement;
            try { return await fn(); } finally { PlatformSetting.find = original; }
        };

        test('a read that throws returns the default, and is NOT cached (a real override must not stay hidden)', async () => {
            const s = mk();
            await PlatformSetting.create({ level: 'global', scopeId: '*', key: 'fees.platformFee', value: 10 });
            const failed = await withFind(() => { throw new Error('connection reset'); }, () => s.get('fees.platformFee'));
            assert.deepEqual([failed.value, failed.isDefault, failed.source], [null, true, 'Registered default (read failed)']);
            assert.equal((await s.get('fees.platformFee')).value, 10, 'the very next call sees the real value');
        });

        test('a read that HANGS gives up after the timeout instead of stalling pricing', async () => {
            const s = mk({ readTimeoutMs: 40 });
            const started = Date.now();
            const r = await withFind(() => ({ lean: () => new Promise(() => {}) }), () => s.get('fees.platformFee'));
            assert.ok(Date.now() - started < 1500, 'returned promptly');
            assert.equal(r.isDefault, true);
        });

        test('the same for getMany: defaults, marked as failed, not cached', async () => {
            const s = mk();
            await PlatformSetting.create({ level: 'global', scopeId: '*', key: 'fees.platformFee', value: 10 });
            const failed = await withFind(() => { throw new Error('down'); }, () => s.getMany(['fees.platformFee']));
            assert.equal(failed['fees.platformFee'].source, 'Registered default (read failed)');
            assert.equal((await s.getMany(['fees.platformFee']))['fees.platformFee'].value, 10);
        });
    });
});
