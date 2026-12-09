import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startTestDb } from '../../../../tests/helpers/testDb.js';
import { CustomerWallet, CustomerWalletTransaction } from '../wallet.model.js';
import { credit, debit, getBalance, hasMove, listMoves, sumMoves, getSummary, addReferralEarnings } from '../customerWallet.js';
import { walletOf as readWallet } from '../../../../tests/helpers/wallet.js';

let db;
const uid = () => new mongoose.Types.ObjectId();

before(async () => {
    db = await startTestDb();
    await CustomerWallet.syncIndexes();
    await CustomerWalletTransaction.syncIndexes();
});
after(() => db.stop());
beforeEach(() => db.clear());

describe('customer wallet', () => {
    test('credit creates the wallet, adds exactly, records both direction fields', async () => {
        const u = uid();
        const r = await credit(u, 100.5, { referenceKey: 'topup:1', description: 'top up' });
        assert.deepEqual([r.applied, r.duplicate, r.balance], [true, false, 100.5]);
        const w = await readWallet(u);
        assert.equal(w.balancePaise, 10050, 'the balance is whole paise');
        assert.equal(w.transactions.length, 1);
        assert.deepEqual([w.transactions[0].type, w.transactions[0].kind, w.transactions[0].amount], ['addition', 'credit', 100.5]);
        assert.equal(w.transactions[0].balanceAfterPaise, 10050);
        assert.equal('transactions' in (await CustomerWallet.findOne({ userId: u }).lean()), false, 'the wallet document holds no history');
    });

    test('two wallets that each had a top-up can both pay from the wallet (rows with no payment id must not collide on null)', async () => {
        const a = uid(); const b = uid();
        await credit(a, 500, { referenceKey: 'topup:pay_A', razorpayPaymentId: 'pay_A' });
        await credit(b, 500, { referenceKey: 'topup:pay_B', razorpayPaymentId: 'pay_B' });
        const da = await debit(a, 79, { referenceKey: 'order-debit:1' });
        const db2 = await debit(b, 79, { referenceKey: 'order-debit:2' });
        assert.deepEqual([da.applied, db2.applied, da.balance, db2.balance], [true, true, 421, 421]);
        await credit(a, 10, { referenceKey: 'refund:1', type: 'refund' });
        await assert.rejects(() => credit(b, 500, { referenceKey: 'topup:again', razorpayPaymentId: 'pay_A' }), (e) => e.code === 'PAYMENT_ALREADY_USED' || /already been added/.test(e.message));
        assert.deepEqual((await readWallet(a)).transactions.map((t) => t.razorpayPaymentId).filter(Boolean), ['pay_A']);
    });

    test('same key twice credits once', async () => {
        const u = uid();
        await credit(u, 50, { referenceKey: 'k' });
        const again = await credit(u, 50, { referenceKey: 'k' });
        assert.deepEqual([again.applied, again.duplicate, again.balance], [false, true, 50]);
        assert.equal(await getBalance(u), 50);
    });

    test('20 parallel credits with the same key apply once', async () => {
        const u = uid();
        const rs = await Promise.all(Array.from({ length: 20 }, () => credit(u, 10, { referenceKey: 'same' })));
        assert.equal(rs.filter((r) => r.applied).length, 1);
        assert.equal(await getBalance(u), 10);
    });

    test('20 parallel credits with DIFFERENT keys on a brand-new wallet are all applied (none silently lost)', async () => {
        for (let round = 0; round < 5; round++) {
            const u = uid(); // a new wallet each round: the race is on the first credit, which creates the document
            const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => credit(u, 10, { referenceKey: `diff:${round}:${i}` })));
            assert.equal(rs.filter((r) => r.applied).length, 20, `round ${round}: ${rs.filter((r) => !r.applied).length} credits were not applied`);
            assert.equal(rs.filter((r) => r.duplicate).length, 0);
            assert.equal(await getBalance(u), 200);
            const w = await readWallet(u);
            assert.equal(w.transactions.length, 20);
            assert.equal(new Set(w.transactions.map((t) => t.referenceKey)).size, 20);
        }
    });

    test('parallel credits: two different keys plus a replay of one of them apply exactly three moves worth once each', async () => {
        const u = uid();
        const rs = await Promise.all([
            credit(u, 10, { referenceKey: 'a' }), credit(u, 20, { referenceKey: 'b' }), credit(u, 10, { referenceKey: 'a' }), credit(u, 20, { referenceKey: 'b' }),
        ]);
        assert.equal(rs.filter((r) => r.applied).length, 2);
        assert.equal(rs.filter((r) => r.duplicate).length, 2);
        assert.equal(await getBalance(u), 30);
    });

    test('no float drift', async () => {
        const u = uid();
        for (let i = 0; i < 10; i++) await credit(u, 0.1, { referenceKey: `k${i}` });
        assert.equal(await getBalance(u), 1);
    });

    test('debit needs the balance, never goes negative, and says so', async () => {
        const u = uid();
        await credit(u, 100, { referenceKey: 'c' });
        await assert.rejects(() => debit(u, 100.01, { referenceKey: 'd1' }), (e) => e.statusCode === 400 && e.code === 'INSUFFICIENT_FUNDS');
        assert.equal(await getBalance(u), 100);
        const r = await debit(u, 100, { referenceKey: 'd2' });
        assert.equal(r.balance, 0);
        const w = await readWallet(u);
        assert.deepEqual([w.transactions[1].type, w.transactions[1].kind], ['deduction', 'debit']);
        assert.deepEqual(w.transactions.map((t) => t.balanceAfterPaise), [10000, 0], 'every row carries the balance after it');
    });

    test('debit on a user with no wallet is insufficient funds', async () => {
        await assert.rejects(() => debit(uid(), 1, { referenceKey: 'x' }), (e) => e.code === 'INSUFFICIENT_FUNDS');
    });

    test('replaying a debit does not charge twice and reports duplicate', async () => {
        const u = uid();
        await credit(u, 100, { referenceKey: 'c' });
        await debit(u, 40, { referenceKey: 'order:1' });
        const again = await debit(u, 40, { referenceKey: 'order:1' });
        assert.deepEqual([again.applied, again.duplicate, again.balance], [false, true, 60]);
    });

    test('two orders racing for the last Rs 100: exactly one wins', async () => {
        const u = uid();
        await credit(u, 100, { referenceKey: 'c' });
        const results = await Promise.allSettled([debit(u, 100, { referenceKey: 'a' }), debit(u, 100, { referenceKey: 'b' })]);
        assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
        assert.equal(await getBalance(u), 0);
    });

    test('many parallel small debits never overspend', async () => {
        const u = uid();
        await credit(u, 100, { referenceKey: 'c' });
        const results = await Promise.allSettled(Array.from({ length: 30 }, (_, i) => debit(u, 7, { referenceKey: `o${i}` })));
        const ok = results.filter((r) => r.status === 'fulfilled').length;
        assert.equal(ok, 14);
        assert.equal(await getBalance(u), 2);
    });

    test('a gateway payment can credit only one wallet', async () => {
        const a = uid(); const b = uid();
        await credit(a, 500, { referenceKey: 'topup:pay_1', razorpayPaymentId: 'pay_1' });
        await assert.rejects(() => credit(b, 500, { referenceKey: 'topup:pay_1b', razorpayPaymentId: 'pay_1' }), (e) => e.code === 'PAYMENT_ALREADY_USED');
        assert.equal(await getBalance(b), 0);
    });

    test('bad amounts and missing keys are refused', async () => {
        const u = uid();
        for (const bad of [0, -5, NaN, 'abc', undefined, Infinity]) {
            await assert.rejects(() => credit(u, bad, { referenceKey: 'k' }), (e) => e.statusCode === 400);
            await assert.rejects(() => debit(u, bad, { referenceKey: 'k' }), (e) => e.statusCode === 400);
        }
        await assert.rejects(() => credit(u, 5, {}), /referenceKey/);
        await assert.rejects(() => debit(u, 5, {}), /referenceKey/);
    });

    test('refund type credits and is marked as a refund', async () => {
        const u = uid();
        await credit(u, 80, { referenceKey: 'refund:o1', type: 'refund' });
        const w = await readWallet(u);
        assert.deepEqual([w.transactions[0].type, w.transactions[0].kind], ['refund', 'credit']);
        assert.equal(await hasMove(u, 'refund:o1'), true);
        assert.equal(await hasMove(u, 'nope'), false);
    });

    test('the balance always equals the history: credits minus debits, row by row', async () => {
        const u = uid();
        await credit(u, 50, { referenceKey: 'a' });
        await credit(u, 25.25, { referenceKey: 'b', type: 'refund' });
        await debit(u, 10.1, { referenceKey: 'c' });
        await Promise.allSettled(Array.from({ length: 10 }, (_, i) => (i % 2 ? credit(u, 3, { referenceKey: `p${i}` }) : debit(u, 4, { referenceKey: `p${i}` }))));
        const w = await readWallet(u);
        const sum = w.transactions.reduce((a, t) => a + (t.kind === 'credit' ? 1 : -1) * t.amountPaise, 0);
        assert.equal(sum, w.balancePaise, 'history adds up to the balance');
        assert.equal(w.transactions.at(-1).balanceAfterPaise, w.balancePaise);
        assert.equal(w.balancePaise >= 0, true);
    });

    test('history lists newest first with paging and filters; sums add up', async () => {
        const u = uid();
        for (let i = 1; i <= 5; i++) await credit(u, i, { referenceKey: `k${i}`, metadata: { source: i % 2 ? 'cashback' : 'other' } });
        const first = await listMoves(u, { limit: 2 });
        assert.deepEqual(first.rows.map((r) => r.amount), [5, 4]);
        assert.equal(first.total, 5);
        assert.deepEqual((await listMoves(u, { skip: 2, limit: 2 })).rows.map((r) => r.amount), [3, 2]);
        const cb = await listMoves(u, { filter: { 'metadata.source': 'cashback' } });
        assert.deepEqual([cb.total, cb.rows.map((r) => r.amount)], [3, [5, 3, 1]]);
        assert.equal(await sumMoves(u, { 'metadata.source': 'cashback' }), 9);
        assert.equal(first.rows[0].razorpayPaymentId, null);
    });

    test('a credit with a limit stops at the limit, even when many arrive together', async () => {
        const u = uid();
        const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => credit(u, 10, { referenceKey: `cb${i}`, metadata: { source: 'cashback' }, limit: { source: 'cashback', max: 3 } })));
        assert.equal(rs.filter((r) => r.applied).length, 3);
        assert.equal(rs.filter((r) => r.limitReached).length, 5);
        assert.equal(await getBalance(u), 30);
    });

    test('summary and the referral total are kept in rupees', async () => {
        const u = uid();
        await credit(u, 12.5, { referenceKey: 'a' });
        await addReferralEarnings(u, 7.25);
        await addReferralEarnings(u, 0.75);
        assert.deepEqual(await getSummary(u), { balance: 12.5, refundBalance: 0, referralEarnings: 8 });
        assert.deepEqual(await getSummary(uid()), { balance: 0, refundBalance: 0, referralEarnings: 0 });
    });

    test('a failed debit leaves no history row and does not touch the balance', async () => {
        const u = uid();
        await credit(u, 5, { referenceKey: 'a' });
        await assert.rejects(() => debit(u, 6, { referenceKey: 'b' }), (e) => e.code === 'INSUFFICIENT_FUNDS');
        assert.equal(await CustomerWalletTransaction.countDocuments({ userId: u }), 1);
        assert.equal(await getBalance(u), 5);
        assert.equal(await hasMove(u, 'b'), false);
    });
});
