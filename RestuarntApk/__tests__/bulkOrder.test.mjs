import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mapBulk, waitingForApproval, msLeft, clock, approvalNote, outcomeLine, reasonLine } from '../src/utils/bulkOrder.js';

const NOW = Date.parse('2026-11-23T10:00:00Z');
const at = (sec) => new Date(NOW + sec * 1000).toISOString();
const bulkOrder = (over = {}, status = 'created') => ({
    backendStatus: status,
    bulk: { approvalStatus: 'pending', requiresApproval: true, deadlineIso: at(600), reason: 'amount', savings: 280, ...over },
});

describe('partner app: a bulk order', () => {
    test('mapBulk: an ordinary order has none; a bulk one carries its approval state', () => {
        assert.equal(mapBulk({ orderType: 'normal' }), null);
        assert.equal(mapBulk({}), null);
        assert.equal(mapBulk(null), null);
        assert.deepEqual(
            mapBulk({ orderType: 'bulk', bulk: { approvalStatus: 'pending', approvalRequired: true, approvalDeadline: '2026-11-23T10:10:00.000Z', reason: 'quantity', savings: 280 } }),
            { approvalStatus: 'pending', requiresApproval: true, deadlineIso: '2026-11-23T10:10:00.000Z', reason: 'quantity', savings: 280 },
        );
        assert.deepEqual(mapBulk({ orderType: 'bulk' }), { approvalStatus: 'none', requiresApproval: false, deadlineIso: null, reason: '', savings: 0 });
    });

    test('only an order still waiting in `created` is waiting for approval', () => {
        assert.equal(waitingForApproval(bulkOrder()), true);
        assert.equal(waitingForApproval(bulkOrder({ approvalStatus: 'accepted' })), false);
        assert.equal(waitingForApproval(bulkOrder({ requiresApproval: false, approvalStatus: 'none' })), false);
        assert.equal(waitingForApproval(bulkOrder({}, 'preparing')), false);
        assert.equal(waitingForApproval({ backendStatus: 'created', bulk: null }), false);
        assert.equal(waitingForApproval({ backendStatus: 'created' }), false);
    });

    test('the clock: minutes and seconds, never negative', () => {
        assert.equal(clock(600_000), '10:00');
        assert.equal(clock(522_000), '8:42');
        assert.equal(clock(61_000), '1:01');
        assert.equal(clock(9_000), '0:09');
        assert.equal(clock(500), '0:01', 'part of a second still counts');
        assert.equal(clock(0), '0:00');
        assert.equal(clock(-5000), '0:00');
        assert.equal(clock(undefined), '0:00');
    });

    test('time left: none without a deadline, a number with one', () => {
        assert.equal(msLeft(null, NOW), null);
        assert.equal(msLeft('not a date', NOW), null);
        assert.equal(msLeft(at(90), NOW), 90_000);
        assert.equal(msLeft(at(-5), NOW), -5000);
    });

    test('the note: normal with time left, urgent in the last two minutes, late after, nothing when not waiting', () => {
        assert.deepEqual(approvalNote(bulkOrder(), NOW), { tone: 'normal', text: 'Bulk order: approve within 10:00, or it is cancelled and the customer is refunded.' });
        assert.equal(approvalNote(bulkOrder({ deadlineIso: at(120) }), NOW).tone, 'urgent');
        assert.equal(approvalNote(bulkOrder({ deadlineIso: at(121) }), NOW).tone, 'normal');
        assert.deepEqual(approvalNote(bulkOrder({ deadlineIso: at(-1) }), NOW), { tone: 'late', text: 'Time is up. This order may be cancelled at any moment.' });
        assert.equal(approvalNote(bulkOrder({ deadlineIso: null }), NOW).tone, 'normal', 'no deadline yet: no countdown, still asks for approval');
        assert.equal(approvalNote(bulkOrder({ approvalStatus: 'accepted' }), NOW), null);
        assert.equal(approvalNote({ backendStatus: 'created' }, NOW), null);
    });

    test('the clock moves with time: the same order a minute later has a minute less', () => {
        const o = bulkOrder();
        assert.match(approvalNote(o, NOW).text, /within 10:00/);
        assert.match(approvalNote(o, NOW + 60_000).text, /within 9:00/);
    });

    test('how it ended, and why it counted as bulk', () => {
        assert.match(outcomeLine({ approvalStatus: 'accepted' }), /You approved/);
        assert.match(outcomeLine({ approvalStatus: 'rejected' }), /declined/);
        assert.match(outcomeLine({ approvalStatus: 'timeout' }), /Not approved in time/);
        assert.match(outcomeLine({ approvalStatus: 'cancelled' }), /customer cancelled/);
        assert.equal(outcomeLine({ approvalStatus: 'pending' }), '');
        assert.equal(outcomeLine(null), '');
        assert.match(reasonLine({ reason: 'quantity' }), /quantity/);
        assert.match(reasonLine({ reason: 'amount' }), /amount/);
        assert.equal(reasonLine({ reason: '' }), '');
    });
});
