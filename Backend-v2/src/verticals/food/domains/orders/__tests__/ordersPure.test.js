import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { cancellationRefund, paidAmount } from '../refundPolicy.js';
import { computeSplit } from '../settlement.service.js';
import { validatePlaceOrderDto, validateVerifyPaymentDto } from '../orders.validators.js';
import { toCustomerOrder } from '../customerOrders.service.js';

const paid = (over = {}) => ({
    orderStatus: 'confirmed',
    payment: { method: 'razorpay', status: 'paid' },
    pricing: { total: 325.8, subtotal: 280, tax: 14, pricesIncludeGst: false, ...over.pricing },
    ...over.top,
});

describe('cancellation refund policy', () => {
    test('nothing paid, nothing refunded (cash, or online never captured)', () => {
        assert.equal(cancellationRefund({ orderStatus: 'created', payment: { status: 'cod_pending' }, pricing: { total: 300 } }, 'USER'), 0);
        assert.equal(cancellationRefund({ orderStatus: 'pending_payment', payment: { status: 'created' }, pricing: { total: 300 } }, 'USER'), 0);
        assert.equal(paidAmount({}), 0);
    });
    test('customer cancelling before cooking gets everything back', () => {
        for (const s of ['created', 'confirmed']) assert.equal(cancellationRefund(paid({ top: { orderStatus: s } }), 'USER'), 325.8);
    });
    test('customer cancelling while the kitchen cooks forfeits the food (items + GST) only', () => {
        assert.equal(cancellationRefund(paid({ top: { orderStatus: 'preparing' } }), 'USER'), 31.8);
    });
    test('GST already inside the price is not counted twice', () => {
        const o = paid({ top: { orderStatus: 'preparing' }, pricing: { pricesIncludeGst: true } });
        assert.equal(cancellationRefund(o, 'USER'), 45.8);
    });
    test('restaurant, admin and system cancellations always refund in full, even while cooking', () => {
        for (const role of ['RESTAURANT', 'ADMIN', 'SYSTEM']) assert.equal(cancellationRefund(paid({ top: { orderStatus: 'preparing' } }), role), 325.8);
    });
    test('never more than paid and never negative', () => {
        const o = paid({ top: { orderStatus: 'preparing' }, pricing: { total: 100, subtotal: 280 } });
        assert.equal(cancellationRefund(o, 'USER'), 0);
    });
});

describe('settlement split', () => {
    const order = (p = {}, riderTotalPayout = 40) => ({ riderTotalPayout, pricing: { total: 400, subtotal: 300, tax: 15, packagingFee: 0, discount: 0, tip: 10, commissionableAmount: 300, ...p } });

    test('restaurant + rider + platform always add up to what the customer paid', () => {
        const s = computeSplit(order(), 10);
        assert.equal(s.commission, 30);
        assert.equal(s.restaurant, 285);
        assert.equal(s.rider, 40);
        assert.equal(Math.round((s.restaurant + s.rider + s.platform) * 100), 40000);
    });
    test('a coupon the restaurant funded comes off the restaurant; a platform-funded one does not', () => {
        assert.equal(computeSplit(order({ discount: 50, discountFundedByPlatform: false }), 0).restaurant, 265);
        assert.equal(computeSplit(order({ discount: 50, discountFundedByPlatform: true }), 0).restaurant, 315);
    });
    test('the platform share can be negative (it funded the discount) and is reported as is', () => {
        const s = computeSplit(order({ total: 350, discount: 50, discountFundedByPlatform: true }), 0);
        assert.equal(s.platform, -5);
    });
    test('restaurant-owned packaging goes to the restaurant, admin packaging does not', () => {
        assert.equal(computeSplit(order({ packagingFee: 20, packagingMode: 'RESTAURANT' }), 0).restaurant, 335);
        assert.equal(computeSplit(order({ packagingFee: 20, packagingMode: 'ADMIN' }), 0).restaurant, 315);
    });
    test('absurd commission percents are clamped, and restaurant share is never negative', () => {
        assert.equal(computeSplit(order(), 500).restaurant, 15);
        assert.equal(computeSplit(order({ commissionableAmount: 99999 }), 100).restaurant, 0);
        assert.equal(computeSplit(order(), -20).commission, 0);
    });
});

