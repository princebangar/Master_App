import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startTestDb } from '../../../../tests/helpers/testDb.js';
import { postEntries, accountBalance, toPaise, LedgerEntry } from '../ledger.js';
import { creditWallet, debitWallet, getBalancePaise, Wallet } from '../../wallet/wallet.js';

describe('ledger and earnings wallet (real replica set)', () => {
    let db;
    before(async () => { db = await startTestDb(); await Promise.all([LedgerEntry.init(), Wallet.init()]); }, { timeout: 180000 });
    after(async () => { await db?.stop(); });
    beforeEach(async () => { await db.clear(); });

    const id = () => new mongoose.Types.ObjectId();

    test('rupees convert to integer paise without float drift', () => {
        assert.equal(toPaise(357), 35700);
        assert.equal(toPaise(0.1 + 0.2), 30);
        assert.equal(toPaise('abc'), 0);
    });

    test('a balanced posting is written once; replaying the key writes nothing', async () => {
        const legs = [{ account: 'escrow', direction: 'debit', amountPaise: 1000 }, { account: 'platform', direction: 'credit', amountPaise: 1000 }];
        assert.deepEqual(await postEntries('k1', 'x', legs), { posted: true });
        assert.deepEqual(await postEntries('k1', 'x', legs), { posted: false });
        assert.equal(await LedgerEntry.countDocuments(), 2);
        assert.equal(await accountBalance('platform'), 1000);
    });

    test('an unbalanced or fractional posting is refused and writes nothing', async () => {
        await assert.rejects(postEntries('k2', 'x', [{ account: 'a', direction: 'debit', amountPaise: 10 }, { account: 'b', direction: 'credit', amountPaise: 9 }]), /Unbalanced/);
        await assert.rejects(postEntries('k3', 'x', [{ account: 'a', direction: 'debit', amountPaise: 1.5 }, { account: 'b', direction: 'credit', amountPaise: 1.5 }]), /integer/);
        assert.equal(await LedgerEntry.countDocuments(), 0);
    });

    test('wallet credit then debit; a replayed key is not applied twice', async () => {
        const owner = id();
        await creditWallet('RESTAURANT', owner, 5000, { key: 'c1' });
        await creditWallet('RESTAURANT', owner, 5000, { key: 'c1' });
        assert.equal(await getBalancePaise('RESTAURANT', owner), 5000);
        assert.deepEqual(await debitWallet('RESTAURANT', owner, 2000, { key: 'd1' }), { applied: true });
        assert.deepEqual(await debitWallet('RESTAURANT', owner, 2000, { key: 'd1' }), { applied: false });
        assert.equal(await getBalancePaise('RESTAURANT', owner), 3000);
    });

    test('a debit beyond the balance fails and leaves no trace', async () => {
        const owner = id();
        await creditWallet('RESTAURANT', owner, 1000, { key: 'c' });
        await assert.rejects(debitWallet('RESTAURANT', owner, 1001, { key: 'd' }), /Insufficient/);
        assert.equal(await getBalancePaise('RESTAURANT', owner), 1000);
        // the failed key is free to be used again after a top-up
        await creditWallet('RESTAURANT', owner, 1000, { key: 'c2' });
        assert.deepEqual(await debitWallet('RESTAURANT', owner, 1001, { key: 'd' }), { applied: true });
    });

    test('concurrent debits can never overdraw', async () => {
        const owner = id();
        await creditWallet('RESTAURANT', owner, 1000, { key: 'c' });
        const results = await Promise.allSettled(Array.from({ length: 5 }, (_, i) => debitWallet('RESTAURANT', owner, 400, { key: `d${i}` })));
        const ok = results.filter((r) => r.status === 'fulfilled' && r.value.applied).length;
        assert.equal(ok, 2);
        assert.equal(await getBalancePaise('RESTAURANT', owner), 200);
    });

    test('non-integer or non-positive amounts are refused', async () => {
        await assert.rejects(creditWallet('RESTAURANT', id(), 10.5, { key: 'a' }), /whole number/);
        await assert.rejects(creditWallet('RESTAURANT', id(), 0, { key: 'b' }), /whole number/);
        await assert.rejects(creditWallet('RESTAURANT', id(), -5, { key: 'c' }), /whole number/);
    });

});
