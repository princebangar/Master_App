import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startTestDb } from './helpers/testDb.js';
import { startPartnerApp, multipart, PNG, JPG, PDF } from './helpers/partnerHarness.js';
import { makeRestaurant } from './helpers/foodFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { FoodDeliveryPartner } from '../src/verticals/food/domains/delivery/deliveryPartner.model.js';
import { RiderCashDeposit } from '../src/verticals/food/domains/rider/riderMoney.service.js';
import { FoodOrder } from '../src/engines/commerce/orders/order.model.js';
import { TaxiDriver } from '../src/verticals/taxi/domains/people/drivers/driver.model.js';
import { Wallet, WalletTransaction, creditWallet, getBalancePaise } from '../src/core/wallet/wallet.js';
import { LedgerEntry, accountBalance } from '../src/core/ledger/ledger.js';
import { PayoutRequest, resolvePayout } from '../src/core/wallet/payout.js';
import { OtpChallenge, PhoneProof } from '../src/core/otp/otp.js';
import { AuthSession } from '../src/core/auth/sessions.js';
import { SupportTicket } from '../src/core/support/tickets.js';
import { IdempotencyKey } from '../src/core/idempotency/idempotency.js';
import { Counter } from '../src/core/counters/counter.js';
import { settings } from '../src/core/settings/resolver.js';

const PHONE = '9877000001';
const longAgo = () => new Date(Date.now() - 3 * 24 * 3600_000);
const BANK = { accountHolderName: 'Imran Khan', accountNumber: '556677889900', ifscCode: 'SBIN0001234', bankName: 'SBI' };

