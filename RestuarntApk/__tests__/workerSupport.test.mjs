import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { TOPICS, topicLabel, statusOf, canReply, hasNewReply, ticketProblem, replyProblem, suggestSubject, applyLive } from '../src/utils/workerSupport.js';

describe('partner app: home-services worker support', () => {
    test('topics are server categories a worker may use (no refund)', () => {
        const server = ['booking', 'payment', 'refund', 'worker', 'customer', 'app', 'other'];
        assert.ok(TOPICS.every((t) => server.includes(t.id)));
        assert.equal(TOPICS.some((t) => t.id === 'refund' || t.id === 'worker'), false);
        assert.equal(topicLabel('customer'), 'The customer'); assert.equal(topicLabel('x'), 'Something else');
    });
    test('status words and reply rules', () => {
        assert.equal(statusOf('open').label, 'Waiting for support');
        assert.equal(statusOf('closed').tone, 'muted');
        assert.deepEqual(['open', 'in_progress', 'closed'].map((s) => canReply({ status: s })), [true, true, false]);
        assert.equal(hasNewReply({ status: 'open', lastBy: 'admin' }), true);
        assert.equal(hasNewReply({ status: 'closed', lastBy: 'admin' }), false);
    });
    test('a new ticket: topic, subject, message (server limits)', () => {
        const ok = { topic: 'payment', subject: 'Payout', message: 'My withdrawal is pending for a week' };
        assert.equal(ticketProblem(ok), '');
        assert.match(ticketProblem({ ...ok, topic: 'refund' }), /what it is about/);
        assert.match(ticketProblem({ ...ok, subject: 'ab' }), /short subject/);
        assert.match(ticketProblem({ ...ok, message: 'short' }), /at least 10/);
        assert.match(replyProblem(' '), /Write your reply/);
    });
    test('suggested subject from a job', () => {
        assert.equal(suggestSubject('customer', 'AC Repair', 'SV1'), 'About the customer (AC Repair SV1)');
        assert.equal(suggestSubject('booking'), 'Problem with a job');
        assert.equal(suggestSubject('app', 'AC Repair'), '');
    });

    test('a live ticket event: the new message is added once, the status follows, another ticket is ignored', () => {
        const cur = { id: 't1', status: 'open', messages: [{ id: 'm1', by: 'worker', text: 'hi' }] };
        const msg = { id: 'm2', by: 'admin', text: 'hello', attachments: [] };
        const ev = { kind: 'message', ticket: { id: 't1', status: 'in_progress', preview: 'hello', messageCount: 2 }, message: msg };
        const next = applyLive(cur, ev);
        assert.equal(next.messages.length, 2); assert.equal(next.status, 'in_progress'); assert.equal(next.preview, undefined);
        assert.equal(applyLive(next, ev).messages.length, 2, 'the same message twice is one');
        assert.equal(applyLive(cur, { ticket: { id: 'other' }, message: msg }), cur);
        assert.equal(applyLive(null, ev), null);
    });
});
