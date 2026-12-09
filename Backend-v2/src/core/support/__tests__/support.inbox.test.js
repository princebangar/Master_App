import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startTestDb } from '../../../../tests/helpers/testDb.js';
import { createSupportService, SupportTicket } from '../tickets.js';
import { createInboxService, notify, Notification } from '../../notifications/inbox.js';
import { Counter } from '../../counters/counter.js';

let db;
const id = () => String(new mongoose.Types.ObjectId());
const R = (userId) => ({ role: 'RESTAURANT', userId });
const D = (userId) => ({ role: 'DELIVERY_PARTNER', userId });

before(async () => { db = await startTestDb(); await Promise.all([SupportTicket.init(), Notification.init(), Counter.init()]); });
after(() => db.stop());
beforeEach(() => db.clear());

describe('support tickets', () => {
    const svc = createSupportService();
    const good = { subject: 'Payout missing', description: 'My payout of last week has not arrived yet.' };

    test('creates a numbered ticket in the shape the apps read', async () => {
        const { ticket } = await svc.create(R(id()), { ...good, category: 'payments', priority: 'high', orderRef: 'FOD-1', issueType: 'Payout' });
        assert.match(ticket.ticketId, /^TKT-\d{6}$/);
        assert.deepEqual([ticket.status, ticket.priority, ticket.category], ['open', 'high', 'payments']);
    });

    test('short subject/description and unknown priority are handled', async () => {
        await assert.rejects(svc.create(R(id()), { subject: 'x', description: 'long enough description' }), (e) => e.statusCode === 400);
        await assert.rejects(svc.create(R(id()), { subject: 'okay subject', description: 'short' }), (e) => e.statusCode === 400);
        const { ticket } = await svc.create(R(id()), { ...good, priority: 'DROP TABLE' });
        assert.equal(ticket.priority, 'medium');
    });

    test('hostile input: objects instead of strings, huge text, operators', async () => {
        await assert.rejects(svc.create(R(id()), { subject: { $ne: 1 }, description: { $gt: '' } }), (e) => e.statusCode === 400);
        const { ticket } = await svc.create(R(id()), { subject: 's'.repeat(5000), description: 'd'.repeat(50_000), category: 'c'.repeat(500) });
        assert.equal(ticket.subject.length, 200);
        assert.equal(ticket.description.length, 4000);
        assert.equal(ticket.category.length, 40);
    });

    test('a double tap makes one ticket; the same text later is a new one', async () => {
        const who = R(id());
        const results = await Promise.all([svc.create(who, good), svc.create(who, good)]);
        const again = await svc.create(who, good);
        assert.equal(again.duplicate, true);
        assert.equal(results.filter((r) => !r.duplicate).length, 1);
        assert.equal(await SupportTicket.countDocuments(), 1);
    });

    test('a person cannot hold more than 20 open tickets', async () => {
        const who = D(id());
        for (let i = 0; i < 20; i += 1) await svc.create(who, { subject: `Problem ${i}`, description: `Details number ${i} of the problem` });
        await assert.rejects(svc.create(who, { subject: 'One more', description: 'Another one please look' }), (e) => e.statusCode === 429);
    });

    test('tickets are private to their owner and role', async () => {
        const a = R(id()); const b = R(id());
        const { ticket } = await svc.create(a, good);
        assert.equal((await svc.list(a)).tickets.length, 1);
        assert.equal((await svc.list(b)).tickets.length, 0);
        assert.equal((await svc.list({ role: 'DELIVERY_PARTNER', userId: a.userId })).tickets.length, 0);
        await assert.rejects(svc.get(b, ticket._id), (e) => e.statusCode === 404);
        await assert.rejects(svc.get({ role: 'DELIVERY_PARTNER', userId: a.userId }, ticket._id), (e) => e.statusCode === 404);
        assert.equal((await svc.get(a, ticket._id)).ticket.subject, good.subject);
        await assert.rejects(svc.get(a, 'zzz'), (e) => e.statusCode === 404);
        await assert.rejects(svc.get(a, { $ne: null }), (e) => e.statusCode === 404);
    });

    test('status filter only accepts known statuses', async () => {
        const who = R(id());
        await svc.create(who, good);
        assert.equal((await svc.list(who, { status: 'open' })).tickets.length, 1);
        assert.equal((await svc.list(who, { status: 'resolved' })).tickets.length, 0);
        assert.equal((await svc.list(who, { status: { $ne: 'x' } })).tickets.length, 1);
    });
});

describe('notification inbox', () => {
    const svc = createInboxService();

    test('lists newest first with the unread count; paging is clamped', async () => {
        const u = id();
        await notify('RESTAURANT', u, { title: 'First' });
        await notify('RESTAURANT', u, { title: 'Second', message: 'hello', link: '/x' });
        const r = await svc.list(R(u), { limit: 99999, page: -3 });
        assert.deepEqual(r.items.map((i) => i.title), ['Second', 'First']);
        assert.equal(r.unreadCount, 2);
        assert.equal(r.meta.limit, 100);
    });

    test('mark read, dismiss and dismiss-all only touch the caller\'s own rows', async () => {
        const a = id(); const b = id();
        const { id: n1 } = await notify('RESTAURANT', a, { title: 'A1' });
        await notify('RESTAURANT', b, { title: 'B1' });
        await assert.rejects(svc.markRead(R(b), n1), (e) => e.statusCode === 404);
        await assert.rejects(svc.dismiss(D(a), n1), (e) => e.statusCode === 404); // same id, other role
        await svc.markRead(R(a), n1);
        assert.equal((await svc.list(R(a))).unreadCount, 0);
        await svc.dismiss(R(a), n1);
        assert.equal((await svc.list(R(a))).items.length, 0);
        assert.equal((await svc.list(R(b))).items.length, 1);
        assert.equal(await svc.dismissAll(R(b)), 1);
        assert.equal((await svc.list(R(b))).items.length, 0);
    });

    test('the same event twice is one notification', async () => {
        const u = id();
        assert.equal((await notify('RESTAURANT', u, { title: 'Paid', dedupeKey: 'order:1' })).created, true);
        assert.equal((await notify('RESTAURANT', u, { title: 'Paid', dedupeKey: 'order:1' })).created, false);
        assert.equal((await svc.list(R(u))).items.length, 1);
    });
});
