import http from 'node:http';
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from './helpers/testDb.js';
import { createApp } from '../apps/api/app.js';
import { modules } from '../src/registry.js';
import { createServiceProviderModule } from '../src/verticals/serviceProvider/serviceProvider.module.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { AdminAccount, tokenRoleOf } from '../src/core/identity/admin.model.js';
import { hashPassword } from '../src/core/identity/password.js';
import { sessions, AuthSession } from '../src/core/auth/sessions.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { SVWorker } from '../src/verticals/serviceProvider/domains/worker/worker.model.js';
import { SVCategory, SVService, SVZone } from '../src/verticals/serviceProvider/domains/catalog/catalog.models.js';
import { SVSettings } from '../src/verticals/serviceProvider/domains/settings/settings.model.js';
import { SVBooking, SVBookingRequest } from '../src/verticals/serviceProvider/domains/booking/booking.model.js';
import { events, EVENTS } from '../src/core/realtime/events.js';
import { SVTicket } from '../src/verticals/serviceProvider/domains/support/ticket.model.js';
import { SVCustomerBlock } from '../src/verticals/serviceProvider/domains/customers/customerBlock.model.js';
import { rangeOf } from '../src/verticals/serviceProvider/domains/admin/reports.admin.routes.js';

const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const HOME = { text: '12 MG Road, Indore', lat: 22.72, lng: 75.86 };

