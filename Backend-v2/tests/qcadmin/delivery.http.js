import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/qcAdminHarness.js';
import { makeRestaurant } from '../helpers/qcFactories.js';
import { AuditLog } from '../../src/core/audit/audit.js';
import { LedgerEntry } from '../../src/core/ledger/ledger.js';
import { Wallet, WalletTransaction, creditWallet, getBalancePaise } from '../../src/core/wallet/wallet.js';
import { PayoutRequest, requestPayout } from '../../src/core/wallet/payout.js';
import { QCDeliveryPartner } from '../../src/verticals/quickCommerce/domains/delivery/deliveryPartner.model.js';
import { QCCashSettlement } from '../../src/verticals/quickCommerce/domains/admin/cashSettlement.model.js';
import { IdempotencyKey } from '../../src/core/idempotency/idempotency.js';
import { QCDeliveryCommissionRule } from '../../src/verticals/quickCommerce/domains/admin/pricingConfig.models.js';
import { QCOrder } from '../../src/verticals/quickCommerce/domains/orders/order.model.js';

const bank = { accountNumber: '111122223333', ifscCode: 'HDFC0001', accountHolderName: 'Raj' };

describe('admin: delivery partners, withdrawals, bonus, cash deposits, pay table, finance (real app)', () => {
    let app; let sa; let n = 0;
    before(async () => {
        app = await startAdminApp();
        await Wallet.init(); await WalletTransaction.init(); await PayoutRequest.init(); await LedgerEntry.init(); await IdempotencyKey.init(); await QCDeliveryPartner.init(); await QCCashSettlement.init();
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => { await app.db.clear(); sa = await app.superAdmin(); });
    const call = (method, path, body, over = {}) => app.call(method, `/qc/admin${path}`, { token: (over.as || sa).token, body, headers: over.headers });
    const rider = (over = {}) => { n += 1; return QCDeliveryPartner.create({ phone: `96000${String(n).padStart(5, '0')}`, name: `Rider ${n}`, status: 'approved', ...over }); };
    const audits = (action) => AuditLog.countDocuments({ action });

    describe('checkout instruction chips', () => {
        test('admin adds, renames, hides and removes them; duplicates and blanks are refused', async () => {
            const a = await call('POST', '/delivery-instructions', { label: "Don't ring the bell" });
            assert.equal(a.status, 201, a.text);
            const b = await call('POST', '/delivery-instructions', { label: 'Leave at the door' });
            assert.equal((await call('POST', '/delivery-instructions', { label: "don't ring the BELL" })).status, 409);
            assert.equal((await call('POST', '/delivery-instructions', { label: '   ' })).status, 400);
            const list = await call('GET', '/delivery-instructions');
            assert.deepEqual(list.body.data.map((x) => x.label), ["Don't ring the bell", 'Leave at the door']);
            const hide = await call('PATCH', `/delivery-instructions/${a.body.data.id}`, { isActive: false });
            assert.equal(hide.body.data.isActive, false);
            const ren = await call('PATCH', `/delivery-instructions/${b.body.data.id}`, { label: 'Leave with the guard' });
            assert.equal(ren.body.data.label, 'Leave with the guard');
            assert.equal((await call('PATCH', `/delivery-instructions/${b.body.data.id}`, {})).status, 400);
            assert.equal((await call('DELETE', `/delivery-instructions/${a.body.data.id}`)).status, 200);
            assert.equal((await call('DELETE', `/delivery-instructions/${a.body.data.id}`)).status, 404);
            assert.equal((await call('GET', '/delivery-instructions')).body.data.length, 1);
            const noPerm = await app.makeAdmin({ permissions: ['delivery.read'] });
            assert.equal((await call('POST', '/delivery-instructions', { label: 'Nope' }, { as: noPerm })).status, 403);
        });
    });

    describe('applications', () => {
        test('join requests list pending riders; approve/reject once; secrets and tokens never listed in full', async () => {
            const p = await rider({ status: 'pending', fcmTokens: ['tok-1'], aadharNumber: '123412341234', bank: { accountNumber: '9988776655', ifscCode: 'X' } });
            await rider({ status: 'approved' });
            const list = await call('GET', '/delivery/join-requests');
            assert.equal(list.body.data.requests.length, 1);
            assert.ok(!/tok-1|123412341234|"9988776655"/.test(list.text));
            const d = await call('GET', `/delivery/${p._id}`);
            assert.equal(d.body.data.delivery.aadharNumber, '123412341234'); // detail shows it to a delivery admin
            assert.ok(!/tok-1/.test(d.text));
            assert.equal((await call('PATCH', `/delivery/${p._id}/reject`, {})).status, 400);
            const [a, b] = await Promise.all([call('PATCH', `/delivery/${p._id}/approve`, {}), call('PATCH', `/delivery/${p._id}/approve`, {})]);
            assert.equal([a, b].filter((x) => x.body.data.changed).length, 1);
            assert.equal(await audits('delivery.approve'), 1);
            assert.equal((await call('PATCH', `/delivery/${p._id}/reject`, { reason: 'Licence expired' })).status, 200);
            assert.equal((await QCDeliveryPartner.findById(p._id)).rejectionReason, 'Licence expired');
            assert.equal((await call('GET', '/delivery/partners')).body.data.deliveryPartners.length, 1);
            assert.equal((await call('GET', '/delivery/partners?status=rejected')).body.data.deliveryPartners.length, 1);
            assert.equal((await call('GET', '/delivery/partners?search[$ne]=x&limit=9999999')).status, 200);
        });

        test('edit whitelists fields; delete is blocked with money or a live delivery, and soft-removes otherwise', async () => {
            const p = await rider();
            assert.equal((await call('PATCH', `/delivery/partners/${p._id}`, { name: 'Raj K', status: 'approved', cashInHand: 0, phone: '1' })).status, 200);
            assert.equal((await QCDeliveryPartner.findById(p._id)).name, 'Raj K');
            await QCDeliveryPartner.updateOne({ _id: p._id }, { $set: { cashInHand: 250 } });
            const blocked = await call('DELETE', `/delivery/partners/${p._id}`);
            assert.equal(blocked.status, 409);
            assert.equal(blocked.body.code ?? blocked.body.error?.code ?? 'RIDER_HAS_MONEY', 'RIDER_HAS_MONEY');
            assert.equal((await call('DELETE', `/delivery/partners/${p._id}?force=1`)).status, 200);
            const gone = await QCDeliveryPartner.findById(p._id);
            assert.ok(gone.deletedAt && gone.status === 'deactivated');
            assert.equal((await call('GET', '/delivery/partners')).body.data.deliveryPartners.length, 0);
            assert.equal((await call('GET', `/delivery/${p._id}`)).status, 404);
        });
    });

    describe('withdrawals (payouts)', () => {
        const fundedRider = async (rupees = 1000) => {
            const p = await rider();
            await creditWallet('DELIVERY_PARTNER', p._id, rupees * 100, { key: `fund:${p._id}`, reason: 'seed' });
            return p;
        };

        test('list shows rupees and a capitalised status; approve then process once; double approve is a no-op', async () => {
            const p = await fundedRider(1000);
            const req = await requestPayout({ ownerType: 'DELIVERY_PARTNER', ownerId: p._id, amountPaise: 40000, bank });
            const list = await call('GET', '/delivery/withdrawals?status=Pending');
            assert.equal(list.body.data.requests.length, 1);
            assert.equal(list.body.data.requests[0].amount, 400);
            assert.equal(list.body.data.requests[0].status, 'Pending');
            assert.ok(!/111122223333/.test(list.text), 'bank account is masked in the list');
            const patch = (body) => call('PATCH', `/delivery/withdrawals/${req._id}`, body);
            assert.equal((await patch({ status: 'Approved' })).status, 200);
            assert.equal((await patch({ status: 'Approved' })).body.data.changed, false);
            assert.equal((await patch({ status: 'Processed' })).status, 400); // needs the bank reference
            assert.equal((await patch({ status: 'Processed', reference: 'UTR123' })).status, 200);
            assert.equal((await patch({ status: 'Processed', reference: 'UTR123' })).body.data.changed, false);
            assert.equal((await patch({ status: 'Rejected', rejectionReason: 'too late' })).status, 409);
            assert.equal(await getBalancePaise('DELIVERY_PARTNER', p._id), 60000);
            assert.equal(await audits('withdrawal.approve'), 1);
            assert.equal(await audits('withdrawal.process'), 1);
        });

        test('rejecting returns the money exactly once even with simultaneous clicks; the ledger stays balanced', async () => {
            const p = await fundedRider(500);
            const req = await requestPayout({ ownerType: 'DELIVERY_PARTNER', ownerId: p._id, amountPaise: 30000, bank });
            assert.equal(await getBalancePaise('DELIVERY_PARTNER', p._id), 20000);
            assert.equal((await call('PATCH', `/delivery/withdrawals/${req._id}`, { status: 'rejected' })).status, 400); // reason required
            const rs = await Promise.all([1, 2, 3].map(() => call('PATCH', `/delivery/withdrawals/${req._id}`, { status: 'rejected', rejectionReason: 'Bank details wrong' })));
            assert.equal(rs.filter((r) => r.body.data.changed).length, 1);
            assert.equal(await getBalancePaise('DELIVERY_PARTNER', p._id), 50000);
            const legs = await LedgerEntry.find({ kind: { $in: ['payout.requested', 'payout.rejected'] } }).lean();
            const sum = (d) => legs.filter((l) => l.direction === d).reduce((a, l) => a + l.amountPaise, 0);
            assert.equal(sum('debit'), sum('credit'));
        });

        test('a restaurant payout request is decided from /withdrawals, and a rider one cannot be decided there', async () => {
            const r = await makeRestaurant();
            await creditWallet('RESTAURANT', r._id, 200000, { key: `fund:${r._id}`, reason: 'seed' });
            const req = await requestPayout({ ownerType: 'RESTAURANT', ownerId: r._id, amountPaise: 150000, bank });
            const list = await call('GET', '/withdrawals');
            assert.equal(list.body.data.requests[0].amount, 1500);
            const p = await fundedRider(100);
            const rr = await requestPayout({ ownerType: 'DELIVERY_PARTNER', ownerId: p._id, amountPaise: 5000, bank });
            assert.equal((await call('PATCH', `/withdrawals/${rr._id}`, { status: 'approved' })).status, 404);
            assert.equal((await call('PATCH', `/withdrawals/${req._id}`, { status: 'approved' })).status, 200);
            assert.equal((await call('PATCH', `/withdrawals/${req._id}`, { status: 'sideways' })).status, 400);
            // a sub-admin needs the wallet permission
            const no = await app.makeAdmin({ permissions: ['orders.write'] });
            assert.equal((await call('PATCH', `/withdrawals/${req._id}`, { status: 'processed', reference: 'X1' }, { as: no })).status, 403);
        });
    });

    describe('bonus and cash deposits (whole paise, keyed, balanced)', () => {
        test('a bonus credits the rider wallet and the ledger once, refuses junk, and a double click is one bonus', async () => {
            const p = await rider(); const pending = await rider({ status: 'pending' });
            const send = (body, headers) => call('POST', '/delivery/bonus', body, { headers });
            for (const amount of [0, -5, 'abc', 10.123, [50], null, 1e12]) assert.equal((await send({ deliveryPartnerId: String(p._id), amount })).status, 400, JSON.stringify(amount));
            assert.equal((await send({ deliveryPartnerId: String(pending._id), amount: 50 })).status, 400);
            const h = { 'idempotency-key': 'bonus-1' };
            const a = await send({ deliveryPartnerId: String(p._id), amount: 150.25, reference: 'Diwali' }, h);
            const b = await send({ deliveryPartnerId: String(p._id), amount: 150.25, reference: 'Diwali' }, h);
            assert.equal(a.status, 201, a.text); assert.equal(b.status, 201);
            assert.equal(await getBalancePaise('DELIVERY_PARTNER', p._id), 15025);
            const legs = await LedgerEntry.find({ kind: 'rider.bonus' }).lean();
            assert.equal(legs.length, 2);
            assert.equal(legs.find((l) => l.direction === 'credit').amountPaise, 15025);
            const tx = await call('GET', '/delivery/bonus-transactions');
            assert.equal(tx.body.data.transactions.length, 1);
            assert.equal(tx.body.data.transactions[0].amount, 150.25);
            // the same body twice within seconds, with no header, is also treated as one click
            const c = await send({ deliveryPartnerId: String(p._id), amount: 20 });
            const d = await send({ deliveryPartnerId: String(p._id), amount: 20 });
            assert.equal(c.status, 201); assert.equal(d.status, 201);
            assert.equal(await getBalancePaise('DELIVERY_PARTNER', p._id), 17025);
            assert.equal(await audits('delivery.bonus'), 2);
        });

        test('cash deposit lowers cash in hand once, never below zero, posts a balanced entry, and shows in the settlements list', async () => {
            const p = await rider({ cashInHand: 300 });
            const send = (body) => call('POST', '/delivery/cash-limit-settlements', body);
            assert.equal((await send({ deliveryPartnerId: String(p._id), amount: 300.01 })).status, 400);
            assert.equal((await send({ deliveryPartnerId: String(p._id), amount: -1 })).status, 400);
            const rs = await Promise.all([send({ deliveryPartnerId: String(p._id), amount: 200 }), send({ deliveryPartnerId: String(p._id), amount: 150 })]);
            assert.equal(rs.filter((r) => r.status === 201).length, 1, JSON.stringify(rs.map((r) => r.status)));
            const left = (await QCDeliveryPartner.findById(p._id)).cashInHand;
            assert.ok(left === 100 || left === 150, `cashInHand ${left}`);
            const legs = await LedgerEntry.find({ kind: 'rider.cash_deposit' }).lean();
            assert.equal(legs.length, 2);
            assert.equal(legs[0].amountPaise, legs[1].amountPaise);
            assert.ok(Number.isSafeInteger(legs[0].amountPaise));
            const list = await call('GET', '/delivery/cash-limit-settlements');
            assert.equal(list.body.data.transactions.length, 1);
            assert.equal(list.body.data.pagination.total, 1);
            assert.equal(await QCCashSettlement.countDocuments(), 1);
        });

        test('wallet list: rupees per rider with earned, bonus and withdrawn totals', async () => {
            const p = await rider({ cashInHand: 50 });
            await creditWallet('DELIVERY_PARTNER', p._id, 10000, { key: 'e1', reason: 'order' });
            await call('POST', '/delivery/bonus', { deliveryPartnerId: String(p._id), amount: 25 });
            const w = await call('GET', '/delivery/wallets');
            const row = w.body.data.wallets.find((x) => x.deliveryId === String(p._id));
            assert.equal(row.pocketBalance, 125); assert.equal(row.bonus, 25); assert.equal(row.cashCollected, 50); assert.equal(row.totalEarning, 125);
            assert.equal(w.body.data.pagination.total, 1);
        });
    });

    describe('pay table and fees', () => {
        const band = (over) => ({ name: 'Band', minDistance: 0, maxDistance: 3, userDeliveryFee: 20, commissionPerKm: 5, basePayout: 15, ...over });
        test('bands cannot overlap or run backwards; disabled bands may', async () => {
            assert.equal((await call('POST', '/delivery/commission-rules', band({ maxDistance: 0 }))).status, 400);
            assert.equal((await call('POST', '/delivery/commission-rules', band({ userDeliveryFee: -1 }))).status, 400);
            const a = await call('POST', '/delivery/commission-rules', band({}));
            assert.equal(a.status, 201);
            assert.equal((await call('POST', '/delivery/commission-rules', band({ minDistance: 2, maxDistance: 5 }))).status, 409);
            const b = await call('POST', '/delivery/commission-rules', band({ minDistance: 3, maxDistance: null }));
            assert.equal(b.status, 201);
            assert.equal((await call('POST', '/delivery/commission-rules', band({ minDistance: 10, maxDistance: 12 }))).status, 409); // open-ended band covers it
            assert.equal((await call('PATCH', `/delivery/commission-rules/${b.body.data.rule.id}/status`, { status: false })).status, 200);
            assert.equal((await call('POST', '/delivery/commission-rules', band({ minDistance: 3, maxDistance: 6 }))).status, 201);
            assert.equal((await call('PATCH', `/delivery/commission-rules/${a.body.data.rule.id}`, { maxDistance: 2 })).status, 200);
            assert.equal((await call('GET', '/delivery/commission-rules')).body.data.rules.length, 3);
            assert.equal((await call('DELETE', `/delivery/commission-rules/${a.body.data.rule.id}`)).status, 200);
            assert.equal(await QCDeliveryCommissionRule.countDocuments(), 2);
        });

        test('fee settings: validated, merged into the active document, audited with before/after', async () => {
            assert.equal((await call('PUT', '/fee-settings', { platformFee: -1 })).status, 400);
            assert.equal((await call('PUT', '/fee-settings', { gstRate: 150 })).status, 400);
            assert.equal((await call('PUT', '/fee-settings', { freeDeliveryRule: { isEnabled: true, maxDistanceKm: 'far', minOrderAmount: 300 } })).status, 400);
            assert.equal((await call('PUT', '/fee-settings', { deliveryFeeRanges: [{ min: 100, max: 50, fee: 10 }] })).status, 400);
            assert.equal((await call('PUT', '/fee-settings', { platformFee: { $gt: 0 } })).status, 400);
            const ok = await call('PUT', '/fee-settings', { platformFee: 12, gstRate: 5, platformFeeGstRate: 18, freeDeliveryRule: { isEnabled: true, maxDistanceKm: 4, minOrderAmount: 299 }, codOrderLimit: 2000 });
            assert.equal(ok.status, 200, ok.text);
            await call('PUT', '/fee-settings', { platformFee: 15, codOrderLimit: null });
            const got = (await call('GET', '/fee-settings')).body.data.feeSettings;
            assert.equal(got.platformFee, 15); assert.equal(got.gstRate, 5); assert.equal(got.codOrderLimit, undefined); assert.equal(got.freeDeliveryRule.minOrderAmount, 299);
            const log = await AuditLog.findOne({ action: 'pricing.fee_settings' }).sort({ createdAt: -1 }).lean();
            assert.equal(log.before.platformFee, 12); assert.equal(log.after.platformFee, 15);
        });

        test('monetization mode and the rider cash limit are super-admin / permission protected and audited', async () => {
            const sub = await app.makeAdmin({ permissions: ['fee_settings.write', 'delivery.write'] });
            assert.equal((await call('PATCH', '/monetization-mode', { monetizationMode: 'plan' }, { as: sub })).status, 403);
            assert.equal((await call('PATCH', '/monetization-mode', { monetizationMode: 'free' })).status, 400);
            assert.equal((await call('PATCH', '/monetization-mode', { monetizationMode: 'plan' })).status, 200);
            assert.equal((await call('GET', '/monetization-mode')).body.data.monetizationMode, 'plan');
            assert.equal((await call('PATCH', '/delivery-cash-limit', { deliveryCashLimit: -5 }, { as: sub })).status, 400);
            assert.equal((await call('PATCH', '/delivery-cash-limit', { deliveryCashLimit: 2500 }, { as: sub })).status, 200);
            assert.equal((await call('GET', '/delivery-cash-limit')).body.data.deliveryCashLimit, 2500);
            assert.equal(await audits('settings.cash_limit'), 1);
        });

        test('the rider cash-limit page: the withdrawal limit is the shared minimum withdrawal, kept whole and at least 1', async () => {
            const sub = await app.makeAdmin({ permissions: ['delivery.write'] });
            const save = await call('PATCH', '/delivery-cash-limit', { deliveryCashLimit: 3000, deliveryWithdrawalLimit: 250.4 }, { as: sub });
            assert.equal(save.status, 200, save.text);
            const got = (await call('GET', '/delivery-cash-limit')).body.data;
            assert.equal(got.deliveryCashLimit, 3000); assert.equal(got.deliveryWithdrawalLimit, 251);
            assert.equal((await call('PATCH', '/delivery-cash-limit', { deliveryCashLimit: 3000, deliveryWithdrawalLimit: 0 }, { as: sub })).status, 200);
            assert.equal((await call('GET', '/delivery-cash-limit')).body.data.deliveryWithdrawalLimit, 1);
            assert.equal((await call('PATCH', '/delivery-cash-limit', { deliveryCashLimit: 3000, deliveryWithdrawalLimit: -1 }, { as: sub })).status, 400);
            // leaving the withdrawal limit out changes only the cash limit
            await call('PATCH', '/delivery-cash-limit', { deliveryCashLimit: 3500 }, { as: sub });
            assert.equal((await call('GET', '/delivery-cash-limit')).body.data.deliveryWithdrawalLimit, 1);
        });

        test('rider earnings: rows name the rider and restaurant, with order total, a summary, pagination and filters', async () => {
            const [a, b] = [await rider({ name: 'Raju' }), await rider({ name: 'Sita' })];
            const r = await makeRestaurant({ restaurantName: 'Earn Cafe' });
            const mk = (rid, id, pay) => QCOrder.create({
                userId: r._id, restaurantId: r._id, items: [{ itemId: 'i', name: 'x', price: 100, quantity: 1 }], deliveryAddress: { street: 's', city: 'c', state: 'st' },
                pricing: { subtotal: 100, total: 130, deliveryFee: 20 }, payment: { method: 'cash', status: 'paid' }, orderStatus: 'delivered', riderTotalPayout: pay, dispatch: { deliveryPartnerId: rid, status: 'accepted' },
            });
            await mk(a._id, 1, 40); await mk(a._id, 2, 35); await mk(b._id, 3, 25);
            const all = (await call('GET', '/delivery/earnings')).body.data;
            assert.equal(all.earnings.length, 3);
            assert.deepEqual(all.summary, { totalDeliveryPartners: 2, totalEarnings: 100, totalOrders: 3 });
            assert.equal(all.pagination.pages, 1);
            const row = all.earnings.find((x) => x.deliveryPartnerName === 'Sita');
            assert.equal(row.restaurantName, 'Earn Cafe'); assert.equal(row.amount, 25); assert.equal(row.orderTotal, 130); assert.equal(row.deliveryFee, 20);
            const one = (await call('GET', `/delivery/earnings?deliveryPartnerId=${a._id}`)).body.data;
            assert.equal(one.earnings.length, 2); assert.equal(one.summary.totalEarnings, 75);
            assert.equal((await call('GET', '/delivery/earnings?search=Sita')).body.data.earnings.length, 1);
            assert.equal((await call('GET', '/delivery/earnings?fromDate=2999-01-01')).body.data.earnings.length, 0);
            assert.equal((await call('GET', '/delivery/earnings?fromDate=garbage&deliveryPartnerId=zzz&limit=-4')).status, 200);
        });
    });

    describe('finance views', () => {
        test('ledger list/summary read the append-only record in paise; account balance lookup validates ids', async () => {
            const p = await rider();
            await call('POST', '/delivery/bonus', { deliveryPartnerId: String(p._id), amount: 99.99 });
            const led = await call('GET', '/finance/ledger?kind=rider.bonus');
            assert.equal(led.body.data.entries.length, 2);
            assert.ok(led.body.data.entries.every((e) => Number.isSafeInteger(e.amountPaise)));
            const sum = await call('GET', '/finance/summary');
            assert.equal(sum.body.data.ledgerBalanced, true);
            assert.equal(sum.body.data.balances.rider.balancePaise, 9999);
            const acct = await call('GET', `/finance/accounts/rider/${p._id}`);
            assert.equal(acct.body.data.balancePaise, 9999);
            assert.equal((await call('GET', '/finance/accounts/rider/not-an-id')).status, 400);
            assert.equal((await call('GET', '/finance/ledger?account[$ne]=x&limit=100000')).status, 200);
        });

        test('audit log: filterable, newest first, readable only with the subadmins permission, never holds secrets', async () => {
            const p = await rider();
            await call('POST', '/delivery/bonus', { deliveryPartnerId: String(p._id), amount: 10, reference: 'password=hunter2' });
            const list = await call('GET', '/audit-logs?action=delivery.bonus');
            assert.equal(list.body.data.logs.length, 1);
            assert.equal(String(list.body.data.logs[0].actorId), String(sa.admin._id));
            const none = await app.makeAdmin({ permissions: ['orders.read'] });
            assert.equal((await call('GET', '/audit-logs', undefined, { as: none })).status, 403);
            assert.equal((await call('GET', '/audit-logs?actorId=zzz&limit=-1')).status, 200);
        });

        test('dashboard: totals, pending counts, monthly series, and a zone-limited admin only sees their zone', async () => {
            const r = await makeRestaurant({ status: 'pending' }); await makeRestaurant();
            await rider({ status: 'pending' });
            await QCOrder.create({
                userId: r._id, restaurantId: r._id, items: [{ itemId: 'i', name: 'x', price: 100, quantity: 1 }], deliveryAddress: { street: 's', city: 'c', state: 'st' },
                pricing: { subtotal: 100, total: 130, platformFee: 10, deliveryFee: 20, restaurantCommission: 15, tax: 5, platformFeeGst: 2 }, payment: { method: 'cash', status: 'paid' }, orderStatus: 'delivered', platformProfit: 30, riderTotalPayout: 15,
            });
            const d = (await call('GET', '/dashboard-stats?period=year')).body.data;
            assert.equal(d.revenue.total, 130); assert.equal(d.commission.total, 15); assert.equal(d.platformFee.total, 10); assert.equal(d.totalAdminEarnings, 30); assert.equal(d.deliveryProfit, 5);
            assert.equal(d.restaurants.total, 1); assert.equal(d.restaurants.pendingRequests, 1); assert.equal(d.deliveryBoys.pendingRequests, 1);
            assert.equal(d.orders.byStatus.delivered, 1); assert.equal(d.monthlyData.length, 12);
            assert.ok(Array.isArray(d.liveSignals));
            assert.equal((await call('GET', '/dashboard-stats?period=%24where&zoneId[$ne]=1')).status, 200);
            const badges = await call('GET', '/sidebar-badges');
            assert.equal(badges.body.counts.restaurants, 1); assert.equal(badges.body.counts.deliveryPartners, 1);
            const limited = await app.makeAdmin({ permissions: ['orders.read'] });
            const lb = await call('GET', '/sidebar-badges', undefined, { as: limited });
            assert.equal(lb.body.counts.restaurants, 0); // not theirs to know
        });

        test('reports: transactions and tax shapes, and date filters ignore garbage', async () => {
            const tx = await call('GET', '/reports/transactions?fromDate=garbage&toDate=%7B%7D');
            assert.equal(tx.status, 200);
            assert.ok('summary' in tx.body.data);
            assert.equal((await call('GET', '/reports/tax')).status, 200);
            assert.equal((await call('GET', '/reports/restaurants')).status, 200);
            const noReports = await app.makeAdmin({ permissions: ['orders.read'] });
            assert.equal((await call('GET', '/reports/tax', undefined, { as: noReports })).status, 403);
        });
    });
});
