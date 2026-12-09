import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startTestDb } from '../../../../tests/helpers/testDb.js';
import { Wallet, WalletTransaction, creditWallet, getBalancePaise } from '../wallet.js';
import { LedgerEntry, accountBalance } from '../../ledger/ledger.js';
import { PayoutRequest, requestPayout, resolvePayout, reconcilePayouts, listPayouts } from '../payout.js';

let db;
const id = () => new mongoose.Types.ObjectId();
const BANK = { accountHolderName: 'A', accountNumber: '123456789012', ifscCode: 'HDFC0001234' };

before(async () => {
    db = await startTestDb();
    await Promise.all([Wallet.init(), WalletTransaction.init(), LedgerEntry.init(), PayoutRequest.init()]);
});
after(() => db.stop());
beforeEach(() => db.clear());

const fund = async (type, owner, paise) => creditWallet(type, owner, paise, { key: `seed:${owner}:${paise}` });
const code = (p) => assert.rejects(p, (e) => { assert.ok(e.code, `no code on: ${e.message}`); return true; });

describe('requesting a payout', () => {
    test('moves the amount out of the wallet into the ledger hold, in integer paise', async () => {
        const o = id(); await fund('RESTAURANT', o, 150_000);
        const r = await requestPayout({ ownerType: 'RESTAURANT', ownerId: o, amountPaise: 100_000, minPaise: 10_000, bank: BANK });
        assert.equal(r.status, 'pending');
        assert.ok(r.debitedAt);
        assert.equal(await getBalancePaise('RESTAURANT', o), 50_000);
        assert.equal(await accountBalance('payout_pending'), 100_000);
        assert.equal(await accountBalance('restaurant', o), -100_000);
    });

    test('refuses fractions, zero, negatives, strings and NaN as amounts', async () => {
        const o = id(); await fund('RESTAURANT', o, 100_000);
        for (const bad of [100.5, 0, -5, '1000', NaN, Infinity, null, undefined, 2 ** 60]) {
            await assert.rejects(requestPayout({ ownerType: 'RESTAURANT', ownerId: o, amountPaise: bad, bank: BANK }), (e) => e.statusCode === 400, String(bad));
        }
        assert.equal(await getBalancePaise('RESTAURANT', o), 100_000);
    });

    test('below the minimum, above the balance, and without a bank are all refused with nothing taken', async () => {
        const o = id(); await fund('DELIVERY_PARTNER', o, 50_000);
        await assert.rejects(requestPayout({ ownerType: 'DELIVERY_PARTNER', ownerId: o, amountPaise: 5_000, minPaise: 10_000, bank: BANK }), (e) => e.code === 'BELOW_MINIMUM');
        await assert.rejects(requestPayout({ ownerType: 'DELIVERY_PARTNER', ownerId: o, amountPaise: 50_001, bank: BANK }), (e) => e.code === 'INSUFFICIENT_FUNDS');
        await assert.rejects(requestPayout({ ownerType: 'DELIVERY_PARTNER', ownerId: o, amountPaise: 20_000, bank: null }), (e) => e.code === 'BANK_REQUIRED');
        assert.equal(await getBalancePaise('DELIVERY_PARTNER', o), 50_000);
        assert.equal(await PayoutRequest.countDocuments(), 0);
    });

    test('a holdback (a rider\'s cash in hand) is not withdrawable', async () => {
        const o = id(); await fund('DELIVERY_PARTNER', o, 50_000);
        await assert.rejects(requestPayout({ ownerType: 'DELIVERY_PARTNER', ownerId: o, amountPaise: 30_000, holdbackPaise: 25_000, bank: BANK }), (e) => e.code === 'INSUFFICIENT_FUNDS' && e.details.availablePaise === 25_000);
        await requestPayout({ ownerType: 'DELIVERY_PARTNER', ownerId: o, amountPaise: 25_000, holdbackPaise: 25_000, bank: BANK });
        assert.equal(await getBalancePaise('DELIVERY_PARTNER', o), 25_000);
    });

    test('a double tap: ten parallel requests make one payout and take the money once', async () => {
        const o = id(); await fund('RESTAURANT', o, 100_000);
        const rs = await Promise.allSettled(Array.from({ length: 10 }, () => requestPayout({ ownerType: 'RESTAURANT', ownerId: o, amountPaise: 40_000, bank: BANK })));
        assert.equal(rs.filter((r) => r.status === 'fulfilled').length, 1);
        assert.ok(rs.filter((r) => r.status === 'rejected').every((r) => r.reason.statusCode === 409));
        assert.equal(await getBalancePaise('RESTAURANT', o), 60_000);
        assert.equal(await PayoutRequest.countDocuments(), 1);
        assert.equal(await accountBalance('payout_pending'), 40_000);
    });

    test('a second request is allowed once the first is no longer pending', async () => {
        const o = id(); await fund('RESTAURANT', o, 100_000);
        const first = await requestPayout({ ownerType: 'RESTAURANT', ownerId: o, amountPaise: 30_000, bank: BANK });
        await assert.rejects(requestPayout({ ownerType: 'RESTAURANT', ownerId: o, amountPaise: 30_000, bank: BANK }), (e) => e.code === 'PAYOUT_PENDING');
        await resolvePayout(first._id, 'approve', { by: 'admin1' });
        await requestPayout({ ownerType: 'RESTAURANT', ownerId: o, amountPaise: 30_000, bank: BANK });
        assert.equal(await getBalancePaise('RESTAURANT', o), 40_000);
    });

    test('two owners racing for their own balances do not interfere', async () => {
        const a = id(); const b = id(); await fund('RESTAURANT', a, 10_000); await fund('RESTAURANT', b, 10_000);
        await Promise.all([a, b].map((o) => requestPayout({ ownerType: 'RESTAURANT', ownerId: o, amountPaise: 10_000, bank: BANK })));
        assert.equal(await getBalancePaise('RESTAURANT', a), 0);
        assert.equal(await getBalancePaise('RESTAURANT', b), 0);
    });
});