describe('services admin: customers (block), support tickets, reports (real app, real replica set, fake clock)', () => {
    let db; let server; let root; let clock; let sa; let seq = 0;
    let gas; let cust; let custTok; let cust2; let cust2Tok; let worker; let workerTok;
    const now = () => new Date(clock);

    before(async () => {
        db = await startTestDb();
        await Promise.all([SVWorker.init(), SVCategory.init(), SVService.init(), SVZone.init(), SVSettings.init(), SVBooking.init(), SVBookingRequest.init(), SVTicket.init(), SVCustomerBlock.init(), AuthSession.init(), AdminAccount.init(), Customer.init()]);
        const push = () => ({ deliver: async () => ({ inbox: true }) });
        const mod = createServiceProviderModule({ now, push });
        const mods = modules.map((m) => (m.name === 'services' ? mod : m));
        server = http.createServer(createApp({ modules: mods, healthCheck: async () => ({ status: 'UP' }), rateLimit: false }));
        await new Promise((r) => server.listen(0, r));
        root = `http://127.0.0.1:${server.address().port}/api/v1`;
    }, { timeout: 180000 });
    after(async () => { await new Promise((r) => server?.close(r)); await db?.stop(); });

    const call = async (method, path, { body, auth } = {}) => {
        const h = {};
        if (auth) h.authorization = `Bearer ${auth}`;
        if (body !== undefined) h['content-type'] = 'application/json';
        const res = await fetch(`${root}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
        const json = await res.json().catch(() => null);
        return { status: res.status, body: json, code: json?.code ?? json?.error?.code };
    };
    const adminTok = async (over = {}) => {
        const a = await AdminAccount.create({ name: 'Asha Admin', email: `a${Math.random().toString(16).slice(2)}@example.com`, adminLevel: 'platform_superadmin', role: 'Superadmin', permissions: [], passwordHash: await hashPassword('Passw0rd!x'), ...over });
        return (await sessions.issue({ userId: String(a._id), role: tokenRoleOf(a) })).accessToken;
    };
    const A = (method, path, body, t = sa) => call(method, `/services/admin${path}`, { auth: t, body });
    const C = (method, path, body, t = custTok) => call(method, `/services/support${path}`, { auth: t, body });
    const book = (t = custTok) => call('POST', '/services/bookings', { auth: t, body: { serviceId: String(gas._id), quantity: 1, address: { ...HOME, text: `${HOME.text} #${seq += 1}` } } });
    /** A finished booking written straight to the database (reports only read these fields). */
    const raw = (over = {}) => SVBooking.create({
        number: `SVT${seq += 1}`, customerId: cust._id, customer: { name: 'Rahul', phone: '9000000001' },
        service: { id: gas._id, name: gas.name, unitPricePaise: 149900, durationMinutes: 60 }, quantity: 1, totalPaise: 149900,
        address: { text: 'x', lat: HOME.lat, lng: HOME.lng, location: { type: 'Point', coordinates: [HOME.lng, HOME.lat] } }, startsAt: now(), endsAt: now(), searchExpiresAt: now(), status: 'completed', ...over,
    });

    beforeEach(async () => {
        await db.clear();
        clock = new Date('2026-11-24T10:00:00Z').getTime();
        await SVZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        const cat = await SVCategory.create({ name: 'AC Repair' });
        gas = (await SVService.create({ categoryId: cat._id, name: 'AC Gas Refill', pricePaise: 149900, durationMinutes: 60, maxQuantity: 3 })).toObject();
        await SVSettings.create({ key: 'main', waveSeconds: 60, maxSearchMinutes: 5, slotBufferMinutes: 30, commissionPercent: 10, cashLimitPaise: 0 });
        cust = await Customer.create({ phone: '9000000001', name: 'Rahul' });
        custTok = signAccessToken({ userId: String(cust._id), role: 'USER' });
        cust2 = await Customer.create({ phone: '9000000002', name: 'Priya' });
        cust2Tok = signAccessToken({ userId: String(cust2._id), role: 'USER' });
        worker = await SVWorker.create({ name: 'Wasim', phone: '9800000001', status: 'approved', city: 'Indore', address: 'x', serviceIds: [gas._id] });
        workerTok = signAccessToken({ userId: String(worker._id), role: 'WORKER' });
        sa = await adminTok();
    });

    // ------------------------------------------------------------------ customers
    test('customers: only people with a services booking, with their numbers; search; detail', async () => {
        await raw({ payment: { status: 'paid', method: 'cash', amountPaise: 149900 }, finalPaise: 149900 });
        await raw({ status: 'cancelled' });
        await raw({ customerId: cust2._id, customer: { name: 'Priya', phone: '9000000002' }, status: 'searching' });
        await Customer.create({ phone: '9000000009', name: 'Food Only' }); // never booked a service

        const list = (await A('GET', '/customers')).body.data;
        assert.equal(list.total, 2, 'a customer who never booked a service is not listed');
        const rahul = list.customers.find((c) => c.id === String(cust._id));
        assert.deepEqual([rahul.bookings, rahul.completed, rahul.cancelled, rahul.spent], [2, 1, 1, 1499]);

        assert.equal((await A('GET', '/customers?search=priya')).body.data.customers.length, 1);
        assert.equal((await A('GET', '/customers?search=9000000001')).body.data.customers[0].name, 'Rahul');
        assert.equal((await A('GET', '/customers?search[$ne]=x')).status, 200, 'an object query is ignored, not used as a filter');

        const one = (await A('GET', `/customers/${cust._id}`)).body.data;
        assert.equal(one.customer.bookings, 2); assert.equal(one.bookings.length, 2); assert.equal(one.customer.blocked, false);
        assert.equal((await A('GET', '/customers/not-an-id')).status, 400);
        assert.equal((await A('GET', '/customers/64b000000000000000000000')).status, 404);
    });

    test('block: stops new home-service bookings only; unblock lets them book again; double block is one', async () => {
        assert.equal((await book()).status, 201);
        assert.equal((await A('POST', `/customers/${cust._id}/block`, { reason: 'x' })).status, 400, 'a reason is needed');
        assert.equal((await A('POST', `/customers/${cust._id}/block`, { reason: 'Abusive to workers' })).status, 200);
        assert.equal((await A('POST', `/customers/${cust._id}/block`, { reason: 'Abusive to workers again' })).status, 200);
        assert.equal(await SVCustomerBlock.countDocuments(), 1);

        const refused = await book();
        assert.equal(refused.status, 403); assert.equal(refused.code, 'CUSTOMER_BLOCKED');
        assert.equal((await book(cust2Tok)).status, 201, 'another customer is not affected');
        assert.equal((await call('GET', '/services/bookings', { auth: custTok })).status, 200, 'a blocked customer still sees their bookings');
        assert.equal((await C('POST', '/tickets', { subject: 'Why blocked', message: 'Please tell me why I am blocked' })).status, 201, 'and can still ask support');

        const blocked = (await A('GET', '/customers?blocked=1')).body.data;
        assert.equal(blocked.customers.length, 1); assert.equal(blocked.customers[0].blockReason, 'Abusive to workers again');

        assert.equal((await A('POST', `/customers/${cust._id}/unblock`)).status, 200);
        assert.equal((await book()).status, 201, 'can book again');
    });

    // ------------------------------------------------------------------ support
    test('support: customer raises (double tap = one), only sees own, admin answers, closes; closed refuses replies', async () => {
        const b = (await book()).body.data;
        const body = { category: 'refund', subject: 'Charged twice', message: 'I was charged two times for this booking', bookingId: b.id };
        const [t1, t2] = await Promise.all([C('POST', '/tickets', body), C('POST', '/tickets', body)]);
        // a simultaneous second tap is either told "already being processed" (409) or given the same ticket back
        assert.ok([t1.status, t2.status].includes(201) && [t1.status, t2.status].every((s) => [200, 201, 409].includes(s)), `${t1.status} ${t2.status}`);
        const again = await C('POST', '/tickets', body);
        assert.ok([200, 201].includes(again.status));
        assert.equal(again.body.data.ticket.id, String((await SVTicket.findOne().lean())._id), 'a retry gets the same ticket back');
        assert.equal(await SVTicket.countDocuments(), 1, 'a double tap is one ticket');
        const tk = (await SVTicket.findOne().lean());
        assert.equal(tk.bookingNumber, b.number); assert.equal(tk.priority, 'high', 'a refund request starts as high');
        const id = String(tk._id);

        assert.equal((await C('GET', `/tickets/${id}`, undefined, cust2Tok)).status, 404, "not another customer's ticket");
        assert.equal((await C('POST', '/tickets', { subject: 'Hello', message: 'About someone else booking', bookingId: b.id }, cust2Tok)).status, 404, "cannot attach someone else's booking");
        assert.equal((await C('POST', '/tickets', { subject: 'Hi', message: 'short' })).status, 400);
        assert.equal((await C('GET', '/tickets')).body.data.tickets.length, 1);

        const inbox = (await A('GET', '/support/tickets?waiting=1')).body.data;
        assert.equal(inbox.tickets.length, 1); assert.equal(inbox.counts.open, 1); assert.equal(inbox.counts.refundOpen, 1);
        assert.equal(inbox.tickets[0].waitingForAdmin, true);

        const ans = (await A('POST', `/support/tickets/${id}/reply`, { text: 'We are checking with the bank.' })).body.data.ticket;
        assert.equal(ans.status, 'in_progress', 'answering an open ticket starts work on it');
        assert.equal(ans.messages.at(-1).by, 'admin'); assert.equal(ans.messages.at(-1).name, 'Asha Admin');
        assert.equal((await A('GET', '/support/tickets?waiting=1')).body.data.tickets.length, 0, 'answered: no longer waiting');

        assert.equal((await C('POST', `/tickets/${id}/reply`, { text: 'Any update?' })).status, 200);
        assert.equal((await A('GET', '/support/tickets?waiting=1')).body.data.tickets.length, 1, 'the customer wrote back: waiting again');

        assert.equal((await A('PATCH', `/support/tickets/${id}`, {})).status, 400);
        assert.equal((await A('PATCH', `/support/tickets/${id}`, { status: 'closed', priority: 'low' })).body.data.ticket.status, 'closed');
        const late = await C('POST', `/tickets/${id}/reply`, { text: 'One more thing' });
        assert.equal(late.status, 409); assert.equal(late.code, 'TICKET_CLOSED');
        assert.equal((await A('POST', `/support/tickets/${id}/reply`, { text: 'x' })).status, 409, 'the admin reopens before answering');
        assert.equal((await A('PATCH', `/support/tickets/${id}`, { status: 'open' })).body.data.ticket.closedAt, null);
    });

    test('support: photos on a message, live announcements, assigning a ticket to one admin', async () => {
        const seen = [];
        const stop = events.subscribe((e) => { if (e.type === EVENTS.SV_SUPPORT_TICKET) seen.push(e.payload); });
        try {
            const pic = 'https://cdn.example.com/support/a.webp';
            const made = await C('POST', '/tickets', { subject: 'Broken tap', message: 'The tap was broken after the visit', attachments: [pic] });
            assert.equal(made.status, 201);
            const id = made.body.data.ticket.id;
            assert.deepEqual(made.body.data.ticket.messages[0].attachments, [pic]);
            assert.equal((await C('POST', '/tickets', { subject: 'Too many', message: 'Four photos is one too many', attachments: [pic, pic, pic, pic] })).status, 400);
            assert.equal((await C('POST', '/tickets', { subject: 'Bad link', message: 'This link is not an image url', attachments: ['javascript:alert(1)'] })).status, 400);
            assert.equal((await C('POST', `/tickets/${id}/reply`, { text: '' })).status, 400, 'nothing to send');
            const photoOnly = await C('POST', `/tickets/${id}/reply`, { attachments: [pic] });
            assert.equal(photoOnly.status, 200);
            assert.equal(photoOnly.body.data.ticket.messages.at(-1).text, ''); assert.equal(photoOnly.body.data.ticket.messages.at(-1).attachments.length, 1);

            // the first admin to answer takes an unassigned ticket
            const ans = await A('POST', `/support/tickets/${id}/reply`, { text: 'Look at this', attachments: [pic] });
            assert.equal(ans.body.data.ticket.assignedTo.name, 'Asha Admin');
            assert.equal(ans.body.data.ticket.messages.at(-1).attachments.length, 1);
            assert.equal((await A('GET', '/support/tickets?assignee=me')).body.data.tickets.length, 1);
            assert.equal((await A('GET', '/support/tickets?assignee=unassigned')).body.data.tickets.length, 0);

            // assign to another support admin, take it back, refuse someone who cannot write support
            const mkAdmin = async (over) => AdminAccount.create({ email: `b${Math.random().toString(16).slice(2)}@example.com`, role: 'Support', passwordHash: await hashPassword('Passw0rd!x'), ...over });
            const other = await mkAdmin({ adminLevel: 'subadmin', permissions: ['sv_support.write'], name: 'Bina Backup' });
            const nope = await mkAdmin({ adminLevel: 'subadmin', permissions: ['orders.read'], name: 'No Support' });
            const list = (await A('GET', '/support/assignees')).body.data.admins.map((a) => a.name);
            assert.ok(list.includes('Bina Backup') && !list.includes('No Support'), 'only admins who can write support are offered');
            const put = await A('PUT', `/support/tickets/${id}/assign`, { adminId: String(other._id) });
            assert.equal(put.status, 200); assert.equal(put.body.data.ticket.assignedTo.name, 'Bina Backup');
            assert.equal((await A('PUT', `/support/tickets/${id}/assign`, { adminId: String(nope._id) })).status, 400);
            assert.equal((await A('PUT', `/support/tickets/${id}/assign`, { adminId: 'nope' })).status, 400);
            assert.equal((await A('PUT', `/support/tickets/${id}/assign`, { adminId: null })).body.data.ticket.assignedTo, null);

            // the owner and the admins were told about each step, with the message when there was one
            await events.idle();
            assert.deepEqual(seen.map((e) => e.kind), ['created', 'message', 'message', 'updated', 'updated']);
            assert.ok(seen.every((e) => e.ownerType === 'USER' && e.ticket.id === id));
            assert.equal(seen[2].message.by, 'admin'); assert.equal(seen[2].message.attachments[0], pic);
        } finally { stop(); }
    });

    test('support: a worker raises tickets at /worker/support; filters; permissions', async () => {
        const w = await call('POST', '/services/worker/support/tickets', { auth: workerTok, body: { category: 'payment', subject: 'Payout late', message: 'My withdrawal is pending for a week' } });
        assert.equal(w.status, 201); assert.equal(w.body.data.ticket.raisedBy.type, 'worker');
        assert.equal((await call('GET', '/services/worker/support/tickets', { auth: workerTok })).body.data.tickets.length, 1);
        assert.equal((await call('GET', '/services/worker/support/tickets', { auth: custTok })).status, 403, 'a customer token is not a worker');
        assert.equal((await C('GET', '/tickets', undefined, workerTok)).status, 403, 'a worker token is not a customer');
        await C('POST', '/tickets', { subject: 'App crash', message: 'The app closes when I open bookings', category: 'app' });

        assert.equal((await A('GET', '/support/tickets?from=worker')).body.data.tickets.length, 1);
        assert.equal((await A('GET', '/support/tickets?category=app')).body.data.tickets.length, 1);
        assert.equal((await A('GET', '/support/tickets?search=payout')).body.data.tickets.length, 1);

        const sub = await adminTok({ adminLevel: 'subadmin', role: 'Subadmin', permissions: ['sv_support.read'] });
        assert.equal((await A('GET', '/support/tickets', undefined, sub)).status, 200);
        assert.equal((await A('POST', `/support/tickets/${w.body.data.ticket.id}/reply`, { text: 'hi' }, sub)).status, 403, 'read-only cannot answer');
        assert.equal((await A('GET', '/customers', undefined, sub)).status, 403);
        assert.equal((await A('GET', '/reports/bookings', undefined, sub)).status, 403);
    });

    // ------------------------------------------------------------------ reports
    test('reports: date range rules (India time)', () => {
        const r = rangeOf({ from: '2026-11-01', to: '2026-11-01' });
        assert.equal(r.start.toISOString(), '2026-10-31T18:30:00.000Z'); assert.equal(r.end.toISOString(), '2026-11-01T18:30:00.000Z');
        const d = rangeOf({}, new Date('2026-11-24T20:00:00Z')); // 01:30 on the 25th in India
        assert.equal(d.to, '2026-11-25'); assert.equal(d.from, '2026-10-27', '30 days including today');
        assert.throws(() => rangeOf({ from: '2026-11-05', to: '2026-11-01' }), /after/);
        assert.throws(() => rangeOf({ from: '2024-01-01', to: '2026-11-01' }), /at most/);
        assert.throws(() => rangeOf({ from: '26-11-2026' }), /look like/);
    });

    test('reports: bookings per India day, revenue by payment day, workers, cancellations', async () => {
        const at = (iso) => new Date(iso);
        // 2026-11-23 23:00 IST = 17:30Z on the 23rd; 2026-11-24 00:30 IST = 19:00Z on the 23rd (a different India day)
        await raw({ createdAt: at('2026-11-23T17:30:00Z'), workerId: worker._id, finalPaise: 149900, rating: { stars: 4, at: at('2026-11-24T05:00:00Z') },
            payment: { status: 'paid', method: 'online', amountPaise: 149900, paidAt: at('2026-11-24T05:00:00Z'), commissionPaise: 14990, workerPaise: 134910 } });
        await raw({ createdAt: at('2026-11-23T19:00:00Z'), workerId: worker._id, finalPaise: 99900, rating: { stars: 5, at: at('2026-11-24T06:00:00Z') },
            payment: { status: 'paid', method: 'cash', amountPaise: 99900, paidAt: at('2026-11-24T06:00:00Z'), commissionPaise: 9990, workerPaise: 89910 } });
        await raw({ createdAt: at('2026-11-23T19:10:00Z'), status: 'cancelled', cancelledBy: 'customer', cancelReason: 'Changed my mind', cancelledAt: at('2026-11-23T19:20:00Z'),
            cancelFee: { stage: 'arrived', amountPaise: 10000 }, finalPaise: 10000, payment: { status: 'paid', method: 'cash', paidAt: at('2026-11-24T07:00:00Z'), commissionPaise: 1000, workerPaise: 9000 } });
        await raw({ createdAt: at('2026-11-23T19:15:00Z'), status: 'cancelled', cancelledBy: 'admin', cancelReason: 'changed my mind', cancelledAt: at('2026-11-23T19:30:00Z') });
        await raw({ createdAt: at('2026-11-23T19:16:00Z'), status: 'no_worker' });
        await raw({ createdAt: at('2026-10-01T10:00:00Z') }); // outside the range
        await SVBookingRequest.create([
            { bookingId: (await raw({ status: 'searching' }))._id, workerId: worker._id, wave: 1, status: 'declined', sentAt: at('2026-11-24T04:00:00Z') },
            { bookingId: (await raw({ status: 'searching' }))._id, workerId: worker._id, wave: 1, status: 'accepted', sentAt: at('2026-11-24T04:10:00Z') },
        ]);
        const q = '?from=2026-11-23&to=2026-11-24';

        const bk = (await A('GET', `/reports/bookings${q}`)).body.data;
        const d23 = bk.rows.find((x) => x.day === '2026-11-23'); const d24 = bk.rows.find((x) => x.day === '2026-11-24');
        assert.equal(d23.total, 1, '23:00 IST is the 23rd'); assert.equal(d24.completed, 1, '00:30 IST is already the 24th');
        assert.equal(d24.cancelled, 2); assert.equal(d24.noWorker, 1);
        assert.equal(bk.rows.some((x) => x.day < '2026-11-23'), false, 'nothing outside the range');

        const rv = (await A('GET', `/reports/revenue${q}`)).body.data;
        assert.deepEqual([rv.totals.jobs, rv.totals.fees, rv.totals.jobRevenue, rv.totals.feeRevenue, rv.totals.online, rv.totals.cash, rv.totals.commission], [2, 1, 2498, 100, 1499, 1099, 259.8]);

        const wk = (await A('GET', `/reports/workers${q}`)).body.data.rows;
        const me = wk.find((x) => x.id === String(worker._id));
        assert.deepEqual([me.asked, me.accepted, me.declined, me.acceptRate, me.completed, me.earnings, me.avgRating], [2, 1, 1, 50, 2, 2248.2, 4.5]);

        const cn = (await A('GET', `/reports/cancellations${q}`)).body.data;
        assert.equal(cn.totals.cancelled, 2); assert.deepEqual(cn.totals.byWho, { customer: 1, admin: 1 });
        assert.equal(cn.totals.feesCharged, 100); assert.equal(cn.totals.feesPaid, 100);
        assert.deepEqual(cn.reasons, [{ reason: 'changed my mind', count: 2 }], 'reasons are grouped without case');
        assert.equal(cn.rows[0].by, 'admin', 'latest first');

        assert.equal((await A('GET', '/reports/bookings?from=bad')).status, 400);
    });
});
