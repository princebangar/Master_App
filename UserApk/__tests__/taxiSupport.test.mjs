import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { statusOf, canReply, ticketProblem, replyProblem, quoteLine, quoteProblem } from '../src/utils/taxiSupport.js';

describe('user app rides support', () => {
    test('what a ticket says about itself', () => {
        assert.equal(statusOf('pending').label, 'Waiting for us');
        assert.equal(statusOf('assigned').label, 'We are on it');
        assert.equal(statusOf('weird').label, 'weird');
        assert.deepEqual(['pending', 'assigned', 'closed'].map((s) => canReply({ status: s })), [true, true, false]);
        assert.equal(canReply(null), false);
    });
    test('a new ticket needs a topic or a title, and what happened', () => {
        assert.match(ticketProblem({ description: 'The driver was rude to me' }), /topic or write a short title/);
        assert.match(ticketProblem({ topicId: 't1', description: 'rude' }), /at least 10/);
        assert.equal(ticketProblem({ topicId: 't1', description: 'The driver was rude to me' }), '');
        assert.equal(ticketProblem({ title: 'Fare', description: 'I was charged twice today' }), '');
        assert.match(replyProblem('   '), /Write your reply/);
        assert.equal(replyProblem('ok'), '');
    });
    test('a quote request: hours, times, phone', () => {
        const now = Date.UTC(2026, 0, 5, 10);
        const good = { hours: 72, phone: '9000000001', pickupMs: now + 3600e3, returnMs: now + 5 * 3600e3, now };
        assert.equal(quoteProblem(good), '');
        assert.match(quoteProblem({ ...good, hours: '' }), /how many hours/);
        assert.match(quoteProblem({ ...good, hours: 24 * 31 }), /30 days/);
        assert.match(quoteProblem({ ...good, pickupMs: now - 1 }), /past/);
        assert.match(quoteProblem({ ...good, returnMs: good.pickupMs }), /after the pickup/);
        assert.match(quoteProblem({ ...good, phone: '123' }), /10-digit/);
        assert.equal(quoteProblem({ hours: 5, phone: '9000000001', now }), '', 'the times are optional');
    });
    test('the quote line follows the admin answer', () => {
        assert.equal(quoteLine({ status: 'pending' }), 'Waiting for our quote');
        assert.equal(quoteLine({ status: 'reviewing' }), 'We are looking at it');
        assert.equal(quoteLine({ status: 'quoted', adminQuotedAmount: 4200 }), 'Our quote: ₹4200');
        assert.equal(quoteLine({ status: 'quoted', adminQuotedAmount: 0 }), 'Waiting for our quote', 'quoted but no amount yet');
        assert.equal(quoteLine({ status: 'rejected' }), 'We could not quote this one');
    });
});