describe('resolving a payout', () => {
    const open = async (paise = 100_000) => {
        const o = id(); await fund('RESTAURANT', o, paise);
        return { o, req: await requestPayout({ ownerType: 'RESTAURANT', ownerId: o, amountPaise: paise, bank: BANK }) };
    };

    test('reject puts the money back exactly once, however many times it is called', async () => {
        const { o, req } = await open();
        const rs = await Promise.allSettled(Array.from({ length: 8 }, () => resolvePayout(req._id, 'reject', { by: 'a', reason: 'bank details wrong' })));
        assert.equal(rs.filter((r) => r.status === 'fulfilled' && r.value.changed).length, 1);
        assert.equal(await getBalancePaise('RESTAURANT', o), 100_000);
        assert.equal(await accountBalance('payout_pending'), 0);
        assert.equal(await accountBalance('restaurant', o), 0);
    });

    test('reject needs a reason; process needs a reference', async () => {
        const { req } = await open();
        await assert.rejects(resolvePayout(req._id, 'reject', { reason: '  ' }), (e) => e.statusCode === 400);
        await assert.rejects(resolvePayout(req._id, 'process', { reference: '' }), (e) => e.statusCode === 400);
        assert.equal((await PayoutRequest.findById(req._id)).status, 'pending');
    });

    test('process moves the hold to the bank, once; a processed payout cannot be rejected afterwards', async () => {
        const { o, req } = await open();
        const first = await resolvePayout(req._id, 'process', { reference: 'UTR123' });
        const again = await resolvePayout(req._id, 'process', { reference: 'UTR123' });
        assert.equal(first.changed, true);
        assert.equal(again.changed, false);
        assert.equal(await accountBalance('payout_pending'), 0);
        assert.equal(await accountBalance('bank'), 100_000);
        await assert.rejects(resolvePayout(req._id, 'reject', { reason: 'late' }), (e) => e.statusCode === 409);
        assert.equal(await getBalancePaise('RESTAURANT', o), 0);
    });

    test('an approve racing a reject: exactly one outcome, money consistent', async () => {
        const { o, req } = await open();
        const rs = await Promise.allSettled([resolvePayout(req._id, 'approve', {}), resolvePayout(req._id, 'reject', { reason: 'x' })]);
        const final = (await PayoutRequest.findById(req._id)).status;
        assert.ok(['approved', 'rejected'].includes(final));
        assert.ok(rs.some((r) => r.status === 'fulfilled'));
        assert.equal(await getBalancePaise('RESTAURANT', o), final === 'rejected' ? 100_000 : 0);
    });

    test('unknown ids and actions', async () => {
        await assert.rejects(resolvePayout(id(), 'approve', {}), (e) => e.statusCode === 404);
        await assert.rejects(resolvePayout(id(), 'explode', {}), (e) => e.statusCode === 400);
    });

    test('a request that was never debited cannot be approved or paid, and reconcile finishes or cancels it', async () => {
        const o = id(); await fund('RESTAURANT', o, 70_000);
        const ghost = await PayoutRequest.create({ ownerType: 'RESTAURANT', ownerId: o, amountPaise: 70_000, bank: BANK, createdAt: new Date(Date.now() - 600_000) });
        await PayoutRequest.collection.updateOne({ _id: ghost._id }, { $set: { createdAt: new Date(Date.now() - 600_000) } });
        await assert.rejects(resolvePayout(ghost._id, 'process', { reference: 'R' }), (e) => e.statusCode === 409 || e.statusCode === 404);
        assert.equal(await reconcilePayouts(), 1);
        assert.equal(await getBalancePaise('RESTAURANT', o), 0);
        assert.equal(await reconcilePayouts(), 0);

        const o2 = id();
        const broke = await PayoutRequest.create({ ownerType: 'RESTAURANT', ownerId: o2, amountPaise: 5_000, bank: BANK });
        await PayoutRequest.collection.updateOne({ _id: broke._id }, { $set: { createdAt: new Date(Date.now() - 600_000) } });
        await reconcilePayouts();
        assert.equal((await PayoutRequest.findById(broke._id)).status, 'cancelled');
    });

    test('the ledger stays balanced across the whole life of a payout', async () => {
        const { req } = await open(12_345);
        await resolvePayout(req._id, 'approve', {});
        await resolvePayout(req._id, 'process', { reference: 'R1' });
        const rows = await LedgerEntry.find({ kind: /^payout\./ }).lean();
        const sum = (d) => rows.filter((r) => r.direction === d).reduce((a, r) => a + r.amountPaise, 0);
        assert.equal(sum('debit'), sum('credit'));
        assert.ok(rows.every((r) => Number.isSafeInteger(r.amountPaise)));
    });

    test('listing is per owner', async () => {
        const { o } = await open(20_000);
        await open(30_000);
        const mine = await listPayouts('RESTAURANT', o);
        assert.equal(mine.total, 1);
        assert.equal(mine.rows[0].amountPaise, 20_000);
        assert.equal((await listPayouts('DELIVERY_PARTNER', o)).total, 0);
    });
});
