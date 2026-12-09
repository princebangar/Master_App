import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startTestDb } from './helpers/testDb.js';

describe('test database', () => {
    let db;
    before(async () => { db = await startTestDb(); }, { timeout: 180000 });
    after(async () => { await db?.stop(); });

    test('transactions work (replica set), and a thrown error rolls everything back', async () => {
        const Wallet = mongoose.model('SmokeWallet', new mongoose.Schema({ owner: String, paise: Number }));
        await Wallet.createCollection(); // collections must exist before a transaction touches them
        await Wallet.create([{ owner: 'a', paise: 1000 }, { owner: 'b', paise: 0 }]);

        await assert.rejects(async () => {
            const session = await mongoose.startSession();
            try {
                await session.withTransaction(async () => {
                    await Wallet.updateOne({ owner: 'a' }, { $inc: { paise: -400 } }, { session });
                    await Wallet.updateOne({ owner: 'b' }, { $inc: { paise: 400 } }, { session });
                    throw new Error('crash between the two halves of a transfer');
                });
            } finally {
                await session.endSession();
            }
        }, /crash between/);

        const [a, b] = await Promise.all([Wallet.findOne({ owner: 'a' }), Wallet.findOne({ owner: 'b' })]);
        assert.equal(a.paise, 1000);
        assert.equal(b.paise, 0);
    });
});