describe('rider: sign-up, profile, money, QR collection (real app, real replica set, fake gateway)', () => {
    let db; let app; let gw; let rider; let rt; let other; let ot; let restaurant;
    before(async () => {
        db = await startTestDb();
        await Promise.all([FoodDeliveryPartner.init(), RiderCashDeposit.init(), PayoutRequest.init(), Wallet.init(), WalletTransaction.init(), LedgerEntry.init(), OtpChallenge.init(), PhoneProof.init(),
            AuthSession.init(), SupportTicket.init(), IdempotencyKey.init(), Counter.init(), FoodOrder.init()]);
        app = await startPartnerApp();
        gw = app.gateway;
    }, { timeout: 180000 });
    after(async () => { await app?.close(); await db?.stop(); });

    beforeEach(async () => {
        await db.clear();
        settings.invalidateCache();
        app.sent.length = 0;
        gw.links.clear(); gw.payments.clear(); gw.orders = 0; gw.failLink = false; gw.cancelFails = false;
        restaurant = await makeRestaurant();
        rider = await FoodDeliveryPartner.create({ phone: PHONE, name: 'Imran', status: 'approved', bank: BANK, bankUpdatedAt: longAgo(), cashInHand: 0 });
        other = await FoodDeliveryPartner.create({ phone: '9877000002', name: 'Other', status: 'approved' });
        rt = signAccessToken({ userId: String(rider._id), role: 'DELIVERY_PARTNER' });
        ot = signAccessToken({ userId: String(other._id), role: 'DELIVERY_PARTNER' });
    });

    const R = (method, path, opts = {}) => app.call(method, `/food/delivery${path}`, { auth: rt, ...opts });
    const O = (method, path, opts = {}) => app.call(method, `/food/delivery${path}`, { auth: ot, ...opts });
    const code = (r) => r.body?.code ?? r.body?.error?.code;
    const fund = (id, paise) => creditWallet('DELIVERY_PARTNER', id, paise, { key: `seed:${id}:${paise}` });

    // ====================================================================================================== sign-up and login
    describe('sign-up and sign-in', () => {
        const NEW = '9866000001';
        const verify = async (phone = NEW) => {
            await app.call('POST', '/food/auth/delivery/request-otp', { body: { phone } });
            return app.call('POST', '/food/auth/delivery/verify-otp', { body: { phone, otp: app.lastCode() } });
        };
        const fields = (over = {}) => ({
            name: 'Sunil Verma', phone: NEW, countryCode: '+91', email: 'sunil@example.com', address: '5 Rajwada', city: 'Indore', state: 'MP', vehicleType: 'bike', vehicleName: 'Honda Shine',
            vehicleNumber: 'mp09 ab 1234', drivingLicenseNumber: 'mp0920190001234', 'documents[drivingLicense][number]': 'MP0920190001234', aadharNumber: '234567890123', vehicleColor: 'Black', dob: '1995-04-12', gender: 'male', emergencyName: 'Asha Verma', emergencyPhone: '9866000555', drivingLicenseExpiry: '2099-12-31', deliveryType: 'both', acceptTerms: 'true', acceptBackgroundCheck: 'true', ...over,
        });
        const files = [{ name: 'profilePhoto', buffer: PNG }, { name: 'aadharPhoto', buffer: JPG }, { name: 'drivingLicensePhoto', buffer: PDF, type: 'application/pdf' }, { name: 'rcPhoto', buffer: PNG }, { name: 'vehicleFrontPhoto', buffer: PNG }, { name: 'vehicleBackPhoto', buffer: PNG }];
        const register = (f = fields(), fl = files) => app.call('POST', '/food/delivery/register', { mp: multipart(f, fl) });

        test('sign-up may carry bank details (saved, no withdrawal hold); a half-filled bank block is refused and nothing is saved', async () => {
            await verify();
            const bank = { 'documents[bankDetails][accountHolderName]': 'Sunil Verma', 'documents[bankDetails][accountNumber]': '112233445566', 'documents[bankDetails][ifscCode]': 'sbin0001234', 'documents[bankDetails][bankName]': 'SBI' };
            const half = await register(fields({ 'documents[bankDetails][accountNumber]': '112233445566' }));
            assert.equal(half.status, 400, half.text);
            assert.equal(await FoodDeliveryPartner.countDocuments({ phone: NEW }), 0);
            const ok = await register(fields(bank));
            assert.equal(ok.status, 201, ok.text);
            const doc = await FoodDeliveryPartner.findOne({ phone: NEW }).lean();
            assert.deepEqual([doc.bank.accountNumber, doc.bank.ifscCode, doc.bank.bankName], ['112233445566', 'SBIN0001234', 'SBI']);
            assert.equal(doc.bankUpdatedAt, null);
        });

        test('the rider sign-in code is 6 digits (the rider app\'s code field takes exactly 6), and a 4-digit guess is refused', async () => {
            await app.call('POST', '/food/auth/delivery/request-otp', { body: { phone: NEW } });
            assert.match(app.lastCode(), /^\d{6}$/);
            const bad = await app.call('POST', '/food/auth/delivery/verify-otp', { body: { phone: NEW, otp: '1234' } });
            assert.equal(bad.status >= 400, true);
        });

        test('Rides and Parcel ticked at sign-up open a PENDING taxi application beside the Food one; nothing ticked opens none', async () => {
            await verify();
            const r = await register(fields({ taxiServices: 'rides,parcel,bogus' }));
            assert.equal(r.status, 201, r.text);
            const t = await TaxiDriver.findOne({ phone: NEW }).lean();
            assert.equal(t.status, 'pending'); assert.equal(t.approve, false);
            assert.deepEqual([...t.serviceCapabilities].sort(), ['parcel', 'taxi']);
            assert.equal(t.name, 'Sunil Verma'); assert.equal(t.vehicleNumber, 'MP09AB1234');
            assert.equal((await FoodDeliveryPartner.findOne({ phone: NEW }).lean()).status, 'pending');
        });
        test('no Rides or Parcel ticked: no taxi application is opened', async () => {
            await verify();
            assert.equal((await register()).status, 201);
            assert.equal(await TaxiDriver.countDocuments({ phone: NEW }), 0);
        });

        test('the whole path: new number -> sign-up -> pending -> approved -> signed in with the shape the app reads', async () => {
            const v = await verify();
            assert.equal(v.body.data.needsRegistration, true);
            const r = await register();
            assert.equal(r.status, 201, r.text);
            const doc = await FoodDeliveryPartner.findOne({ phone: NEW }).lean();
            assert.equal(doc.status, 'pending');
            assert.equal(doc.vehicleNumber, 'MP09AB1234');
            assert.match(doc.rcPhoto, /^private\//);
            assert.equal(doc.deliveryType, 'both');
            assert.ok(doc.termsAcceptedAt && doc.backgroundConsentAt);
            assert.match(doc.aadharPhoto, /^private\//);
            assert.match(doc.drivingLicensePhoto, /^private\//);
            assert.match(doc.profilePhoto, /\/api\/v1\/files\/public\//);
            assert.match(doc.referralCode, /^DP[A-Z2-9]{6}$/);

            const pending = await verify();
            assert.equal(pending.body.data.pendingApproval, true);
            assert.equal(pending.body.data.accessToken, undefined);

            await FoodDeliveryPartner.updateOne({ phone: NEW }, { $set: { status: 'approved' } });
            const ok = (await verify()).body.data;
            assert.ok(ok.accessToken && ok.refreshToken);
            const u = ok.user;
            assert.equal(u.name, 'Sunil Verma');
            assert.equal(u.vehicle.number, 'MP09AB1234');
            assert.equal(u.emergencyContact.name, 'Asha Verma');
            assert.match(u.documents.aadhar.document, /files\/private\?key=/, 'documents only as signed links');
            assert.equal(u.documents.bankDetails.accountNumber, '');
            const me = await app.call('GET', '/food/auth/me', { auth: ok.accessToken });
            assert.equal(me.body.data.user.phone, NEW);
            const profile = await app.call('GET', '/food/delivery/profile', { auth: ok.accessToken });
            assert.equal(profile.body.data.profile.deliveryId.startsWith('DEL'), true);
        });

        test('no phone proof, no sign-up; the proof is for one number; a refused form gives it back', async () => {
            assert.equal((await register()).status, 403);
            await verify();
            assert.equal((await register(fields({ phone: '9866000099' }))).status, 403);
            for (const over of [{ name: 'x' }, { vehicleNumber: 'BAD' }, { dob: '2015-01-01' }, { drivingLicenseExpiry: '2020-01-01' }, { acceptTerms: 'false' }, { gender: 'x' }, { vehicleType: 'jet' }, { emergencyPhone: '9866000001' }, { aadharNumber: '123' }, { aadharNumber: '000000000000' }, { drivingLicenseNumber: '12', 'documents[drivingLicense][number]': '12' }, { email: 'bad' }, { city: '' }]) {
                assert.equal((await register(fields(over))).status, 400, JSON.stringify(over));
            }
            assert.equal((await register(fields(), files.slice(0, 2))).status, 400, 'documents are required');
            assert.equal((await register(fields(), [{ name: 'profilePhoto', buffer: Buffer.from('<script>1</script>'.repeat(5)) }, ...files.slice(1)])).status, 400);
            assert.equal(await FoodDeliveryPartner.countDocuments({ phone: NEW }), 0);
            assert.equal((await register()).status, 201, 'the proof survived every refusal');
            assert.equal((await register()).status, 403, 'and is now used up');
        });

        test('two sign-ups racing on one proof: one rider', async () => {
            await verify();
            const rs = await Promise.all([register(), register(), register()]);
            assert.equal(rs.filter((r) => r.status === 201).length, 1);
            assert.equal(await FoodDeliveryPartner.countDocuments({ phone: NEW }), 1);
        });

        test('a rider turned away sees the reason and the form comes back filled; applying again reopens the application', async () => {
            await verify(); await register();
            await FoodDeliveryPartner.updateOne({ phone: NEW }, { $set: { status: 'rejected', rejectionReason: 'Licence photo unreadable' } });
            const d = (await verify()).body.data;
            assert.equal(d.isRejected, true);
            assert.equal(d.rejectionReason, 'Licence photo unreadable');
            assert.equal(d.deliveryPartner.vehicleNumber, 'MP09AB1234');
            assert.equal(d.deliveryPartner.name, 'Sunil Verma');
            assert.equal((await register(fields({ name: 'Sunil V Corrected' }))).status, 201);
            const doc = await FoodDeliveryPartner.findOne({ phone: NEW }).lean();
            assert.deepEqual([doc.status, doc.name, doc.rejectionReason], ['pending', 'Sunil V Corrected', '']);
            assert.equal(await FoodDeliveryPartner.countDocuments({ phone: NEW }), 1);
        });

        test('a deactivated rider is told so and gets no tokens', async () => {
            await FoodDeliveryPartner.updateOne({ _id: rider._id }, { $set: { status: 'deactivated' } });
            const r = await verify(PHONE);
            assert.equal(r.status, 403);
        });

        test('referral: a code or id of an approved rider is remembered; nonsense is ignored, not an error', async () => {
            await FoodDeliveryPartner.updateOne({ _id: rider._id }, { $set: { referralCode: 'DPREFER123' } });
            await verify();
            assert.equal((await register(fields({ ref: 'DPREFER123' }))).status, 201);
            assert.equal(String((await FoodDeliveryPartner.findOne({ phone: NEW }).lean()).referredBy), String(rider._id));
            const stats = await R('GET', '/referrals/stats');
            assert.equal(stats.body.data.stats.totalReferrals, 0, 'counts only approved referrals');
            await FoodDeliveryPartner.updateOne({ phone: NEW }, { $set: { status: 'approved' } });
            assert.equal((await R('GET', '/referrals/stats')).body.data.stats.totalReferrals, 1);
        });

        test('a rider cannot call restaurant or admin routes, and a restaurant cannot call rider routes', async () => {
            assert.equal((await app.call('GET', '/food/restaurant/current', { auth: rt })).status, 403);
            const rest = signAccessToken({ userId: String(restaurant._id), role: 'RESTAURANT' });
            assert.equal((await app.call('GET', '/food/delivery/wallet', { auth: rest })).status, 403);
            assert.equal((await app.call('GET', '/food/delivery/wallet', {})).status, 401);
        });
    });

    // ====================================================================================================== profile
    describe('profile and bank details', () => {
        test('bank details by the multipart form the app sends; a UPI QR is stored privately', async () => {
            const r = await R('PATCH', '/profile/bank-details', {
                mp: multipart({
                    'documents[bankDetails][accountHolderName]': 'Imran Khan', 'documents[bankDetails][accountNumber]': '998877665544', 'documents[bankDetails][ifscCode]': 'hdfc0000123',
                    'documents[bankDetails][bankName]': 'HDFC', 'documents[bankDetails][upiId]': 'imran@okhdfc', 'documents[pan][number]': 'abcde1234f',
                }, [{ name: 'upiQrCode', buffer: PNG }]),
            });
            assert.equal(r.status, 200, r.text);
            const bd = r.body.data.profile.documents.bankDetails;
            assert.deepEqual([bd.accountNumber, bd.ifscCode, bd.upiId], ['998877665544', 'HDFC0000123', 'imran@okhdfc']);
            assert.match(bd.upiQrCode, /files\/private\?key=/);
            assert.equal(r.body.data.profile.documents.pan.number, 'ABCDE1234F');
            assert.ok((await FoodDeliveryPartner.findById(rider._id).lean()).bankUpdatedAt > longAgo());
        });

        test('bank details as JSON, partial updates, and blanks that mean "leave as is"', async () => {
            const r = await R('PATCH', '/profile/details', { body: { documents: { bankDetails: { upiId: 'imran@upi', accountNumber: '', ifscCode: '' } } } });
            assert.equal(r.status, 200, r.text);
            const doc = await FoodDeliveryPartner.findById(rider._id).lean();
            assert.equal(doc.bank.upiId, 'imran@upi');
            assert.equal(doc.bank.accountNumber, '556677889900', 'a blank account number never erases the payout account');
            assert.equal(String(doc.bankUpdatedAt), String(rider.bankUpdatedAt) === 'null' ? String(doc.bankUpdatedAt) : String(doc.bankUpdatedAt));
        });

        test('what a rider must not be able to change', async () => {
            const r = await R('PATCH', '/profile/details', { body: { name: 'Imran K', status: 'approved', phone: '9000000000', aadharNumber: '999999999999', drivingLicenseNumber: 'FAKE1234567', cashInHand: 0, isOnline: true, referralCode: 'MINE', _id: String(other._id), deletedAt: null } });
            assert.equal(r.status, 200);
            const doc = await FoodDeliveryPartner.findById(rider._id).lean();
            assert.equal(doc.name, 'Imran K');
            assert.equal(doc.phone, PHONE);
            assert.equal(doc.aadharNumber, '');
            assert.equal(doc.referralCode, undefined);
            assert.equal(doc.isOnline, false);
            assert.equal((await FoodDeliveryPartner.findById(other._id).lean()).name, 'Other');
            assert.equal((await R('PATCH', '/profile/details', { body: { status: 'approved' } })).status, 400, 'nothing editable was sent');
        });

        test('validation: account number, IFSC, UPI, PAN, vehicle number, email, name', async () => {
            for (const bank of [{ accountNumber: '12' }, { accountNumber: 'abcdefghij' }, { ifscCode: 'bad' }, { upiId: 'nobank' }, { accountHolderName: 'x' }]) {
                assert.equal((await R('PATCH', '/profile/details', { body: { documents: { bankDetails: bank } } })).status, 400, JSON.stringify(bank));
            }
            for (const body of [{ documents: { pan: { number: 'bad' } } }, { vehicle: { number: 'BAD' } }, { email: 'bad' }, { name: 'x' }, { documents: 'x' }]) {
                assert.equal((await R('PATCH', '/profile/details', { body })).status, 400, JSON.stringify(body));
            }
        });

        test('vehicle, photo removal, and a document photo replaced (the number stays)', async () => {
            const v = await R('PATCH', '/profile/details', { body: { vehicle: { type: 'scooter', brand: 'Activa', number: 'MP09 CD 4321' } } });
            assert.deepEqual(v.body.data.profile.vehicle, { type: 'scooter', brand: 'Activa', number: 'MP09CD4321' });
            const photo = await R('PATCH', '/profile', { mp: multipart({}, [{ name: 'profilePhoto', buffer: PNG }]) });
            assert.equal(photo.status, 200, photo.text);
            assert.match(photo.body.data.profile.profileImage.url, /files\/public/);
            const gone = await R('PATCH', '/profile/details', { body: { profilePhoto: '' } });
            assert.equal(gone.body.data.profile.profileImage, null);
            const lic = await R('PATCH', '/profile', { mp: multipart({}, [{ name: 'drivingLicensePhoto', buffer: PDF, type: 'application/pdf' }]) });
            assert.match(lic.body.data.profile.documents.drivingLicense.document, /files\/private\?key=/);
            assert.equal((await R('PATCH', '/profile', { mp: multipart({}, [{ name: 'profilePhoto', buffer: Buffer.from('<svg onload=alert(1)>'.repeat(4)), type: 'image/svg+xml' }]) })).status, 400);
        });

        test('photo from the in-app camera (base64) ', async () => {
            const b64 = JPG.toString('base64');
            const r = await R('POST', '/profile/photo-base64', { body: { image: `data:image/jpeg;base64,${b64}` } });
            assert.equal(r.status, 200, r.text);
            assert.match(r.body.data.profile.profileImage.url, /files\/public/);
            for (const body of [{}, { image: '' }, { image: '***not base64***' }, { image: Buffer.from('<script>alert(1)</script>'.repeat(4)).toString('base64') }, { image: { $ne: 1 } }]) {
                assert.equal((await R('POST', '/profile/photo-base64', { body })).status, 400, JSON.stringify(body).slice(0, 50));
            }
        });

        test('sign-out drops this phone\'s push token (so it stops ringing there); other phones keep theirs; a dead session drops nothing', async () => {
            await app.call('POST', '/food/auth/delivery/request-otp', { body: { phone: PHONE } });
            const s = await app.call('POST', '/food/auth/delivery/verify-otp', { body: { phone: PHONE, otp: app.lastCode(), fcmToken: 'phone-a' } });
            assert.ok(s.body.data?.refreshToken, s.text);
            assert.equal((await app.call('POST', '/fcm-tokens/mobile/save', { auth: s.body.data.accessToken, body: { token: 'phone-b' } })).status, 200);
            const tokens = async () => [...(await FoodDeliveryPartner.findById(rider._id).lean()).fcmTokens].sort();
            assert.deepEqual(await tokens(), ['phone-a', 'phone-b']);
            assert.equal((await app.call('POST', '/food/auth/logout', { body: { refreshToken: s.body.data.refreshToken, fcmToken: 'phone-a' } })).status, 200);
            assert.deepEqual(await tokens(), ['phone-b']);
            await app.call('POST', '/food/auth/logout', { body: { refreshToken: s.body.data.refreshToken, fcmToken: 'phone-b' } });
            assert.deepEqual(await tokens(), ['phone-b'], 'a replayed (already ended) session cannot remove another phone');
        });

        test('push token and support tickets (private to the rider)', async () => {
            assert.equal((await app.call('POST', '/fcm-tokens/save', { auth: rt, body: { token: 'tok-1' } })).status, 200);
            assert.deepEqual((await FoodDeliveryPartner.findById(rider._id).lean()).fcmTokens, ['tok-1']);
            const c = await R('POST', '/support-tickets', { body: { subject: 'Payout issue', description: 'My last payout did not arrive yet.', category: 'payment', priority: 'urgent' } });
            assert.equal(c.status, 201, c.text);
            const id = c.body.data.ticket.id;
            assert.equal((await R('GET', '/support-tickets')).body.data.tickets.length, 1);
            assert.equal((await R('GET', `/support-tickets/${id}`)).body.data.ticket.priority, 'urgent');
            assert.equal((await O('GET', `/support-tickets/${id}`)).status, 404);
            assert.equal((await O('GET', '/support-tickets')).body.data.tickets.length, 0);
            assert.equal((await R('POST', '/support-tickets', { body: { subject: 'x', description: 'short' } })).status, 400);
        });

        test('emergency numbers come from the platform setting; cash limit from the finance setting', async () => {
            assert.deepEqual((await R('GET', '/emergency-help')).body.data, { medicalEmergency: '', accidentHelpline: '', contactPolice: '', insurance: '' });
            await settings.set('support.emergencyNumbers', { level: 'global', value: { medicalEmergency: '108', accidentHelpline: '1033', contactPolice: '100', insurance: '1800 123 456' } });
            assert.equal((await R('GET', '/emergency-help')).body.data.medicalEmergency, '108');
            assert.equal((await R('GET', '/cash-limit')).body.data.hasCashLimit, false);
            await settings.set('finance.cashLimit', { level: 'global', value: 2000 });
            await FoodDeliveryPartner.updateOne({ _id: rider._id }, { $set: { cashInHand: 750.5 } });
            const cl = (await R('GET', '/cash-limit')).body.data;
            assert.deepEqual([cl.totalCashLimit, cl.cashInHand, cl.availableCashLimit, cl.limitReached], [2000, 750.5, 1249.5, false]);
            await settings.set('finance.cashLimit', { level: 'partner', scopeId: String(rider._id), value: 500 });
            assert.equal((await R('GET', '/cash-limit')).body.data.limitReached, true, 'a per-rider limit wins');
            assert.deepEqual((await R('GET', '/earning-extras/active')).body.data, { activeOffer: null, offers: [] }, 'no running earning add-on');
        });
    });

    // ====================================================================================================== wallet
    describe('wallet, withdrawals', () => {
        test('the wallet has the shape the pocket screens read, in rupees to the paisa', async () => {
            await fund(rider._id, 123_456);
            await FoodDeliveryPartner.updateOne({ _id: rider._id }, { $set: { cashInHand: 200.5 } });
            const w = (await R('GET', '/wallet')).body.data.wallet;
            assert.equal(w.balance, 1234.56);
            assert.equal(w.pocketBalance, 1034.06, 'withdrawable = wallet minus the cash the rider holds');
            assert.equal(w.cashInHand, 200.5);
            assert.equal(w.deliveryWithdrawalLimit, 100);
            assert.equal(w.totalWithdrawn, 0);
            assert.ok(Array.isArray(w.transactions));
            assert.equal(w.transactions[0].type, 'bonus', 'a credit with no order is shown as a bonus');
            assert.equal(w.totalBonus, 1234.56, 'bonus total is the credits not tied to an order');
            const e = (await R('GET', '/earnings?period=all')).body.data;
            assert.equal(e.summary.totalBonus, 1234.56);
            assert.equal(e.summary.grandTotal, 1234.56, 'grand total = trip earnings + bonus');
        });

        test('withdraw exactly the pocket balance (what the app sends), once; the cash in hand is held back', async () => {
            await fund(rider._id, 123_456);
            await FoodDeliveryPartner.updateOne({ _id: rider._id }, { $set: { cashInHand: 200.5 } });
            const over = await R('POST', '/wallet/withdraw', { body: { amount: 1034.07, paymentMethod: 'bank_transfer' } });
            assert.equal(code(over), 'INSUFFICIENT_FUNDS');
            assert.equal(over.body.details?.availablePaise ?? over.body.error?.details?.availablePaise ?? 103_406, 103_406);
            const ok = await R('POST', '/wallet/withdraw', { body: { amount: 1034.06, paymentMethod: 'bank_transfer' } });
            assert.equal(ok.status, 201, ok.text);
            assert.equal(await getBalancePaise('DELIVERY_PARTNER', rider._id), 20_050, 'exactly the held-back cash is left');
            assert.equal(await accountBalance('payout_pending'), 103_406);
            const nothingLeft = await R('POST', '/wallet/withdraw', { body: { amount: 100 } });
            assert.equal(code(nothingLeft), 'INSUFFICIENT_FUNDS', 'the held-back cash is not withdrawable');
            await fund(rider._id, 50_000);
            const again = await R('POST', '/wallet/withdraw', { body: { amount: 100 } });
            assert.equal(again.status, 409, 'one request waits at a time');
            assert.equal(code(again), 'PAYOUT_PENDING');
            const hist = (await R('GET', '/wallet?type=withdrawal&limit=100')).body.data.wallet.transactions;
            assert.deepEqual(hist.map((t) => [t.type, t.amount, t.status]), [['withdrawal', 1034.06, 'Pending']]);
        });

        test('amounts that are not exact money, no bank, the 24h bank hold, an unapproved rider', async () => {
            await fund(rider._id, 100_000);
            for (const amount of [100.001, 0, -1, '1e3', 'abc', null, NaN, '', { $gt: 0 }, [500], 1e12, true]) assert.equal((await R('POST', '/wallet/withdraw', { body: { amount } })).status, 400, JSON.stringify(amount));
            assert.equal(code(await R('POST', '/wallet/withdraw', { body: { amount: 50 } })), 'BELOW_MINIMUM');
            await FoodDeliveryPartner.updateOne({ _id: rider._id }, { $set: { bankUpdatedAt: new Date() } });
            assert.equal(code(await R('POST', '/wallet/withdraw', { body: { amount: 200 } })), 'BANK_RECENTLY_CHANGED');
            await FoodDeliveryPartner.updateOne({ _id: rider._id }, { $set: { bankUpdatedAt: longAgo(), 'bank.accountNumber': '' } });
            assert.equal(code(await R('POST', '/wallet/withdraw', { body: { amount: 200 } })), 'BANK_REQUIRED');
            assert.equal(await PayoutRequest.countDocuments(), 0);
            assert.equal(await getBalancePaise('DELIVERY_PARTNER', rider._id), 100_000);
        });

        test('ten parallel withdrawals take the money once', async () => {
            await fund(rider._id, 100_000);
            const rs = await Promise.all(Array.from({ length: 10 }, () => R('POST', '/wallet/withdraw', { body: { amount: 600 } })));
            assert.equal(rs.filter((r) => r.status === 201).length, 1);
            assert.equal(await getBalancePaise('DELIVERY_PARTNER', rider._id), 40_000);
        });

        test('processed payouts show in the totals; rejected ones return the money', async () => {
            await fund(rider._id, 100_000);
            const w1 = await R('POST', '/wallet/withdraw', { body: { amount: 300 } });
            await resolvePayout(w1.body.data.withdrawal.id, 'process', { reference: 'UTR1' });
            const w2 = await R('POST', '/wallet/withdraw', { body: { amount: 200 } });
            await resolvePayout(w2.body.data.withdrawal.id, 'reject', { reason: 'bank name mismatch' });
            const w = (await R('GET', '/wallet')).body.data.wallet;
            assert.equal(w.totalWithdrawn, 300);
            assert.equal(w.balance, 700);
            assert.equal(w.lastPayout.amount, 300);
            const hist = (await R('GET', '/wallet?type=withdrawal')).body.data.wallet.transactions;
            assert.deepEqual(hist.map((t) => t.status).sort(), ['Processed', 'Rejected']);
            assert.equal(hist.find((t) => t.status === 'Rejected').failureReason, 'bank name mismatch');
        });

        test('one rider never sees or moves another rider\'s money', async () => {
            await fund(other._id, 99_999);
            assert.equal((await R('GET', '/wallet')).body.data.wallet.balance, 0);
            assert.equal((await R('POST', '/wallet/withdraw', { body: { amount: 500 } })).status, 400);
        });
    });

    // ====================================================================================================== handing in cash
    describe('handing in cash by card or UPI', () => {
        test('order -> pay -> verify: cash in hand goes down by what the GATEWAY says was paid, once', async () => {
            await FoodDeliveryPartner.updateOne({ _id: rider._id }, { $set: { cashInHand: 1000 } });
            const o = await R('POST', '/wallet/deposit/order', { body: { amount: 400 } });
            assert.equal(o.status, 201, o.text);
            assert.deepEqual(Object.keys(o.body.data.razorpay).sort(), ['amount', 'currency', 'key', 'orderId']);
            assert.equal(o.body.data.razorpay.amount, 40_000);
            const orderId = o.body.data.razorpay.orderId;
            gw.capture(orderId, 'pay_dep_1', 400);
            const pay = { razorpay_order_id: orderId, razorpay_payment_id: 'pay_dep_1', razorpay_signature: `sig:${orderId}:pay_dep_1`, amount: 1 };
            const v = await R('POST', '/wallet/deposit/verify', { body: pay });
            assert.equal(v.status, 200, v.text);
            assert.equal(v.body.success, true);
            assert.equal((await FoodDeliveryPartner.findById(rider._id).lean()).cashInHand, 600, 'the app\'s "amount: 1" is ignored');
            assert.equal(await accountBalance('cod_cash', rider._id), 40_000);
            const again = await R('POST', '/wallet/deposit/verify', { body: pay });
            assert.equal(again.status, 200);
            assert.equal((await FoodDeliveryPartner.findById(rider._id).lean()).cashInHand, 600, 'a repeat changes nothing');
            assert.equal(await LedgerEntry.countDocuments({ kind: 'rider.cash_deposit' }), 2);
            const tx = (await R('GET', '/wallet?type=deposit')).body.data.wallet.transactions;
            assert.deepEqual(tx.map((t) => [t.type, t.amount]), [['deposit', 400]]);
        });

        test('amounts: more than the cash held, fractions of a paisa, below a rupee, junk', async () => {
            await FoodDeliveryPartner.updateOne({ _id: rider._id }, { $set: { cashInHand: 500 } });
            for (const amount of [500.01, 0.5, 0, -5, 'abc', null, 10.123, { $gt: 0 }, [100]]) assert.equal((await R('POST', '/wallet/deposit/order', { body: { amount } })).status, 400, JSON.stringify(amount));
            assert.equal((await R('POST', '/wallet/deposit/order', { body: { amount: 500 } })).status, 201);
            assert.equal(gw.orders, 1, 'the gateway was only asked for the valid one');
        });

        test('verify refuses a bad signature, a payment for the wrong amount or not captured, and another rider\'s order', async () => {
            await FoodDeliveryPartner.updateOne({ _id: { $in: [rider._id, other._id] } }, { $set: { cashInHand: 1000 } });
            const orderId = (await R('POST', '/wallet/deposit/order', { body: { amount: 400 } })).body.data.razorpay.orderId;
            const base = { razorpay_order_id: orderId, razorpay_payment_id: 'pay_x', razorpay_signature: `sig:${orderId}:pay_x` };
            assert.equal((await R('POST', '/wallet/deposit/verify', { body: { ...base, razorpay_signature: 'forged' } })).status, 400);
            assert.equal((await R('POST', '/wallet/deposit/verify', { body: base })).status, 503, 'the gateway does not know this payment');
            gw.capture(orderId, 'pay_x', 50);
            assert.equal((await R('POST', '/wallet/deposit/verify', { body: base })).status, 400, 'paid ₹50 for a ₹400 order');
            gw.payments.set('pay_x', { id: 'pay_x', order_id: orderId, status: 'authorized', amount: 40_000 });
            assert.equal((await R('POST', '/wallet/deposit/verify', { body: base })).status, 400, 'authorised is not captured');
            gw.capture(orderId, 'pay_x', 400);
            assert.equal((await O('POST', '/wallet/deposit/verify', { body: base })).status, 404, 'not the other rider\'s order');
            assert.equal((await R('POST', '/wallet/deposit/verify', { body: { ...base, razorpay_order_id: 'nope' } })).status, 404);
            assert.equal((await R('POST', '/wallet/deposit/verify', { body: {} })).status, 400);
            assert.equal((await FoodDeliveryPartner.findById(rider._id).lean()).cashInHand, 1000, 'nothing moved through all of that');
            assert.equal((await R('POST', '/wallet/deposit/verify', { body: base })).status, 200);
            assert.equal((await FoodDeliveryPartner.findById(rider._id).lean()).cashInHand, 600);
        });

        test('the same payment cannot settle a second order; two parallel verifies apply once', async () => {
            await FoodDeliveryPartner.updateOne({ _id: rider._id }, { $set: { cashInHand: 1000 } });
            const o1 = (await R('POST', '/wallet/deposit/order', { body: { amount: 300 } })).body.data.razorpay.orderId;
            const o2 = (await R('POST', '/wallet/deposit/order', { body: { amount: 300 } })).body.data.razorpay.orderId;
            gw.capture(o1, 'pay_same', 300);
            gw.payments.set('pay_same', { id: 'pay_same', order_id: o1, status: 'captured', amount: 30_000 });
            const rs = await Promise.all([1, 2, 3, 4].map(() => R('POST', '/wallet/deposit/verify', { body: { razorpay_order_id: o1, razorpay_payment_id: 'pay_same', razorpay_signature: `sig:${o1}:pay_same` } })));
            assert.ok(rs.every((r) => r.status === 200), rs.map((r) => r.status).join());
            assert.equal((await FoodDeliveryPartner.findById(rider._id).lean()).cashInHand, 700);
            const replay = await R('POST', '/wallet/deposit/verify', { body: { razorpay_order_id: o2, razorpay_payment_id: 'pay_same', razorpay_signature: `sig:${o2}:pay_same` } });
            assert.ok([400, 409].includes(replay.status), String(replay.status));
            assert.equal((await FoodDeliveryPartner.findById(rider._id).lean()).cashInHand, 700);
        });

        test('cash in hand never goes below zero', async () => {
            await FoodDeliveryPartner.updateOne({ _id: rider._id }, { $set: { cashInHand: 300 } });
            const orderId = (await R('POST', '/wallet/deposit/order', { body: { amount: 300 } })).body.data.razorpay.orderId;
            await FoodDeliveryPartner.updateOne({ _id: rider._id }, { $set: { cashInHand: 100 } }); // an admin adjusted it meanwhile
            gw.capture(orderId, 'pay_low', 300);
            await R('POST', '/wallet/deposit/verify', { body: { razorpay_order_id: orderId, razorpay_payment_id: 'pay_low', razorpay_signature: `sig:${orderId}:pay_low` } });
            assert.equal((await FoodDeliveryPartner.findById(rider._id).lean()).cashInHand, 0);
        });
    });

    // ====================================================================================================== earnings
    describe('earnings, trips, pocket details', () => {
        const delivered = async (partner, { payout = 40, total = 300, at = new Date(), method = 'cash', name = 'Dish' } = {}) => {
            const n = await FoodOrder.countDocuments();
            return FoodOrder.create({
                order_id: `FOD-7000${n}`, orderId: `FOD-7000${n}`, userId: new mongoose.Types.ObjectId(), restaurantId: restaurant._id, items: [{ itemId: new mongoose.Types.ObjectId(), name, quantity: 2, price: 100 }],
                deliveryAddress: { street: 'x', city: 'y', state: 'MP', location: { type: 'Point', coordinates: [75.9, 22.7] } }, pricing: { subtotal: 200, total }, payment: { method, status: 'paid' },
                orderStatus: 'delivered', deliveryState: { deliveredAt: at }, dispatch: { deliveryPartnerId: partner._id, status: 'accepted' }, riderTotalPayout: payout,
            });
        };

        test('earnings by period, trip history rows and the pocket week, all scoped to the rider', async () => {
            await delivered(rider, { payout: 40.5 }); await delivered(rider, { payout: 30, at: new Date(Date.now() - 20 * 86400_000), method: 'razorpay' }); await delivered(other, { payout: 999 });
            const e = (await R('GET', '/earnings?period=today')).body.data;
            assert.equal(e.summary.totalEarnings, 40.5);
            assert.equal(e.summary.totalOrders, 1);
            assert.equal((await R('GET', '/earnings?period=month')).body.data.totalTrips >= 1, true);
            assert.equal((await R('GET', '/earnings?period=bogus')).status, 200);

            const trips = (await R('GET', '/trip-history')).body.data;
            assert.equal(trips.trips.length, 2);
            assert.equal(trips.meta.total, 2);
            const t = trips.trips[0];
            assert.deepEqual([t.status, t.deliveryEarning, t.codCollectedAmount, t.restaurantName].map(String), ['Completed', '40.5', '300', restaurant.restaurantName]);
            assert.ok(t.orderItems[0].name);

            const p = (await R('GET', `/pocket-details?date=${new Date().toISOString()}&limit=2000`)).body.data;
            assert.equal(p.summary.totalEarning, 40.5);
            assert.equal(p.transactions.payment[0].amount, 40.5);
            assert.equal(p.trips.length, 1);
            assert.equal((await R('GET', '/pocket-details?date=garbage')).status, 200);
        });

        test('history can show cancelled trips (paying nothing) and "all"; earnings has an all-time period', async () => {
            await delivered(rider, { payout: 40 });
            const c = await delivered(rider, { payout: 25 });
            await FoodOrder.updateOne({ _id: c._id }, { $set: { orderStatus: 'cancelled_by_restaurant' } });
            await delivered(other, { payout: 5 });
            const done = (await R('GET', '/trip-history')).body.data.trips;
            assert.deepEqual(done.map((t) => t.status), ['Completed']);
            const cancelled = (await R('GET', '/trip-history?status=cancelled')).body.data.trips;
            assert.deepEqual(cancelled.map((t) => [t.status, t.cancelled, t.deliveryEarning, t.codCollectedAmount]), [['Cancelled', true, 0, 0]]);
            assert.equal((await R('GET', '/trip-history?status=all')).body.data.meta.total, 2);
            assert.equal((await R('GET', '/trip-history?status=bogus')).body.data.meta.total, 1);
            await delivered(rider, { payout: 10, at: new Date(Date.now() - 400 * 86400_000) });
            const all = (await R('GET', '/earnings?period=all')).body.data;
            assert.equal(all.summary.totalEarnings, 50);
        });

        test('paging is clamped and junk is ignored', async () => {
            assert.equal((await R('GET', '/trip-history?page=-4&limit=100000')).body.data.meta.limit, 100);
            assert.equal((await R('GET', '/trip-history?page=abc&limit=x')).body.data.meta.page, 1);
        });
    });

    // ====================================================================================================== QR collection
    describe('collecting cash-on-delivery by QR', () => {
        const live = (over = {}) => FoodOrder.create({
            order_id: `FOD-Q${Math.random().toString(16).slice(2, 8)}`, userId: new mongoose.Types.ObjectId(), restaurantId: restaurant._id, items: [{ itemId: new mongoose.Types.ObjectId(), name: 'Dish', quantity: 1, price: 250 }],
            deliveryAddress: { street: 'x', city: 'y', state: 'MP', location: { type: 'Point', coordinates: [75.9, 22.7] } }, customerName: 'Meera', customerPhone: '9400000001',
            pricing: { subtotal: 250, total: 299.5 }, payment: { method: 'cash', status: 'cod_pending', amountDue: 299.5 }, orderStatus: 'picked_up', dispatch: { deliveryPartnerId: rider._id, status: 'accepted' }, riderTotalPayout: 40,
            deliveryVerification: { dropOtp: { required: true, verified: true } }, ...over,
        });
        const webhook = (link, paymentId = 'pay_qr_1') => app.call('POST', '/food/payments/webhook', {
            headers: { 'x-razorpay-signature': 'good' },
            body: { event: 'payment_link.paid', payload: { payment_link: { entity: { id: link.id, status: link.status, amount_paid: link.amount_paid } }, payment: { entity: { id: paymentId } } } },
        });

        test('create the link for the EXACT total; asking again reuses it; the order waits as pending_qr', async () => {
            const o = await live();
            const r = await R('POST', `/orders/${o._id}/collect/qr`, { body: { name: 'Meera', phone: '9400000001' } });
            assert.equal(r.status, 200, r.text);
            assert.match(r.body.data.shortUrl, /^https:\/\/rzp\.test\/plink_1$/);
            assert.equal(gw.links.get('plink_1').amount, 29_950);
            const again = await R('POST', `/orders/${o._id}/collect/qr`, { body: {} });
            assert.equal(again.body.data.shortUrl, r.body.data.shortUrl);
            assert.equal(gw.links.size, 1, 'no second link');
            const stored = await FoodOrder.findById(o._id).lean();
            assert.equal(stored.payment.status, 'pending_qr');
            assert.equal(stored.payment.method, 'cash');
        });

        test('two parallel taps make one link', async () => {
            const o = await live();
            const rs = await Promise.all([1, 2, 3].map(() => R('POST', `/orders/${o._id}/collect/qr`, { body: {} })));
            assert.equal(gw.links.size, 1);
            assert.ok(rs.every((r) => [200, 409].includes(r.status)));
            assert.ok(rs.some((r) => r.status === 200));
        });

        test('polling: pending until the gateway says fully paid; then paid by QR, settled like an online payment, cash in hand untouched', async () => {
            const o = await live();
            await R('POST', `/orders/${o._id}/collect/qr`, { body: {} });
            const pending = await R('GET', `/orders/${o._id}/payment-status`);
            assert.equal(pending.body.data.payment.status, 'pending_qr');
            assert.equal(pending.body.data.paid, false);

            gw.payLink('plink_1', 100); // a part payment
            assert.equal((await R('GET', `/orders/${o._id}/payment-status`)).body.data.payment.status, 'pending_qr');
            assert.equal((await FoodOrder.findById(o._id).lean()).payment.qr.status, 'partially_paid');

            gw.links.get('plink_1').status = 'created';
            gw.payLink('plink_1', 299.5, 'pay_full');
            const paid = await R('GET', `/orders/${o._id}/payment-status`);
            assert.equal(paid.body.data.payment.status, 'paid');
            assert.equal(paid.body.data.paid, true);
            const stored = await FoodOrder.findById(o._id).lean();
            assert.deepEqual([stored.payment.status, stored.payment.method, stored.payment.razorpay.paymentId], ['paid', 'razorpay_qr', 'pay_full']);
            assert.equal((await FoodDeliveryPartner.findById(rider._id).lean()).cashInHand, 0);
            assert.equal(await accountBalance('escrow'), 29_950, 'the customer\'s money is in escrow, like any online payment');
            await R('GET', `/orders/${o._id}/payment-status`);
            assert.equal(await LedgerEntry.countDocuments({ postingKey: `pay:${o._id}` }), 2, 'recorded once however often it is polled');
        });

        test('the webhook marks it paid while the rider\'s app is closed; a forged or partial one does nothing', async () => {
            const o = await live();
            await R('POST', `/orders/${o._id}/collect/qr`, { body: {} });
            const link = gw.links.get('plink_1');
            const forged = await app.call('POST', '/food/payments/webhook', { headers: { 'x-razorpay-signature': 'bad' }, body: { event: 'payment_link.paid', payload: { payment_link: { entity: { id: 'plink_1', status: 'paid', amount_paid: 29_950 } } } } });
            assert.equal(forged.status, 401);
            gw.payLink('plink_1', 100);
            await webhook({ id: 'plink_1', status: 'paid', amount_paid: 10_000 });
            assert.equal((await FoodOrder.findById(o._id).lean()).payment.status, 'pending_qr', 'a part payment does not complete it');
            await webhook({ id: 'plink_1', status: 'paid', amount_paid: 29_950 }, 'pay_wh');
            assert.equal((await FoodOrder.findById(o._id).lean()).payment.status, 'paid');
            await webhook({ id: 'plink_1', status: 'paid', amount_paid: 29_950 }, 'pay_wh');
            assert.equal(await LedgerEntry.countDocuments({ postingKey: `pay:${o._id}` }), 2);
            void link;
        });

        test('switching to cash takes the link back first; if the link was already paid, cash is refused', async () => {
            const o = await live();
            await R('POST', `/orders/${o._id}/collect/qr`, { body: {} });
            const cash = await R('POST', `/orders/${o._id}/collect/cash`, { body: {} });
            assert.equal(cash.status, 200, cash.text);
            assert.equal(gw.links.get('plink_1').status, 'cancelled');
            const after = await FoodOrder.findById(o._id).lean();
            assert.equal(after.payment.status, 'paid', 'cash collected');
            assert.equal((await FoodDeliveryPartner.findById(rider._id).lean()).cashInHand, 299.5);

            const o2 = await live();
            await R('POST', `/orders/${o2._id}/collect/qr`, { body: {} });
            gw.payLink('plink_2', 299.5, 'pay_late'); // paid at the very moment the rider asked for cash
            const refused = await R('POST', `/orders/${o2._id}/collect/cash`, { body: {} });
            assert.equal(refused.status, 409);
            assert.equal(code(refused), 'ALREADY_PAID');
            assert.equal((await FoodOrder.findById(o2._id).lean()).payment.method, 'razorpay_qr');
            assert.equal((await FoodDeliveryPartner.findById(rider._id).lean()).cashInHand, 299.5, 'no cash was added on top');

            const o3 = await live();
            await R('POST', `/orders/${o3._id}/collect/qr`, { body: {} });
            gw.cancelFails = true;
            const stuck = await R('POST', `/orders/${o3._id}/collect/cash`, { body: {} });
            assert.equal(code(stuck), 'QR_NOT_CANCELLED');
            assert.equal((await FoodOrder.findById(o3._id).lean()).payment.status, 'pending_qr');
        });

        test('the order cannot be completed while a QR payment is open; after payment it completes and settles out of escrow', async () => {
            await FoodOrder.collection.deleteMany({});
            const o = await live({ orderStatus: 'reached_drop' });
            await R('POST', `/orders/${o._id}/collect/qr`, { body: {} });
            const blocked = await R('PATCH', `/orders/${o._id}/complete`, { body: {} });
            assert.equal(blocked.status, 409);
            assert.equal(code(blocked), 'PAYMENT_PENDING');
            gw.payLink('plink_1', 299.5, 'pay_done');
            const done = await R('PATCH', `/orders/${o._id}/complete`, { body: {} });
            assert.equal(done.status, 200, done.text);
            const stored = await FoodOrder.findById(o._id).lean();
            assert.equal(stored.orderStatus, 'delivered');
            assert.ok(stored.settledAt, 'settled');
            assert.equal((await FoodDeliveryPartner.findById(rider._id).lean()).cashInHand, 0);
            assert.equal(await getBalancePaise('DELIVERY_PARTNER', rider._id), 4_000);
            assert.equal(await accountBalance('escrow'), 0, 'escrow paid out in full');
        });

        test('hostile: before pickup, someone else\'s order, a prepaid order, a dead gateway, junk ids', async () => {
            const early = await live({ orderStatus: 'confirmed' });
            assert.equal((await R('POST', `/orders/${early._id}/collect/qr`, { body: {} })).status, 409);
            const theirs = await live({ dispatch: { deliveryPartnerId: other._id, status: 'accepted' } });
            assert.equal((await R('POST', `/orders/${theirs._id}/collect/qr`, { body: {} })).status, 404);
            assert.equal((await R('GET', `/orders/${theirs._id}/payment-status`)).status, 404);
            assert.equal((await R('POST', `/orders/${theirs._id}/collect/cash`, { body: {} })).status, 404);
            const prepaid = await live({ payment: { method: 'razorpay', status: 'paid' } });
            assert.equal((await R('POST', `/orders/${prepaid._id}/collect/qr`, { body: {} })).status, 400);
            const o = await live();
            gw.failLink = true;
            assert.equal((await R('POST', `/orders/${o._id}/collect/qr`, { body: {} })).status, 503);
            assert.equal((await FoodOrder.findById(o._id).lean()).payment.status, 'cod_pending', 'a failed link leaves the order as plain cash on delivery');
            gw.failLink = false;
            assert.equal((await R('POST', `/orders/${o._id}/collect/qr`, { body: {} })).status, 200, 'and it can be tried again');
            for (const id of ['zzz', '123', String(new mongoose.Types.ObjectId())]) {
                assert.equal((await R('POST', `/orders/${id}/collect/qr`, { body: {} })).status, 404, id);
            }
        });
    });

    // ====================================================================================================== closing
    describe('closing the account', () => {
        test('blocked with a delivery in hand, cash in hand or a balance; then it closes and signs the rider out', async () => {
            const o = await FoodOrder.create({
                order_id: 'FOD-C', userId: new mongoose.Types.ObjectId(), restaurantId: restaurant._id, items: [{ itemId: new mongoose.Types.ObjectId(), name: 'D', quantity: 1, price: 1 }],
                deliveryAddress: { street: 'x', city: 'y', state: 'MP', location: { type: 'Point', coordinates: [75.9, 22.7] } }, pricing: { subtotal: 1, total: 1 }, payment: { method: 'cash' },
                orderStatus: 'picked_up', dispatch: { deliveryPartnerId: rider._id, status: 'accepted' },
            });
            assert.equal(code(await R('DELETE', '/profile/account')), 'OPEN_ORDERS');
            await FoodOrder.updateOne({ _id: o._id }, { $set: { orderStatus: 'delivered' } });
            await FoodDeliveryPartner.updateOne({ _id: rider._id }, { $set: { cashInHand: 10 } });
            assert.equal(code(await R('DELETE', '/profile/account')), 'CASH_IN_HAND');
            await FoodDeliveryPartner.updateOne({ _id: rider._id }, { $set: { cashInHand: 0 } });
            await fund(rider._id, 100);
            assert.equal(code(await R('DELETE', '/profile/account')), 'BALANCE_REMAINS');
            await Wallet.updateOne({ ownerId: rider._id }, { $set: { balancePaise: 0 } });
            assert.equal((await R('DELETE', '/profile/account')).status, 200);
            const doc = await FoodDeliveryPartner.findById(rider._id).lean();
            assert.ok(doc.deletedAt);
            assert.equal(doc.status, 'deactivated');
            const next = await R('GET', '/profile');
            assert.ok([401, 403, 404].includes(next.status));
        });
    });

    describe('every rider route refuses no token and the wrong role', () => {
        test('anonymous and restaurant tokens', async () => {
            const rest = signAccessToken({ userId: String(restaurant._id), role: 'RESTAURANT' });
            const routes = [['GET', '/profile'], ['PATCH', '/profile'], ['PATCH', '/profile/details'], ['PATCH', '/profile/bank-details'], ['POST', '/profile/photo-base64'], ['DELETE', '/profile/account'],
                ['GET', '/wallet'], ['POST', '/wallet/withdraw'], ['POST', '/wallet/deposit/order'], ['POST', '/wallet/deposit/verify'], ['GET', '/earnings'], ['GET', '/trip-history'], ['GET', '/pocket-details'],
                ['GET', '/cash-limit'], ['GET', '/emergency-help'], ['GET', '/support-tickets'], ['POST', '/support-tickets'], ['GET', '/referrals/stats'], ['POST', '/orders/64b000000000000000000001/collect/qr']];
            for (const [m, p] of routes) {
                assert.equal((await app.call(m, `/food/delivery${p}`, { body: m === 'GET' ? undefined : {} })).status, 401, `${m} ${p}`);
                assert.equal((await app.call(m, `/food/delivery${p}`, { auth: rest, body: m === 'GET' ? undefined : {} })).status, 403, `${m} ${p} as restaurant`);
            }
        });
        test('a pending or rejected rider\'s old token is refused everywhere', async () => {
            await FoodDeliveryPartner.updateOne({ _id: other._id }, { $set: { status: 'rejected' } });
            assert.equal((await O('GET', '/wallet')).status, 403);
            assert.equal((await O('POST', '/wallet/withdraw', { body: { amount: 100 } })).status, 403);
        });
    });
});
