import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { PAYMENT_STATUS as P, applyPaymentEvent, isKnownPaymentStatus, isSettled, checkRefund, refundKind } from '../paymentStatus.js';

const fold = (events, start = null) => events.reduce((cur, ev) => applyPaymentEvent(cur, ev).status, start);

const permutations = (arr) => (arr.length <= 1 ? [arr] : arr.flatMap((x, i) => permutations([...arr.slice(0, i), ...arr.slice(i + 1)]).map((p) => [x, ...p])));

describe('applyPaymentEvent: events arrive late, twice and out of order', () => {
    test('the first event is taken', () => {
        assert.deepEqual(applyPaymentEvent(null, P.CREATED), { status: 'created', changed: true, reason: 'first status' });
        assert.equal(applyPaymentEvent('', P.PAID).status, 'paid');
        assert.equal(applyPaymentEvent(undefined, P.PAID).changed, true);
    });

    test('a duplicate delivery of the same event does nothing', () => {
        for (const s of Object.values(P)) {
            const r = applyPaymentEvent(s, s);
            assert.equal(r.changed, false, s);
            assert.equal(r.status, s);
        }
    });

    test('a late "failed" can never overwrite a verified "paid"', () => {
        const r = applyPaymentEvent(P.PAID, P.FAILED);
        assert.equal(r.status, 'paid');
        assert.equal(r.changed, false);
    });

    test('"failed" then "paid" is a normal retry that succeeded on the same gateway order', () => {
        assert.equal(fold([P.CREATED, P.FAILED, P.PAID]), 'paid');
    });

    test('an authorisation that was never captured and then fails is a failure', () => {
        assert.equal(fold([P.CREATED, P.AUTHORIZED, P.FAILED]), 'failed');
    });

    test('paid can be refunded, and a refunded payment never goes back', () => {
        assert.equal(applyPaymentEvent(P.PAID, P.REFUNDED).changed, true);
        for (const back of [P.PAID, P.FAILED, P.CREATED, P.AUTHORIZED, P.PENDING_QR]) {
            assert.equal(applyPaymentEvent(P.REFUNDED, back).status, 'refunded', back);
        }
    });

    test('an earlier-stage event after a later one is stale', () => {
        assert.equal(applyPaymentEvent(P.PAID, P.CREATED).changed, false);
        assert.equal(applyPaymentEvent(P.PAID, P.AUTHORIZED).changed, false);
        assert.equal(applyPaymentEvent(P.AUTHORIZED, P.CREATED).changed, false);
    });

    test('a cash order has no online attempt: only collected (paid) or refunded', () => {
        for (const ev of [P.CREATED, P.AUTHORIZED, P.FAILED, P.PENDING_QR]) assert.equal(applyPaymentEvent(P.COD_PENDING, ev).changed, false, ev);
        assert.equal(applyPaymentEvent(P.COD_PENDING, P.PAID).status, 'paid');
        assert.equal(applyPaymentEvent(P.COD_PENDING, P.REFUNDED).status, 'refunded');
    });

    test('an unknown incoming status is ignored, an unknown stored one is replaced', () => {
        assert.deepEqual(applyPaymentEvent(P.PAID, 'chargeback'), { status: 'paid', changed: false, reason: 'unknown status' });
        assert.equal(applyPaymentEvent(P.PAID, undefined).changed, false);
        assert.equal(applyPaymentEvent('legacy-weird', P.PAID).status, 'paid');
    });

    test('ORDER OF DELIVERY DOES NOT MATTER: every permutation of the same events ends in the same place', () => {
        for (const events of [
            [P.CREATED, P.AUTHORIZED, P.PAID],
            [P.CREATED, P.FAILED, P.PAID],
            [P.CREATED, P.AUTHORIZED, P.FAILED, P.PAID],
            [P.CREATED, P.PAID, P.REFUNDED],
            [P.CREATED, P.FAILED, P.PAID, P.REFUNDED],
            [P.CREATED, P.AUTHORIZED, P.FAILED],
        ]) {
            const expected = fold([...events].sort((a, b) => ['created', 'authorized', 'failed', 'paid', 'refunded'].indexOf(a) - ['created', 'authorized', 'failed', 'paid', 'refunded'].indexOf(b)));
            for (const perm of permutations(events)) {
                assert.equal(fold(perm), expected, `${perm.join(' > ')} should end ${expected}`);
            }
        }
    });

    test('the same event stream delivered twice ends where delivering it once does', () => {
        const events = [P.CREATED, P.AUTHORIZED, P.PAID, P.REFUNDED];
        assert.equal(fold([...events, ...events]), fold(events));
    });
});