describe('place-order input', () => {
    const rid = 'a'.repeat(24);
    const base = { restaurantId: rid, items: [{ itemId: 'b'.repeat(24), quantity: 1 }], paymentMethod: 'CASH' };
    test('accepts the apps payload, lower-cases the method and ignores client-sent prices', () => {
        const dto = validatePlaceOrderDto({ ...base, pricing: { total: 100, couponCode: 'SAVE10', hacked: 1 }, restaurantName: 'x', items: [{ itemId: 'b'.repeat(24), quantity: 2, price: 1 }] });
        assert.equal(dto.paymentMethod, 'cash');
        assert.equal(dto.couponCode, 'SAVE10');
        assert.deepEqual(dto.pricing, { total: 100 });
    });
    test('rejects a non-id restaurant, no items, fractional quantity, operator objects and non-objects', () => {
        for (const bad of [
            { ...base, restaurantId: 'abc' }, { ...base, restaurantId: { $gt: '' } }, { ...base, items: [] },
            { ...base, items: [{ itemId: 'b'.repeat(24), quantity: 1.5 }] }, { ...base, items: [{ itemId: { $ne: 1 }, quantity: 1 }] },
            { ...base, paymentMethod: undefined }, { ...base, note: 'x'.repeat(501) }, 'string', null, [],
        ]) assert.throws(() => validatePlaceOrderDto(bad), (e) => e.statusCode === 400);
    });
    test('scheduling must be 10 minutes to 7 days ahead', () => {
        const at = (ms) => new Date(Date.now() + ms).toISOString();
        assert.throws(() => validatePlaceOrderDto({ ...base, scheduledAt: at(60_000) }), /10 minutes/);
        assert.throws(() => validatePlaceOrderDto({ ...base, scheduledAt: at(8 * 24 * 3600_000) }), /7 days/);
        assert.throws(() => validatePlaceOrderDto({ ...base, scheduledAt: 'tomorrow' }), (e) => e.statusCode === 400);
        assert.ok(validatePlaceOrderDto({ ...base, scheduledAt: at(3600_000) }).scheduledAt);
    });
    test('verify-payment needs all four fields and a real order id', () => {
        const ok = { orderId: rid, razorpayOrderId: 'o', razorpayPaymentId: 'p', razorpaySignature: 's' };
        assert.ok(validateVerifyPaymentDto(ok));
        for (const k of Object.keys(ok)) assert.throws(() => validateVerifyPaymentDto({ ...ok, [k]: undefined }), (e) => e.statusCode === 400);
        assert.throws(() => validateVerifyPaymentDto({ ...ok, orderId: 'nope' }), (e) => e.statusCode === 400);
    });
});

describe('customer order shape', () => {
    test('the handover code is shown only while the order is live', () => {
        const o = { _id: 'x', orderStatus: 'picked_up', deliveryOtp: '1234', deliveryAddress: { street: 's' } };
        assert.equal(toCustomerOrder(o).deliveryOtp, '1234');
        assert.equal(toCustomerOrder({ ...o, orderStatus: 'delivered' }).deliveryOtp, undefined);
    });
    test('rider details appear only once a rider has accepted', () => {
        const base = { _id: 'x', orderStatus: 'confirmed' };
        assert.equal(toCustomerOrder({ ...base, dispatch: { status: 'unassigned', deliveryPartnerId: null } }).deliveryPartnerName, undefined);
        const r = toCustomerOrder({ ...base, dispatch: { status: 'accepted', deliveryPartnerId: 'p1' } }, { rider: { name: 'Ravi', phone: '99' } });
        assert.equal(r.deliveryPartnerName, 'Ravi');
        assert.equal(r.deliveryPartnerId, 'p1');
    });
});
