import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { FoodDeliveryPartner } from '../src/verticals/food/domains/delivery/deliveryPartner.model.js';
import { QCDeliveryPartner } from '../src/verticals/quickCommerce/domains/delivery/deliveryPartner.model.js';

/**
 * A rider has ONE referral code for both businesses. Older riders got a different code on each side; this makes the QC record use the
 * Food code (Food is the login home). Run `node scripts/unifyRiderReferralCodes.js` to preview, add `--apply` to write.
 * Only touches QC riders whose Food twin (same phone) has a different code, and skips a code already taken in QC.
 */
const apply = process.argv.includes('--apply');
await connectMongo();
try {
    const foods = await FoodDeliveryPartner.find({ deletedAt: null, referralCode: { $type: 'string' } }).select('phone referralCode').lean();
    let changed = 0;
    for (const f of foods) {
        const q = await QCDeliveryPartner.findOne({ phone: f.phone, deletedAt: null }).select('referralCode').lean();
        if (!q || q.referralCode === f.referralCode) continue;
        if (await QCDeliveryPartner.exists({ referralCode: f.referralCode, _id: { $ne: q._id } })) { console.log(`skip ${f.phone}: code ${f.referralCode} already used in QC`); continue; }
        console.log(`${apply ? 'set' : 'would set'} ${f.phone}: QC ${q.referralCode || '(none)'} -> ${f.referralCode}`);
        if (apply) await QCDeliveryPartner.updateOne({ _id: q._id }, { $set: { referralCode: f.referralCode } });
        changed += 1;
    }
    console.log(`${changed} rider(s) ${apply ? 'updated' : 'to update (preview only)'}`);
} finally { await disconnectMongo(); }
