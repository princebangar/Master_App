import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from '../../../../tests/helpers/testDb.js';
import { createResolver } from '../../settings/resolver.js';
import { PlatformSetting } from '../../settings/setting.model.js';
import { resolveEarningSlabs, resolveIncentive, resolveDeliveryFormula, fromLegacyRows } from '../earnings.js';
import { withMasterFees, resolveMasterFees } from '../platformFees.js';
import { tighten, ownLimit, resolvePromoCeiling, effectivePromoLimits } from '../../promotions/promoLimits.js';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };

describe('tighten: a ceiling only ever tightens, and zero means unlimited', () => {
    const cases = [
        // own, ceiling, expected
        [3, 5, 3], [5, 3, 3], [3, 3, 3],
        [0, 5, 5], [null, 5, 5], [undefined, 5, 5], ['', 5, 5], ['abc', 5, 5], [-2, 5, 5],
        [3, null, 3], [3, 0, 3], [3, undefined, 3],
        [0, null, null], [null, 0, null], [undefined, undefined, null],
        ['4', '6', 4],
    ];
    for (const [own, ceiling, expected] of cases) {
        test(`own ${JSON.stringify(own)} with ceiling ${JSON.stringify(ceiling)} is ${expected}`, () => {
            assert.equal(tighten(own, ceiling), expected);
        });
    }
    test('raising the ceiling never makes a live code more generous', () => {
        for (const own of [1, 2, 3, 10]) for (let ceiling = 1; ceiling < 20; ceiling += 1) assert.ok(tighten(own, ceiling) <= own);
    });
    test('ownLimit: booleans and garbage are no limit', () => {
        for (const v of [true, false, NaN, Infinity, {}, [], 0, -1]) assert.equal(ownLimit(v), v === Infinity ? null : null, String(v));
        assert.equal(ownLimit(7), 7);
    });
});

describe('legacy rows', () => {
    test('are reshaped, with missing numbers as 0 and an open end as null', () => {
        const out = fromLegacyRows([{ _id: 'a1', name: ' Near ', minDistance: '0', maxDistance: 3, userDeliveryFee: 20, commissionPerKm: 0, basePayout: 15 }, { minDistance: 3 }]);
        assert.deepEqual(out[0], { distanceRuleId: 'a1', name: 'Near', minDistance: 0, maxDistance: 3, userDeliveryFee: 20, commissionPerKm: 0, basePayout: 15 });
        assert.deepEqual([out[1].maxDistance, out[1].userDeliveryFee, out[1].distanceRuleId], [null, 0, null]);
        assert.deepEqual(fromLegacyRows(null), []);
    });
});

