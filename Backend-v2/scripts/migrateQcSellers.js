/**
 * One-off: move Quick Commerce sellers from `qc_restaurants` to their own `qc_sellers` collection.
 * Safe to run twice: it does nothing when `qc_restaurants` is gone, and refuses when `qc_sellers` already holds documents.
 * Usage: node scripts/migrateQcSellers.js
 */
import 'dotenv/config';
import mongoose from 'mongoose';

const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
if (!uri) { console.error('Set MONGODB_URI (or MONGO_URI).'); process.exit(1); }
await mongoose.connect(uri);
const db = mongoose.connection.db;
const names = (await db.listCollections().toArray()).map((c) => c.name);
if (!names.includes('qc_restaurants')) {
    console.log('qc_restaurants does not exist: nothing to move.');
} else if (names.includes('qc_sellers') && (await db.collection('qc_sellers').countDocuments()) > 0) {
    console.error('qc_sellers already has documents: not renaming. Check both collections by hand.');
    process.exitCode = 1;
} else {
    if (names.includes('qc_sellers')) await db.collection('qc_sellers').drop();
    await db.collection('qc_restaurants').rename('qc_sellers');
    console.log('Renamed qc_restaurants -> qc_sellers (documents and indexes kept).');
}
await mongoose.disconnect();
