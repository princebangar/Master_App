import http from 'node:http';
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from './helpers/testDb.js';
import { multipart, PNG, JPG } from './helpers/partnerHarness.js';
import { createApp } from '../apps/api/app.js';
import { modules } from '../src/registry.js';
import { createServiceProviderModule } from '../src/verticals/serviceProvider/serviceProvider.module.js';
import { createOtpService, OtpChallenge, PhoneProof } from '../src/core/otp/otp.js';
import { config } from '../src/platform/config/env.js';
import { AdminAccount, tokenRoleOf } from '../src/core/identity/admin.model.js';
import { hashPassword } from '../src/core/identity/password.js';
import { sessions, AuthSession } from '../src/core/auth/sessions.js';
import { SVWorker } from '../src/verticals/serviceProvider/domains/worker/worker.model.js';
import { SVCategory, SVService } from '../src/verticals/serviceProvider/domains/catalog/catalog.models.js';
import { SVSettings } from '../src/verticals/serviceProvider/domains/settings/settings.model.js';
import { SVBooking } from '../src/verticals/serviceProvider/domains/booking/booking.model.js';
import { Wallet } from '../src/core/wallet/wallet.js';
import { PayoutRequest } from '../src/core/wallet/payout.js';

const PHONE = '9822222222';

describe('services workers: sign-up, sign-in, admin review, services (real app, real replica set)', () => {
    let db; let server; let root; let sa; let ac; let plumbing; let gas; let tap; const sent = []; const pushes = [];
    before(async () => {
        db = await startTestDb();
        await Promise.all([SVWorker.init(), SVCategory.init(), SVService.init(), SVSettings.init(), OtpChallenge.init(), PhoneProof.init(), AuthSession.init(), AdminAccount.init()]);
        const otp = createOtpService({ sender: { send: async (m) => { sent.push(m); } }, config, cooldownMs: 0, maxPerHour: 1000 });
        const mods = modules.map((m) => (m.name === 'services' ? createServiceProviderModule({ otp, push: () => ({ deliver: async (to, spec) => { pushes.push({ to: `${to.type}:${to.id}`, ...spec }); return { inbox: true }; } }) }) : m));
        server = http.createServer(createApp({ modules: mods, healthCheck: async () => ({ status: 'UP' }), rateLimit: false }));
        await new Promise((r) => server.listen(0, r));
        root = `http://127.0.0.1:${server.address().port}/api/v1`;
    }, { timeout: 180000 });
    after(async () => { await new Promise((r) => server?.close(r)); await db?.stop(); });

    const call = async (method, path, { body, auth, mp } = {}) => {
        const h = {};
        if (auth) h.authorization = `Bearer ${auth}`;
        let payload;
        if (mp) { h['content-type'] = mp.contentType; payload = mp.body; } else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
        const res = await fetch(`${root}${path}`, { method, headers: h, body: payload });
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        return { status: res.status, body: json, text };
    };
    const adminToken = async (over = {}) => {
        const admin = await AdminAccount.create({ name: 'Admin', email: `a${Math.random().toString(16).slice(2)}@example.com`, adminLevel: 'platform_superadmin', role: 'Superadmin', permissions: [], passwordHash: await hashPassword('Passw0rd!x'), ...over });
        return (await sessions.issue({ userId: String(admin._id), role: tokenRoleOf(admin) })).accessToken;
    };

    beforeEach(async () => {
        await db.clear();
        sent.length = 0;
        sa = await adminToken();
        ac = (await SVCategory.create({ name: 'AC Repair' })).toObject();
        plumbing = (await SVCategory.create({ name: 'Plumbing' })).toObject();
        gas = (await SVService.create({ categoryId: ac._id, name: 'AC Gas Refill', pricePaise: 149900, durationMinutes: 60 })).toObject();
        tap = (await SVService.create({ categoryId: plumbing._id, name: 'Tap Repair', pricePaise: 29900, durationMinutes: 30 })).toObject();
    });

    const A = (method, path, body) => call(method, `/services/admin${path}`, { auth: sa, body });
    const W = (method, path, opts = {}) => call(method, `/services/worker${path}`, opts);
    const signIn = async (phone = PHONE) => {
        await W('POST', '/auth/request-otp', { body: { phone } });
        return W('POST', '/auth/verify-otp', { body: { phone, otp: sent.at(-1).code } });
    };
    const form = (over = {}) => ({ name: 'Imran Khan', phone: PHONE, email: 'Imran@Example.com', address: '12 MG Road', city: 'Indore', serviceIds: JSON.stringify([String(gas._id)]), acceptTerms: 'true', bankHolderName: 'Imran Khan', bankAccountNumber: '123456789012', bankIfsc: 'hdfc0001234', bankUpiId: 'imran@okhdfc', ...over });
    const files = (extra = []) => [{ name: 'profilePhoto', buffer: PNG }, { name: 'doc_id_proof', buffer: JPG }, ...extra];
    const register = (fields = form(), fls = files()) => W('POST', '/register', { mp: multipart(fields, fls) });
    const signUp = async () => { const r = await signIn(); assert.equal(r.body.data.needsRegistration, true, r.text); const x = await register(); assert.equal(x.status, 201, x.text); return x.body.data.worker; };
    const approved = async () => {
        const w = await signUp();
        assert.equal((await A('POST', `/workers/${w.id}/approve`)).status, 200);
        const r = await signIn();
        assert.ok(r.body.data.accessToken, r.text);
        return { id: w.id, token: r.body.data.accessToken, refreshToken: r.body.data.refreshToken };
    };

    test('the sign-up form options need no token: the documents asked for and the active services by category', async () => {
        await SVService.create({ categoryId: ac._id, name: 'Hidden', pricePaise: 1, durationMinutes: 30, status: 'inactive' });
        await SVCategory.create({ name: 'Empty category' });
        const r = await W('GET', '/onboarding/config');
        assert.equal(r.status, 200, r.text);
        assert.deepEqual(r.body.data.documents, [{ key: 'id_proof', label: 'ID proof', required: true }]);
        assert.deepEqual(r.body.data.categories.map((c) => c.name).sort(), ['AC Repair', 'Plumbing']);
        assert.deepEqual(r.body.data.categories.find((c) => c.name === 'AC Repair').services.map((s) => s.name), ['AC Gas Refill']);
        assert.equal(r.body.data.categories[0].services[0].price > 0, true);
    });

    test('an unknown number is told to sign up; sign-up stores the worker as pending with a private document, and gives no tokens', async () => {
        const r = await signIn();
        assert.equal(r.body.data.needsRegistration, true); assert.equal(r.body.data.accessToken, undefined);
        const x = await register();
        assert.equal(x.status, 201, x.text);
        const w = await SVWorker.findOne({ phone: PHONE }).lean();
        assert.equal(w.status, 'pending'); assert.equal(w.email, 'imran@example.com');
        assert.match(w.documents[0].file, /^private\//, 'the document is stored privately');
        assert.match(w.profilePhoto, /^\/api\/v1\/files\/public\/worker-photo\//, 'a public link');
        assert.deepEqual(w.serviceIds.map(String), [String(gas._id)]);
        const withBank = await SVWorker.findOne({ phone: PHONE }).select('+bank').lean();
        assert.deepEqual({ ...withBank.bank, updatedAt: undefined }, { holderName: 'Imran Khan', accountNumber: '123456789012', ifsc: 'HDFC0001234', bankName: '', upiId: 'imran@okhdfc', updatedAt: undefined }, 'the bank asked for at sign-up is kept, IFSC in capitals');
        assert.equal(x.body.data.worker.bank, undefined, 'the worker profile never carries the bank back');
        const again = await signIn();
        assert.equal(again.body.data.pendingApproval, true); assert.equal(again.body.data.isRejected, false); assert.equal(again.body.data.accessToken, undefined);
    });

    test('sign-up is refused without the phone code, twice with the same proof, with a missing document, photo or service, or with a bad service', async () => {
        assert.equal((await register()).status, 403, 'no proof');
        await signIn();
        assert.equal((await register(form(), [{ name: 'profilePhoto', buffer: PNG }])).status, 400, 'the required ID document is missing');
        await signIn();
        assert.equal((await register(form(), [{ name: 'doc_id_proof', buffer: JPG }])).status, 400, 'no profile photo');
        await signIn();
        assert.equal((await register(form({ serviceIds: '[]' }))).status, 400, 'no service chosen');
        await signIn();
        assert.equal((await register(form({ serviceIds: JSON.stringify(['0'.repeat(24)]) }))).status, 400, 'a service that does not exist');
        await signIn();
        assert.equal((await register(form({ name: 'A' }))).status, 400, 'name too short');
        await signIn();
        const ok = await register();
        assert.equal(ok.status, 201, ok.text);
        assert.equal((await register()).status, 403, 'the proof is used up');
        assert.equal(await SVWorker.countDocuments({ phone: PHONE }), 1);
    });

    test('an inactive or removed service cannot be chosen, and the admin can ask for more documents', async () => {
        await SVService.updateOne({ _id: tap._id }, { $set: { status: 'inactive' } });
        await signIn();
        assert.equal((await register(form({ serviceIds: JSON.stringify([String(tap._id)]) }))).status, 400);
        const set = await A('PATCH', '/settings', { workerDocuments: [{ key: 'id_proof', label: 'ID proof', required: true, active: true }, { key: 'police', label: 'Police check', required: true, active: true }] });
        assert.equal(set.status, 200, set.text);
        await signIn();
        const miss = await register();
        assert.equal(miss.status, 400); assert.match(miss.body.message, /Police check/);
        await signIn();
        assert.equal((await register(form(), files([{ name: 'doc_police', buffer: PNG }]))).status, 201);
    });

    test('sign-up needs the bank details, tells which one is wrong, and a typo does not use up the phone code', async () => {
        await signIn();
        const none = await register(form({ bankHolderName: '', bankAccountNumber: '', bankIfsc: '', bankUpiId: '' }));
        assert.equal(none.status, 400); assert.equal(none.body.error?.details?.field ?? none.body.details?.field, 'bankHolderName', none.text);
        const shortAcc = await register(form({ bankAccountNumber: '12345' }));
        assert.equal(shortAcc.status, 400); assert.match(shortAcc.text, /9 to 18 digits/);
        const badIfsc = await register(form({ bankIfsc: 'NOPE' }));
        assert.equal(badIfsc.status, 400); assert.match(badIfsc.text, /IFSC/);
        const badUpi = await register(form({ bankUpiId: 'not-a-upi' }));
        assert.equal(badUpi.status, 400); assert.match(badUpi.text, /UPI/);
        assert.equal(await SVWorker.countDocuments({ phone: PHONE }), 0, 'nothing was stored');
        // the same phone code still works after the typos
        const ok = await register(form({ bankUpiId: '' }));
        assert.equal(ok.status, 201, ok.text);
        const w = await SVWorker.findOne({ phone: PHONE }).select('+bank').lean();
        assert.equal(w.bank.upiId, '', 'UPI is optional');
    });

    test('admin: list with counts, detail with short-lived document links, search and filters', async () => {
        const w = await signUp();
        const list = await A('GET', '/workers?status=pending');
        assert.equal(list.status, 200, list.text);
        assert.equal(list.body.data.workers.length, 1); assert.equal(list.body.data.counts.pending, 1);
        assert.deepEqual(list.body.data.workers[0].serviceNames, ['AC Gas Refill']);
        assert.equal((await A('GET', '/workers?search=imran')).body.data.workers.length, 1);
        assert.equal((await A('GET', '/workers?search=9822222222')).body.data.workers.length, 1);
        assert.equal((await A('GET', '/workers?status=approved')).body.data.workers.length, 0);
        assert.equal((await A('GET', `/workers?serviceId=${tap._id}`)).body.data.workers.length, 0);
        const one = await A('GET', `/workers/${w.id}`);
        const doc = one.body.data.worker.documents[0];
        assert.deepEqual(one.body.data.worker.bank, { holderName: 'Imran Khan', accountNumberLast4: '9012', ifsc: 'HDFC0001234', upiId: 'imran@okhdfc' }, 'the admin sees where the money goes, the account number only by its last 4');
        assert.doesNotMatch(one.text, /123456789012/, 'the full account number is never sent');
        assert.match(doc.url, /\/files\/private\?key=/, 'a signed link');
        const file = await fetch(`${root.replace('/api/v1', '')}${doc.url}`);
        assert.equal(file.status, 200, 'the link works');
        assert.equal((await A('GET', '/workers/not-an-id')).status, 400);
        assert.equal((await A('GET', `/workers/${'0'.repeat(24)}`)).status, 404);
    });

    test('admin turns one document away: the worker is told which, sends only that one again, and is approved', async () => {
        const w = await signUp();
        assert.equal((await A('POST', `/workers/${w.id}/documents/id_proof/reject`, {})).status, 400, 'a reason is required');
        const rej = await A('POST', `/workers/${w.id}/documents/id_proof/reject`, { reason: 'Photo is blurry' });
        assert.equal(rej.status, 200, rej.text);
        const blocked = await A('POST', `/workers/${w.id}/approve`);
        assert.equal(blocked.status, 400); assert.equal(blocked.body.code ?? blocked.body.error?.code, 'DOCUMENT_REJECTED');
        const r = await signIn();
        assert.equal(r.body.data.pendingApproval, true);
        assert.deepEqual(r.body.data.rejectedDocuments, [{ key: 'id_proof', label: 'ID proof', reason: 'Photo is blurry' }]);
        const none = await W('POST', '/reverify', { mp: multipart({ phone: PHONE }, []) });
        assert.equal(none.status, 400, 'the turned-away document must be sent again'); assert.match(none.body.message, /ID proof/);
        await signIn();
        const again = await W('POST', '/reverify', { mp: multipart({ phone: PHONE }, [{ name: 'doc_id_proof', buffer: PNG }]) });
        assert.equal(again.status, 200, again.text);
        const w2 = await SVWorker.findById(w.id).lean();
        assert.equal(w2.documents[0].status, 'pending'); assert.equal(w2.status, 'pending');
        assert.equal((await A('POST', `/workers/${w.id}/approve`)).status, 200);
    });

    test('admin turns the whole application away; the worker may send it again; approval is once only', async () => {
        const w = await signUp();
        assert.equal((await A('POST', `/workers/${w.id}/reject`, { reason: 'x' })).status, 400, 'reason too short');
        assert.equal((await A('POST', `/workers/${w.id}/reject`, { reason: 'Documents do not match' })).status, 200);
        assert.equal((await A('POST', `/workers/${w.id}/reject`, { reason: 'Documents do not match' })).status, 409, 'already turned away');
        const r = await signIn();
        assert.equal(r.body.data.isRejected, true); assert.equal(r.body.data.rejectionReason, 'Documents do not match');
        const again = await W('POST', '/reverify', { mp: multipart({ phone: PHONE, name: 'Imran K' }, []) });
        assert.equal(again.status, 200, again.text);
        assert.equal((await SVWorker.findOne({ phone: PHONE }).lean()).status, 'pending');
        const [a, b] = await Promise.all([A('POST', `/workers/${w.id}/approve`), A('POST', `/workers/${w.id}/approve`)]);
        assert.deepEqual([a.status, b.status].sort(), [200, 409], 'two admins pressing together: one wins');
        assert.equal((await SVWorker.findOne({ phone: PHONE }).lean()).documents[0].status, 'approved');
    });

    test('an approved worker signs in, reads and edits the profile, changes services, and the token is refused after a suspension', async () => {
        const me = await approved();
        const got = await W('GET', '/me', { auth: me.token });
        assert.equal(got.status, 200, got.text); assert.equal(got.body.data.status, 'approved');
        assert.equal(got.body.data.documents[0].file, undefined, 'the app never sees the file key');
        const upd = await W('PATCH', '/me', { auth: me.token, mp: multipart({ name: 'Imran Ali', city: 'Bhopal' }, []) });
        assert.equal(upd.status, 200, upd.text); assert.equal(upd.body.data.name, 'Imran Ali');
        assert.equal((await W('PATCH', '/me', { auth: me.token, mp: multipart({}, []) })).status, 400, 'nothing to update');
        const svc = await W('PUT', '/me/services', { auth: me.token, body: { serviceIds: [String(gas._id), String(tap._id)] } });
        assert.equal(svc.status, 200, svc.text); assert.equal(svc.body.data.serviceIds.length, 2);
        assert.equal((await W('PUT', '/me/services', { auth: me.token, body: { serviceIds: [] } })).status, 400, 'at least one');
        assert.equal((await W('GET', '/me')).status, 401);
        const sus = await A('POST', `/workers/${me.id}/suspend`, { reason: 'Customer complaints' });
        assert.equal(sus.status, 200, sus.text);
        assert.equal((await A('POST', `/workers/${me.id}/suspend`, { reason: 'Customer complaints' })).status, 409);
        assert.equal((await W('GET', '/me', { auth: me.token })).status, 403, 'the old token stops working at once');
        assert.equal((await W('POST', '/auth/refresh-token', { body: { refreshToken: me.refreshToken } })).status, 401, 'and so does refresh');
        const blockedLogin = await signIn();
        assert.equal(blockedLogin.status, 403);
        assert.equal((await A('POST', `/workers/${me.id}/reactivate`)).status, 200);
        assert.ok((await signIn()).body.data.accessToken);
    });

    test('admin changes a worker\'s services; an approved worker keeps at least one', async () => {
        const me = await approved();
        const put = await A('PUT', `/workers/${me.id}/services`, { serviceIds: [String(tap._id)] });
        assert.equal(put.status, 200, put.text); assert.deepEqual(put.body.data.worker.serviceNames, ['Tap Repair']);
        assert.equal((await A('PUT', `/workers/${me.id}/services`, { serviceIds: [] })).status, 400);
        assert.equal((await A('PUT', `/workers/${me.id}/services`, { serviceIds: ['0'.repeat(24)] })).status, 400);
        assert.equal((await A('PUT', `/workers/${me.id}/services`, { serviceIds: ['nope'] })).status, 400);
    });

    test('sign-out drops this phone\'s push token (so a new job does not ring there); other phones keep theirs; a dead session drops nothing', async () => {
        const me = await approved();
        for (const token of ['phone-a', 'phone-b']) assert.equal((await W('POST', '/fcm-token', { auth: me.token, body: { token } })).status, 200);
        const tokens = async () => [...(await SVWorker.findOne({ phone: PHONE }).lean()).fcmTokens].sort();
        assert.deepEqual(await tokens(), ['phone-a', 'phone-b']);
        assert.equal((await W('POST', '/auth/logout', { body: { refreshToken: me.refreshToken, fcmToken: 'phone-a' } })).status, 200);
        assert.deepEqual(await tokens(), ['phone-b']);
        await W('POST', '/auth/logout', { body: { refreshToken: me.refreshToken, fcmToken: 'phone-b' } });
        assert.deepEqual(await tokens(), ['phone-b'], 'a replayed (already ended) session cannot remove another phone');
    });

    test('refresh and logout work; closing the account signs out everywhere and frees the number', async () => {
        const me = await approved();
        const ref = await W('POST', '/auth/refresh-token', { body: { refreshToken: me.refreshToken } });
        assert.equal(ref.status, 200, ref.text);
        await SVWorker.updateOne({ phone: PHONE }, { $set: { isOnline: true } });
        assert.equal((await W('POST', '/auth/logout', { body: { refreshToken: ref.body.data.refreshToken } })).status, 200);
        assert.equal((await SVWorker.findOne({ phone: PHONE }).lean()).isOnline, false, 'signing out takes the worker offline');
        assert.equal((await W('POST', '/auth/refresh-token', { body: { refreshToken: ref.body.data.refreshToken } })).status, 401, 'a logged-out token cannot refresh');
        const r = await signIn();
        const del = await W('DELETE', '/me', { auth: r.body.data.accessToken });
        assert.equal(del.status, 200, del.text);
        assert.equal((await W('GET', '/me', { auth: r.body.data.accessToken })).status, 401);
        const again = await signIn();
        assert.equal(again.body.data.needsRegistration, true, 'the number can sign up again');
        assert.equal((await register()).status, 201);
    });

    test('closing the account is refused while a job, a payment, a due, a withdrawal or wallet money is open', async () => {
        const me = await approved();
        const w = await SVWorker.findOne({ phone: PHONE }).lean();
        const close = async () => W('DELETE', '/me', { auth: me.token });
        const expect = async (code) => {
            const r = await close();
            assert.equal(r.status, 409, r.text);
            assert.equal(r.body.details?.code ?? r.body.code, code, r.text);
            assert.equal((await SVWorker.findById(w._id).lean()).status, 'approved', `${code}: the account stays open`);
        };
        const job = await SVBooking.collection.insertOne({ workerId: w._id, status: 'on_the_way' });
        await expect('JOB_IN_HAND');
        await SVBooking.collection.updateOne({ _id: job.insertedId }, { $set: { status: 'completed', payment: { status: 'pending' } } });
        await expect('PAYMENT_PENDING');
        await SVBooking.collection.updateOne({ _id: job.insertedId }, { $set: { 'payment.status': 'paid' } });
        await SVWorker.updateOne({ _id: w._id }, { $set: { duePaise: 10220 } });
        await expect('DUES_OWED');
        await SVWorker.updateOne({ _id: w._id }, { $set: { duePaise: 0 } });
        const p = await PayoutRequest.collection.insertOne({ ownerType: 'WORKER', ownerId: w._id, amountPaise: 15000, status: 'approved' });
        await expect('WITHDRAWAL_OPEN');
        await PayoutRequest.collection.updateOne({ _id: p.insertedId }, { $set: { status: 'processed' } });
        await Wallet.collection.insertOne({ ownerType: 'WORKER', ownerId: w._id, balancePaise: 33203 });
        const left = await close();
        assert.equal(left.status, 409);
        assert.match(left.body.message, /Rs 332\.03/, 'says how much to withdraw');
        await Wallet.collection.updateOne({ ownerType: 'WORKER', ownerId: w._id }, { $set: { balancePaise: 0 } });
        const ok = await close();
        assert.equal(ok.status, 200, ok.text);
        assert.equal((await SVWorker.findById(w._id).lean()).status, 'deactivated');
    });

    test('permissions: a sub-admin needs sv_workers; read-only cannot approve; a worker token cannot use admin routes', async () => {
        const me = await approved();
        const none = await adminToken({ adminLevel: 'subadmin', role: 'Admin', permissions: ['sv_catalog.read'] });
        assert.equal((await call('GET', '/services/admin/workers', { auth: none })).status, 403);
        const reader = await adminToken({ adminLevel: 'subadmin', role: 'Admin', permissions: ['sv_workers.read'] });
        assert.equal((await call('GET', '/services/admin/workers', { auth: reader })).status, 200);
        assert.equal((await call('POST', `/services/admin/workers/${me.id}/suspend`, { auth: reader, body: { reason: 'testing it' } })).status, 403);
        assert.equal((await call('GET', '/services/admin/workers', { auth: me.token })).status, 403, 'a worker is not an admin');
        assert.equal((await call('GET', '/services/admin/workers')).status, 401);
    });
    test('the worker is told about every decision on their account: approved, turned away, a document turned away, suspended, active again', async () => {
        pushes.length = 0;
        const w = await signUp();
        const mine = () => pushes.filter((p) => p.to === `WORKER:${w.id}`);
        assert.equal((await A('POST', `/workers/${w.id}/documents/id_proof/reject`, { reason: 'Photo is blurry' })).status, 200);
        assert.match(mine().at(-1).title, /document needs to be sent again/i);
        assert.match(mine().at(-1).message, /blurry/);
        assert.equal((await A('POST', `/workers/${w.id}/reject`, { reason: 'Documents do not match' })).status, 200);
        assert.match(mine().at(-1).title, /not approved/i);
        assert.match(mine().at(-1).message, /Documents do not match/);
        assert.equal((await A('POST', `/workers/${w.id}/documents/id_proof/approve`)).status, 200);
        assert.equal((await A('POST', `/workers/${w.id}/approve`)).status, 200);
        assert.match(mine().at(-1).title, /Approved as a Service Partner/i, 'it says which kind of partner');
        assert.match(mine().at(-1).message, /Imran Khan/, 'and the name');
        assert.equal(mine().at(-1).data.type, 'worker_approved');
        assert.equal(mine().at(-1).data.partner, 'worker', 'a tap opens the worker sign-in');
        assert.equal((await A('POST', `/workers/${w.id}/suspend`, { reason: 'Customer complaints' })).status, 200);
        assert.match(mine().at(-1).title, /suspended/i);
        assert.equal((await A('POST', `/workers/${w.id}/reactivate`)).status, 200);
        assert.match(mine().at(-1).title, /active again/i);
        const n = mine().length;
        assert.equal((await A('POST', `/workers/${w.id}/approve`)).status, 409, 'an approved worker cannot be approved twice');
        assert.equal(mine().length, n, 'a refused action sends nothing');
    });

    test('the push address of the phone is kept from the application on: at sign-up and when the applicant checks in', async () => {
        await signIn();
        const x = await register(form({ fcmToken: 'phone-token-1' }));
        assert.equal(x.status, 201, x.text);
        assert.deepEqual((await SVWorker.findById(x.body.data.worker.id).lean()).fcmTokens, ['phone-token-1']);
        // checking in while the application waits: a new phone is remembered too
        await call('POST', '/services/worker/auth/request-otp', { body: { phone: PHONE } });
        const v = await call('POST', '/services/worker/auth/verify-otp', { body: { phone: PHONE, otp: sent.at(-1).code, fcmToken: 'phone-token-2' } });
        assert.equal(v.body.data.pendingApproval, true, v.text);
        assert.deepEqual((await SVWorker.findById(x.body.data.worker.id).lean()).fcmTokens.sort(), ['phone-token-1', 'phone-token-2']);
    });
});
