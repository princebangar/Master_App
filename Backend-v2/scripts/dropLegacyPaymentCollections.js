import mongoose from 'mongoose';
import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';

/**
 * Dev clean-up after the payment collections were reorganised (all payment collections now start with `payment_`).
 *
 *   npm run payments:drop-legacy            lists what it would do and changes nothing
 *   npm run payments:drop-legacy -- --yes   does it
 *
 * DROPPED: the old payment data. The new code never reads it and nothing writes to it any more.
 * RENAMED instead of dropped: the two admin "wallet bonus" collections. They hold the admin's own rules (settings, not payment records),
 * and only their collection name changed, so the rules carry over. (If the new name already exists, the old one is left alone and reported.)
 *
 * Refuses to run in production: this is a one-off for a development database that holds no real money.
 */
const DROP = [
    'ledger_entries', 'wallets', 'wallet_transactions', 'wallet_topups', 'payout_requests', 'food_user_wallets',
    'taxipayments', 'taxiwithdrawallocks', 'food_cash_settlements', 'qc_cash_settlements',
];
const RENAME = { food_wallet_bonuses: 'payment_food_wallet_bonuses', qc_wallet_bonuses: 'payment_qc_wallet_bonuses' };

const run = async () => {
    if (config.nodeEnv === 'production') throw new Error('payments:drop-legacy is for development only and refuses to run in production');
    const apply = process.argv.includes('--yes');
    await connectMongo();
    const db = mongoose.connection.db;
    const have = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
    console.log(`Database: ${db.databaseName}  (${apply ? 'APPLYING' : 'dry run, nothing will change'})`);

    for (const name of DROP) {
        if (!have.has(name)) { console.log(`  skip    ${name} (not there)`); continue; }
        const n = await db.collection(name).estimatedDocumentCount();
        if (apply) { await db.collection(name).drop(); console.log(`  dropped ${name} (${n} documents)`); } else console.log(`  would drop   ${name} (${n} documents)`);
    }
    for (const [from, to] of Object.entries(RENAME)) {
        if (!have.has(from)) { console.log(`  skip    ${from} (not there)`); continue; }
        if (have.has(to)) { console.log(`  LEFT    ${from}: ${to} already exists, resolve by hand`); continue; }
        if (apply) { await db.collection(from).rename(to); console.log(`  renamed ${from} -> ${to}`); } else console.log(`  would rename ${from} -> ${to}`);
    }
    if (!apply) console.log('\nRun again with --yes to apply.');
    await disconnectMongo();
};

run().catch(async (err) => { console.error(err.message); await disconnectMongo().catch(() => {}); process.exit(1); });
