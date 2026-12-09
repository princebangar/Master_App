import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { resolveCommissionRate, scheduleCoversInstant, computeCommissionAmount, COMMISSION_SOURCES as SRC } from '../commissionRate.js';
import { computeSplit } from '../settlement.service.js';

const at = new Date('2026-10-20T12:00:00Z');
const sched = (over = {}) => ({ _id: 's1', restaurantId: null, label: '', commission: { type: 'percentage', value: 20 }, startsAt: '2026-10-19T00:00:00Z', endsAt: '2026-10-21T00:00:00Z', status: true, ...over });

describe('which commission applies to an order', () => {
    test('a window covers [start, end): start inclusive, end exclusive; paused, bad dates and bad instants never cover', () => {
        const s = sched();
        assert.equal(scheduleCoversInstant(s, '2026-10-19T00:00:00Z'), true);
        assert.equal(scheduleCoversInstant(s, '2026-10-20T23:59:59.999Z'), true);
        assert.equal(scheduleCoversInstant(s, '2026-10-21T00:00:00Z'), false);
        assert.equal(scheduleCoversInstant(s, '2026-10-18T23:59:59Z'), false);
        assert.equal(scheduleCoversInstant({ ...s, status: false }, at), false);
        assert.equal(scheduleCoversInstant({ ...s, startsAt: 'garbage' }, at), false);
        assert.equal(scheduleCoversInstant(s, 'garbage'), false);
        assert.equal(scheduleCoversInstant(null, at), false);
    });

    test('most specific wins: own schedule, then platform schedule, then the standing rate, then nothing', () => {
        const mine = sched({ _id: 'mine', restaurantId: 'r1', commission: { type: 'percentage', value: 5 }, label: 'Mine' });
        const plat = sched({ _id: 'plat', commission: { type: 'percentage', value: 20 } });
        const elsewhere = sched({ _id: 'other', restaurantId: 'r2', commission: { type: 'percentage', value: 1 } });
        const r = (schedules, extra = {}) => resolveCommissionRate({ defaultPercent: 10, schedules, restaurantId: 'r1', at, ...extra });
        assert.deepEqual([r([mine, plat, elsewhere]).source, r([mine, plat, elsewhere]).value, r([mine, plat]).scheduleId, r([mine, plat]).label], [SRC.SCHEDULE_RESTAURANT, 5, 'mine', 'Mine']);
        assert.deepEqual([r([plat, elsewhere]).source, r([plat, elsewhere]).value], [SRC.SCHEDULE_PLATFORM, 20]);
        assert.deepEqual([r([elsewhere]).source, r([elsewhere]).value], [SRC.RESTAURANT_DEFAULT, 10]);
        assert.deepEqual([r([], { defaultPercent: null }).source, r([], { defaultPercent: null }).value], [SRC.NONE, 0]);
        assert.equal(r([], { defaultPercent: 0 }).source, SRC.RESTAURANT_DEFAULT); // a configured 0% is a rate, not "unconfigured"
        assert.equal(r([], { defaultPercent: undefined }).source, SRC.NONE);
    });

    test('of two overlapping schedules of the same kind the one that started later wins; a schedule outside the window is ignored', () => {
        const older = sched({ _id: 'old', startsAt: '2026-10-18T00:00:00Z', commission: { type: 'percentage', value: 30 } });
        const newer = sched({ _id: 'new', startsAt: '2026-10-20T00:00:00Z', commission: { type: 'percentage', value: 15 } });
        assert.equal(resolveCommissionRate({ schedules: [older, newer], restaurantId: 'r1', at }).scheduleId, 'new');
        assert.equal(resolveCommissionRate({ schedules: [newer, older], restaurantId: 'r1', at }).scheduleId, 'new');
        assert.equal(resolveCommissionRate({ schedules: [newer], restaurantId: 'r1', at: new Date('2026-10-19T12:00:00Z') }).source, SRC.NONE);
    });

    test('plan mode charges no per-order commission whatever else is set', () => {
        const r = resolveCommissionRate({ defaultPercent: 10, schedules: [sched()], restaurantId: 'r1', at, mode: 'plan' });
        assert.deepEqual([r.value, r.source], [0, SRC.PLAN_MODE]);
    });

    test('the amount owed: a percentage of the food bill, a flat sum clamped to the bill, never negative, rounded to paise', () => {
        assert.equal(computeCommissionAmount(400, { type: 'percentage', value: 12.5 }), 50);
        assert.equal(computeCommissionAmount(333.33, { type: 'percentage', value: 7 }), 23.33);
        assert.equal(computeCommissionAmount(400, { type: 'amount', value: 55 }), 55);
        assert.equal(computeCommissionAmount(30, { type: 'amount', value: 55 }), 30);
        assert.equal(computeCommissionAmount(400, { type: 'percentage', value: 500 }), 400);
        assert.equal(computeCommissionAmount(400, { type: 'percentage', value: -5 }), 0);
        assert.equal(computeCommissionAmount(-10, { type: 'percentage', value: 10 }), 0);
        assert.equal(computeCommissionAmount(400, null), 0);
    });

    test('settlement split takes a plain percentage as before, or a resolved rate (flat or percentage)', () => {
        const order = { pricing: { subtotal: 400, total: 450, commissionableAmount: 400 }, riderTotalPayout: 0 };
        assert.equal(computeSplit(order, 10).commission, 40);
        assert.equal(computeSplit(order, { type: 'percentage', value: 10 }).commission, 40);
        const flat = computeSplit(order, { type: 'amount', value: 55 });
        assert.deepEqual([flat.commission, flat.restaurant], [55, 345]);
        assert.equal(flat.restaurant + flat.platform + flat.rider, flat.total); // still adds up to what the customer paid
    });
});
