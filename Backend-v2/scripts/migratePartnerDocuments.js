/**
 * Sign-up documents become the admin's list (core/partners/partnerDocuments.js). Safe to repeat.
 *
 * What changes for the partners already in the database: nothing. PAN, GST and FSSAI stay in their old fields, which the new code reads
 * as the built-in documents, and an approved restaurant/store is never asked for a document the admin adds later (only a new sign-up,
 * or an application sent again after a turn-down, is). So no partner row is rewritten.
 *
 * This script:
 *   - reports, per vertical, how many applications there are by status and what they hold (read only), and
 *   - with --apply, writes the default list (PAN required, GST optional, FSSAI required and food-only) for a vertical that has no list
 *     saved yet, so the admin's Sign-up Documents page opens on a stored list. A list the admin already saved is never touched.
 *
 *   node scripts/migratePartnerDocuments.js            report only
 *   node scripts/migratePartnerDocuments.js --apply    also save the default lists that are missing
 */
import mongoose from 'mongoose';
import { config } from '../src/platform/config/env.js';
import { defaultDocuments, VERTICALS } from '../src/core/partners/partnerDocuments.js';

const apply = process.argv.includes('--apply');
const COLLECTIONS = { food: 'food_restaurants', qc: 'qc_sellers' };
const has = (field) => ({ [field]: { $exists: true, $nin: [null, ''] } });

await mongoose.connect(config.mongo?.uri || process.env.MONGODB_URI, { serverSelectionTimeoutMS: 30000 });
const db = mongoose.connection.db;
const settings = db.collection('partner_document_settings');

for (const v of VERTICALS) {
    const c = db.collection(COLLECTIONS[v]);
    const live = { deletedAt: null };
    const byStatus = await c.aggregate([{ $match: live }, { $group: { _id: '$status', n: { $sum: 1 } } }]).toArray();
    const count = (q) => c.countDocuments({ ...live, ...q });
    const report = {
        byStatus: Object.fromEntries(byStatus.map((x) => [x._id || 'none', x.n])),
        panNumberAndPhoto: await count({ ...has('panNumber'), ...has('panImage') }),
        gstRegistered: await count({ gstRegistered: true }),
        fssaiNumberAndPhoto: await count({ ...has('fssaiNumber'), ...has('fssaiImage') }),
        withAddedDocuments: await count({ 'extraDocuments.0': { $exists: true } }),
    };
    const saved = await settings.findOne({ _id: v });
    console.log(`\n[${v}] ${COLLECTIONS[v]}`, JSON.stringify(report));
    if (saved) {
        console.log(`[${v}] list already saved by the admin (${saved.documents?.length || 0} documents): left as it is`);
    } else if (apply) {
        const now = new Date();
        const r = await settings.updateOne({ _id: v }, { $setOnInsert: { documents: defaultDocuments(), updatedBy: 'migration', createdAt: now, updatedAt: now } }, { upsert: true });
        console.log(`[${v}] default list ${r.upsertedCount ? 'saved' : 'already there'}`);
    } else {
        console.log(`[${v}] no list saved: the defaults apply (run with --apply to store them)`);
    }
}
console.log(apply ? '\ndone (--apply)' : '\ndone (report only, nothing written)');
await mongoose.disconnect();