describe('Master settings over the module\'s own (real MongoDB)', () => {
    let db; let s;
    before(async () => { db = await startTestDb(); await PlatformSetting.init(); }, { timeout: 180000 });
    after(async () => { await db?.stop(); });
    beforeEach(async () => { await db.clear(); s = createResolver({ log: quiet }); });

    const legacy = () => [{ _id: 'r1', minDistance: 0, maxDistance: 3, userDeliveryFee: 20, basePayout: 15, commissionPerKm: 0 }];

    describe('earning slabs', () => {
        test('nothing saved in Master: the module keeps its own table, and says so', async () => {
            const r = await resolveEarningSlabs({ vertical: 'food', loadLegacy: async () => legacy(), settings: s });
            assert.equal(r.slabs.length, 1);
            assert.equal(r.level, 'legacy');
            assert.match(r.source, /not yet set in Master/);
        });

        test('a table saved in Master wins, at the level it was saved', async () => {
            await s.set('earnings.distanceSlabs', { level: 'vertical', scopeId: 'food', value: [{ minDistance: 0, commissionPerKm: 7, basePayout: 30 }] });
            const r = await resolveEarningSlabs({ vertical: 'food', loadLegacy: async () => legacy(), settings: s });
            assert.equal(r.slabs[0].basePayout, 30);
            assert.equal(r.level, 'vertical');
            const other = await resolveEarningSlabs({ vertical: 'quickCommerce', loadLegacy: async () => legacy(), settings: s });
            assert.equal(other.level, 'legacy', 'another vertical is unaffected');
        });

        test('a zone table beats the vertical one only inside that zone', async () => {
            await s.set('earnings.distanceSlabs', { level: 'vertical', scopeId: 'food', value: [{ minDistance: 0, commissionPerKm: 7, basePayout: 30 }] });
            await s.set('earnings.distanceSlabs', { level: 'zone', scopeId: 'indore', value: [{ minDistance: 0, commissionPerKm: 9, basePayout: 40 }] });
            assert.equal((await resolveEarningSlabs({ vertical: 'food', zoneId: 'indore', settings: s })).slabs[0].basePayout, 40);
            assert.equal((await resolveEarningSlabs({ vertical: 'food', zoneId: 'palampur', settings: s })).slabs[0].basePayout, 30);
        });

        test('no table anywhere and no legacy loader is an empty table, never a throw', async () => {
            const r = await resolveEarningSlabs({ vertical: 'food', settings: s });
            assert.deepEqual([r.slabs, r.level, r.source], [[], null, 'No table configured']);
        });

        test('a legacy loader that throws is an empty table, not a failed order', async () => {
            const r = await resolveEarningSlabs({ vertical: 'food', loadLegacy: async () => { throw new Error('db down'); }, settings: s });
            assert.deepEqual(r.slabs, []);
        });

        test('a settings read that throws falls back to the legacy table', async () => {
            const broken = { get: async () => { throw new Error('settings down'); } };
            const r = await resolveEarningSlabs({ vertical: 'food', loadLegacy: async () => legacy(), settings: broken });
            assert.equal(r.slabs.length, 1);
        });
    });

    describe('rider incentive', () => {
        test('no rule anywhere is NO incentive (not an error, not a free payout)', async () => {
            const r = await resolveIncentive({ vertical: 'food', settings: s });
            assert.deepEqual([r.isEnabled, r.incentivePercent, r.level], [false, 0, null]);
        });
        test('the module\'s own rule is used until Master has one', async () => {
            const own = { isEnabled: true, minOrderAmount: 300, incentivePercent: 5 };
            assert.equal((await resolveIncentive({ vertical: 'food', legacy: own, settings: s })).level, 'legacy');
            await s.set('earnings.incentive', { level: 'global', value: { isEnabled: true, minOrderAmount: 500, incentivePercent: 8 } });
            const r = await resolveIncentive({ vertical: 'food', legacy: own, settings: s });
            assert.deepEqual([r.minOrderAmount, r.incentivePercent, r.level], [500, 8, 'global']);
        });
        test('a stored percent out of range is clamped when read, whoever stored it', async () => {
            await PlatformSetting.create({ level: 'global', scopeId: '*', key: 'earnings.incentive', value: { isEnabled: true, minOrderAmount: -5, incentivePercent: 900 } });
            const r = await resolveIncentive({ vertical: 'food', settings: s });
            assert.deepEqual([r.minOrderAmount, r.incentivePercent], [0, 100]);
        });
    });

    describe('delivery formula', () => {
        test('null until one is saved, then the normalised formula with its level', async () => {
            assert.equal(await resolveDeliveryFormula({ vertical: 'food', settings: s }), null);
            await s.set('earnings.formula', { level: 'vertical', scopeId: 'food', value: { customer: { base: 20, includedKm: 2, perKm: 5 }, rider: { base: 15, includedKm: 2, perKm: 4 } } });
            const r = await resolveDeliveryFormula({ vertical: 'food', settings: s });
            assert.equal(r.formula.customer.perKm, 5);
            assert.equal(r.level, 'vertical');
            assert.equal(await resolveDeliveryFormula({ vertical: 'quickCommerce', settings: s }), null);
        });
        test('a corrupt stored formula is null (the module\'s own table is used), not a failed order', async () => {
            await PlatformSetting.create({ level: 'global', scopeId: '*', key: 'earnings.formula', value: { customer: { base: -9 } } });
            assert.equal(await resolveDeliveryFormula({ vertical: 'food', settings: s }), null);
        });
        test('a settings read that throws is null', async () => {
            assert.equal(await resolveDeliveryFormula({ vertical: 'food', settings: { get: async () => { throw new Error('x'); } } }), null);
        });
    });

    describe('platform fee and its GST', () => {
        const own = { platformFee: 8, platformFeeGstRate: 18, gstRate: 5 };

        test('nothing in Master: the service\'s own settings come back untouched (same object)', async () => {
            assert.equal(await withMasterFees('food', own, { settings: s }), own);
        });
        test('Master\'s fee replaces only the fee; other fields are kept', async () => {
            await s.set('fees.platformFee', { level: 'vertical', scopeId: 'food', value: 12 });
            const out = await withMasterFees('food', own, { settings: s });
            assert.deepEqual(out, { platformFee: 12, platformFeeGstRate: 18, gstRate: 5 });
            assert.equal(own.platformFee, 8, 'the input is not mutated');
        });
        test('a zone fee beats the vertical fee in that zone, including a fee of 0', async () => {
            await s.set('fees.platformFee', { level: 'vertical', scopeId: 'food', value: 12 });
            await s.set('fees.platformFee', { level: 'zone', scopeId: 'free-zone', value: 0 });
            assert.equal((await withMasterFees('food', own, { zoneId: 'free-zone', settings: s })).platformFee, 0);
            assert.equal((await withMasterFees('food', own, { zoneId: 'elsewhere', settings: s })).platformFee, 12);
        });
        test('Master can set only the GST rate', async () => {
            await s.set('fees.platformFeeGstRate', { level: 'global', value: 0 });
            const out = await withMasterFees('food', own, { settings: s });
            assert.deepEqual([out.platformFee, out.platformFeeGstRate], [8, 0]);
        });
        test('a fee that is stored out of range, negative or not a number is ignored (the service\'s own stands)', async () => {
            await PlatformSetting.create({ level: 'global', scopeId: '*', key: 'fees.platformFee', value: -5 });
            await PlatformSetting.create({ level: 'global', scopeId: '*', key: 'fees.platformFeeGstRate', value: 'lots' });
            assert.deepEqual(await resolveMasterFees('food', null, s), { platformFee: null, platformFeeGstRate: null });
            assert.equal(await withMasterFees('food', own, { settings: s }), own);
        });
        test('no service settings at all still works', async () => {
            await s.set('fees.platformFee', { level: 'global', value: 9 });
            assert.deepEqual(await withMasterFees('food', null, { settings: s }), { platformFee: 9 });
        });
        test('a settings failure leaves the service\'s own fee in place', async () => {
            assert.equal(await withMasterFees('food', own, { settings: { getMany: async () => { throw new Error('x'); } } }), own);
        });
    });

    describe('promo ceilings', () => {
        test('no ceiling set: none applied', async () => {
            assert.deepEqual(await resolvePromoCeiling({ vertical: 'food', settings: s }), { perUser: null, total: null, perUserLevel: null, totalLevel: null });
        });
        test('a vertical ceiling tightens a code and fills in an unlimited one', async () => {
            await s.set('promo.maxUsesPerUser', { level: 'vertical', scopeId: 'food', value: 3 });
            await s.set('promo.maxUsesTotal', { level: 'global', value: 1000 });
            const ceiling = await resolvePromoCeiling({ vertical: 'food', settings: s });
            assert.deepEqual([ceiling.perUser, ceiling.total, ceiling.perUserLevel, ceiling.totalLevel], [3, 1000, 'vertical', 'global']);
            assert.deepEqual((await effectivePromoLimits({ vertical: 'food', ownPerUser: 10, ownTotal: 0, settings: s })), { perUser: 3, total: 1000, ceiling });
            assert.equal((await effectivePromoLimits({ vertical: 'food', ownPerUser: 1, ownTotal: 50, settings: s })).perUser, 1, 'a stricter code keeps its own');
            assert.equal((await effectivePromoLimits({ vertical: 'food', ownTotal: 50, settings: s })).total, 50);
        });
        test('another vertical\'s ceiling does not apply', async () => {
            await s.set('promo.maxUsesPerUser', { level: 'vertical', scopeId: 'taxi', value: 1 });
            assert.equal((await resolvePromoCeiling({ vertical: 'food', settings: s })).perUser, null);
        });
        test('a settings failure means NO ceiling (a blip must not change who gets a discount)', async () => {
            assert.equal((await resolvePromoCeiling({ vertical: 'food', settings: { getMany: async () => { throw new Error('x'); } } })).perUser, null);
        });
    });
});
