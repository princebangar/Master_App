import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCancellation, toCancelQuote, cancellationRefund } from '../refundPolicy.js';
import { normalizePolicy } from '../../../../../core/settings/cancellationPolicy.js';

const T0 = new Date('2026-01-01T12:00:00.000Z');
const at = (min) => new Date(T0.getTime() + min * 60_000);
const order = (over = {}) => ({
    orderStatus: 'created', createdAt: T0, statusHistory: [],
    payment: { method: 'wallet', status: 'paid' },
    pricing: { total: 325.8, subtotal: 280, tax: 14, deliveryFee: 20, pricesIncludeGst: false },
    dispatch: {},
    ...over,
});
const ev = (o, policy, now = at(1), role = 'USER') => evaluateCancellation({ order: o, role, policy: normalizePolicy(policy || {}), now });
const sum = (e) => e.refundPaise + e.feePaise + e.restaurantCompensationPaise + e.deliveryRetainedPaise;

describe('evaluateCancellation: who may cancel and what it costs (integer paise)', () => {
    test("the default policy is today's behaviour: free before cooking, food kept while cooking, no cancel once packed", () => {
        assert.equal(ev(order()).refundPaise, 32580);
        assert.equal(ev(order({ orderStatus: 'confirmed' })).refundPaise, 32580);
        const cook = ev(order({ orderStatus: 'preparing' }));
        assert.equal(cook.restaurantCompensationPaise, 29400);
        assert.equal(cook.refundPaise, 3180);
        for (const s of ['ready_for_pickup', 'reached_pickup', 'picked_up', 'reached_drop']) assert.equal(ev(order({ orderStatus: s })).allowed, false, s);
        assert.equal(ev(order({ orderStatus: 'ready_for_pickup' })).code, 'CANNOT_CANCEL');
    });

    test('restaurant, admin and system cancels always refund everything, whatever the policy says', () => {
        const harsh = { feeFlat: 50, feePercent: 50, restaurantCompensationPercent: 100, riderAssignedDeliveryFee: 'retain', customerCancelStates: ['created'] };
        const o = order({ orderStatus: 'preparing', dispatch: { status: 'accepted', deliveryPartnerId: 'r1' } });
        for (const role of ['RESTAURANT', 'ADMIN', 'SYSTEM']) {
            const e = ev(o, harsh, at(500), role);
            assert.equal(e.allowed, true);
            assert.equal(e.refundPaise, 32580);
            assert.equal(sum(e), 32580);
            assert.equal(e.feePaise + e.restaurantCompensationPaise + e.deliveryRetainedPaise, 0);
        }
    });

    test('free window boundary: the very last instant is free, one millisecond later is not', () => {
        const p = { freeWindowMinutes: 5, feeFlat: 10, restaurantCompensationPercent: 100 };
        const o = order({ orderStatus: 'preparing' });
        assert.equal(ev(o, p, at(5)).refundPaise, 32580, 'exactly 5:00 is still free, even while cooking');
        assert.equal(ev(o, p, at(5)).free, true);
        const late = ev(o, p, new Date(at(5).getTime() + 1));
        assert.equal(late.free, false);
        assert.equal(late.restaurantCompensationPaise, 29400);
        assert.equal(ev(order(), p, at(1)).freeUntil.getTime(), at(5).getTime());
    });

    test('the free window does not reopen a status the customer may not cancel from', () => {
        const e = ev(order({ orderStatus: 'ready_for_pickup' }), { freeWindowMinutes: 30 }, at(1));
        assert.equal(e.allowed, false);
    });

    test('fee = flat + percent of the total, capped; only in the statuses that charge it', () => {
        const p = { feeFlat: 10, feePercent: 10, feeCap: 35 };
        assert.equal(ev(order(), p).feePaise, 0, 'not charged before the restaurant accepts (created)');
        const c = ev(order({ orderStatus: 'confirmed' }), p);
        assert.equal(c.feePaise, 3500, '10 + 32.58 = 42.58, capped at 35');
        assert.equal(c.refundPaise, 32580 - 3500);
        const uncapped = ev(order({ orderStatus: 'confirmed' }), { feeFlat: 10, feePercent: 10 });
        assert.equal(uncapped.feePaise, 1000 + 3258);
        const only = ev(order({ orderStatus: 'created' }), { feePercent: 10, feeStates: ['created', 'confirmed'] });
        assert.equal(only.feePaise, 3258, 'feeStates can charge from created');
    });

    test('rounding: percentages are rounded to the paisa from rupees, never fractional paise', () => {
        const o = order({ orderStatus: 'confirmed', pricing: { total: 333.33, subtotal: 300, tax: 15, deliveryFee: 18.33 } });
        const e = ev(o, { feePercent: 7.5 });
        assert.equal(e.feePaise, 2500, '333.33 x 7.5% = 24.99975 -> 25.00');
        for (const k of ['feePaise', 'refundPaise', 'restaurantCompensationPaise', 'paidPaise']) assert.ok(Number.isSafeInteger(e[k]), k);
        const odd = ev(order({ orderStatus: 'preparing', pricing: { total: 100.01, subtotal: 33.33, tax: 1.67, deliveryFee: 10 } }), { restaurantCompensationPercent: 33.33 });
        assert.equal(odd.restaurantCompensationPaise, 1167, '35.00 x 33.33% = 11.6655 -> 11.67');
        assert.equal(sum(odd), 10001);
    });

    test('a deduction is never more than was paid, and the parts always add up to what was paid', () => {
        const tiny = order({ orderStatus: 'preparing', pricing: { total: 20, subtotal: 280, tax: 14, deliveryFee: 20 } });
        const e = ev(tiny, { feeFlat: 50, riderAssignedDeliveryFee: 'retain' });
        assert.equal(e.refundPaise, 0);
        assert.equal(sum(e), 2000);
        assert.ok(e.refundPaise >= 0 && e.feePaise >= 0);
        assert.ok(e.uncollectedPaise > 0, 'what could not be taken is reported');
    });

    test('compensation: percent of the food value, only once cooking began, and who bears it', () => {
        const half = { restaurantCompensationPercent: 50 };
        assert.equal(ev(order({ orderStatus: 'confirmed' }), half).restaurantCompensationPaise, 0, 'accepted is not cooking');
        const cust = ev(order({ orderStatus: 'preparing' }), half);
        assert.equal(cust.restaurantCompensationPaise, 14700);
        assert.equal(cust.refundPaise, 32580 - 14700);
        const plat = ev(order({ orderStatus: 'preparing' }), { ...half, compensationBornBy: 'platform' });
        assert.equal(plat.refundPaise, 32580, 'the customer keeps the money');
        assert.equal(plat.restaurantCompensationPaise, 0);
        assert.equal(plat.platformCompensationPaise, 14700, 'the platform pays the restaurant');
        const incl = ev(order({ orderStatus: 'preparing', pricing: { total: 300, subtotal: 280, tax: 14, deliveryFee: 0, pricesIncludeGst: true } }), { restaurantCompensationPercent: 100 });
        assert.equal(incl.restaurantCompensationPaise, 28000, 'GST already inside the price is not counted twice');
        assert.equal(ev(order({ orderStatus: 'preparing' }), { restaurantCompensationPercent: 0 }).refundPaise, 32580);
    });

    test('delivery fee once a rider is assigned: refund (default) or retain', () => {
        const withRider = order({ orderStatus: 'confirmed', dispatch: { status: 'accepted', deliveryPartnerId: 'rider1' } });
        assert.equal(ev(withRider, { riderAssignedDeliveryFee: 'refund' }).deliveryRetainedPaise, 0);
        const kept = ev(withRider, { riderAssignedDeliveryFee: 'retain' });
        assert.equal(kept.deliveryRetainedPaise, 2000);
        assert.equal(kept.refundPaise, 30580);
        assert.equal(ev(order({ orderStatus: 'confirmed' }), { riderAssignedDeliveryFee: 'retain' }).deliveryRetainedPaise, 0, 'no rider yet');
        const offered = order({ orderStatus: 'confirmed', dispatch: { status: 'assigned', deliveryPartnerId: 'rider1' } });
        assert.equal(ev(offered, { riderAssignedDeliveryFee: 'retain' }).deliveryRetainedPaise, 0, 'an offer that was not accepted is not an assignment');
    });

    test('which statuses and how long after acceptance', () => {
        const accepted = (min) => order({ orderStatus: 'confirmed', statusHistory: [{ to: 'confirmed', at: at(min) }] });
        const w = { afterAcceptWindowMinutes: 5 };
        assert.equal(ev(accepted(0), w, at(5)).allowed, true, 'exactly 5:00 after acceptance is inside');
        const closed = ev(accepted(0), w, new Date(at(5).getTime() + 1));
        assert.equal(closed.allowed, false);
        assert.equal(closed.code, 'CANCEL_WINDOW_CLOSED');
        assert.equal(ev(accepted(0), w, at(2)).until.getTime(), at(5).getTime());
        assert.equal(ev(order(), w, at(500)).allowed, true, 'before acceptance the window does not apply');
        assert.equal(ev(order({ orderStatus: 'confirmed' }), { allowAfterAccept: false }).allowed, false);
        assert.equal(ev(order({ orderStatus: 'created' }), { allowAfterAccept: false }).allowed, true);
        assert.equal(ev(order({ orderStatus: 'preparing' }), { stopWhenPreparing: true }).allowed, false);
        assert.equal(ev(order({ orderStatus: 'confirmed' }), { stopWhenPreparing: true }).allowed, true);
        assert.equal(ev(order({ orderStatus: 'preparing' }), { customerCancelStates: ['confirmed'] }).allowed, false, 'preparing left out of the list');
        assert.throws(() => normalizePolicy({ customerCancelStates: ['ready_for_pickup'] }), 'a packed order can never be made cancellable by a setting');
    });

    test('payment methods: cash and unpaid online have nothing to take; the shortfall is reported, not invented', () => {
        const cod = order({ orderStatus: 'preparing', payment: { method: 'cash', status: 'cod_pending' } });
        const e = ev(cod, { feeFlat: 10, restaurantCompensationPercent: 100 });
        assert.equal(e.paidPaise, 0);
        assert.equal(e.refundPaise, 0);
        assert.equal(e.restaurantCompensationPaise, 0);
        assert.equal(e.feePaise, 0);
        assert.equal(e.uncollectedPaise, 29400 + 1000);
        const platformPays = ev(cod, { compensationBornBy: 'platform' });
        assert.equal(platformPays.platformCompensationPaise, 29400, 'the platform can still pay the restaurant on a cash order');
        assert.equal(ev(order({ payment: { method: 'razorpay', status: 'created' }, orderStatus: 'pending_payment' })).paidPaise, 0);
    });

    test('refund destination comes from the policy for customer cancels', () => {
        assert.equal(ev(order(), { refundDestination: 'wallet' }).destination, 'wallet');
        assert.equal(ev(order()).destination, 'original');
    });

    test('the quote is in rupees and says why a cancel is refused', () => {
        const q = toCancelQuote(ev(order({ orderStatus: 'preparing' }), { feeFlat: 5 }), { policyVersion: 3 });
        assert.equal(q.allowed, true);
        assert.equal(q.restaurantCompensation, 294);
        assert.equal(q.fee, 5);
        assert.equal(q.refundAmount, 26.8);
        assert.equal(q.policyVersion, 3);
        const no = toCancelQuote(ev(order({ orderStatus: 'ready_for_pickup' })));
        assert.deepEqual([no.allowed, no.refundAmount, no.free], [false, 0, false]);
        assert.match(no.message, /packed/);
    });

    test('cancellationRefund (kept for old callers) still answers in rupees under the default policy', () => {
        assert.equal(cancellationRefund(order({ orderStatus: 'preparing' }), 'USER'), 31.8);
        assert.equal(cancellationRefund(order({ orderStatus: 'preparing' }), 'ADMIN'), 325.8);
    });
});
