import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { TOPICS, topicLabel, statusOf, canReply, hasNewReply, ticketProblem, replyProblem, suggestSubject, applyLive } from '../src/utils/serviceSupport.js';

describe('user app home-services support', () => {
    test('what a ticket says about itself', () => {
        assert.equal(statusOf('open').label, 'Waiting for us');
        assert.equal(statusOf('in_progress').label, 'We are on it');
        assert.equal(statusOf('weird').label, 'weird');
        assert.deepEqual(['open', 'in_progress', 'closed'].map((s) => canReply({ status: s })), [true, true, false]);
        assert.equal(canReply(null), false);
        assert.equal(hasNewReply({ status: 'in_progress', lastBy: 'admin' }), true);
        assert.equal(hasNewReply({ status: 'in_progress', lastBy: 'customer' }), false);
        assert.equal(hasNewReply({ status: 'closed', lastBy: 'admin' }), false, 'a closed ticket is not "new"');
    });
    test('topics are the server categories a customer may use', () => {
        const server = ['booking', 'payment', 'refund', 'worker', 'customer', 'app', 'other'];
        assert.ok(TOPICS.every((t) => server.includes(t.id)));
        assert.equal(TOPICS.some((t) => t.id === 'customer'), false, '"customer" is for workers complaining about a customer');
        assert.equal(topicLabel('refund'), 'Refund'); assert.equal(topicLabel('nope'), 'Something else');
    });
    test('a new ticket needs a topic, a subject and what happened (server limits)', () => {
        const ok = { topic: 'refund', subject: 'Refund', message: 'I was charged twice today' };
        assert.equal(ticketProblem(ok), '');
        assert.match(ticketProblem({ ...ok, topic: '' }), /what it is about/);
        assert.match(ticketProblem({ ...ok, subject: ' ab ' }), /short subject/);
        assert.match(ticketProblem({ ...ok, message: 'too short' }), /at least 10/);
        assert.match(replyProblem('   '), /Write your reply/);
        assert.equal(replyProblem('ok'), '');
        assert.equal(replyProblem('', 1), '', 'a photo alone is a reply');
    });
    test('a suggested subject from a booking', () => {
        assert.equal(suggestSubject('refund', 'AC Repair'), 'Refund for AC Repair');
        assert.equal(suggestSubject('booking'), 'Problem with my booking');
        assert.equal(suggestSubject('other', 'AC Repair'), '');
    });

    test('a live ticket event: the new message is added once, the status follows, another ticket is ignored', () => {
        const cur = { id: 't1', status: 'open', messages: [{ id: 'm1', by: 'customer', text: 'hi' }] };
        const msg = { id: 'm2', by: 'admin', text: 'hello', attachments: ['https://x/a.webp'] };
        const ev = { kind: 'message', ticket: { id: 't1', status: 'in_progress', preview: 'hello', messageCount: 2 }, message: msg };
        const next = applyLive(cur, ev);
        assert.equal(next.messages.length, 2); assert.equal(next.status, 'in_progress'); assert.equal(next.preview, undefined);
        assert.equal(applyLive(next, ev).messages.length, 2, 'the same message twice is one');
        assert.equal(applyLive(cur, { ticket: { id: 'other' }, message: msg }), cur);
        assert.equal(applyLive(null, ev), null);
    });
});