describe('statuses', () => {
    test('the known set is exactly the stored values', () => {
        assert.deepEqual(Object.values(P).sort(), ['authorized', 'cod_pending', 'created', 'failed', 'paid', 'pending_qr', 'refunded']);
        assert.ok(isKnownPaymentStatus('paid'));
        for (const bad of ['PAID', 'success', '', null, 'toString', '__proto__']) assert.equal(isKnownPaymentStatus(bad), false, String(bad));
    });
    test('only "paid" is settled: authorised money is not yours yet', () => {
        assert.ok(isSettled('paid'));
        for (const s of Object.values(P).filter((x) => x !== 'paid')) assert.equal(isSettled(s), false, s);
    });
});

describe('checkRefund: the total refunded can never exceed what was captured', () => {
    test('a refund that fits', () => {
        assert.deepEqual(checkRefund(470, 0, 100), { ok: true, reason: '', remaining: 370, isFull: false });
        assert.equal(checkRefund(470, 0, 470).isFull, true);
        assert.equal(checkRefund(470, 0, 470).remaining, 0);
    });
    test('two partial refunds then a full-amount request: only the remainder is allowed', () => {
        assert.equal(checkRefund(470, 100 + 150, 470).ok, false);
        assert.match(checkRefund(470, 250, 470).reason, /Only ₹220 can still be refunded/);
        assert.equal(checkRefund(470, 250, 220).ok, true);
    });
    test('a refund already pending counts as spoken for (a second click cannot double it)', () => {
        const first = checkRefund(500, 0, 500);
        assert.equal(first.ok, true);
        const second = checkRefund(500, 500, 500); // the first, still pending, is passed as alreadyRefunded
        assert.equal(second.ok, false);
        assert.match(second.reason, /already been fully refunded/);
    });
    test('nothing captured, or a bad amount, is refused with a reason', () => {
        assert.match(checkRefund(0, 0, 10).reason, /Nothing was captured/);
        assert.match(checkRefund(470, 0, 0).reason, /more than zero/);
        for (const bad of [-5, NaN, undefined, null, 'abc']) assert.equal(checkRefund(470, 0, bad).ok, false, String(bad));
    });
    test('pennies add up: 0.1 + 0.2 style float error does not block the last paise or allow an extra one', () => {
        const alreadyRefunded = 0.1 + 0.2 - 0.1; // 0.20000000000000004 in floating point
        assert.equal(checkRefund(0.3, alreadyRefunded, 0.1).ok, true, 'the last paise is still refundable');
        assert.equal(checkRefund(0.3, alreadyRefunded, 0.11).ok, false, 'one paisa too many is not');
        assert.equal(checkRefund(0.3, 0.1, 0.2).ok, true);
        assert.equal(checkRefund(0.3, 0.1, 0.21).ok, false);
        assert.equal(checkRefund(100.1, 50.05, 50.05).ok, true);
    });
    test('a negative "already refunded" cannot be used to widen the limit', () => {
        assert.equal(checkRefund(100, -50, 100).ok, true, 'remaining is capped at the captured amount');
        assert.equal(checkRefund(100, -50, 150).ok, false);
    });
});

describe('refundKind', () => {
    test('none, partial, full', () => {
        assert.equal(refundKind(470, 0), 'NONE');
        assert.equal(refundKind(470, 100), 'PARTIAL');
        assert.equal(refundKind(470, 470), 'FULL');
        assert.equal(refundKind(470, 470.004), 'FULL');
        assert.equal(refundKind(470, undefined), 'NONE');
    });
});
