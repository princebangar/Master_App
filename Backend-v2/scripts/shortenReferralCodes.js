import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { makeReferralCode, REFERRAL_CODE_LENGTH } from '../src/core/referrals/referralCode.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { FoodDeliveryPartner } from '../src/verticals/food/domains/delivery/deliveryPartner.model.js';
import { QCDeliveryPartner } from '../src/verticals/quickCommerce/domains/delivery/deliveryPartner.model.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { QCSeller } from '../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { TaxiDriver } from '../src/verticals/taxi/domains/people/drivers/driver.model.js';

/**
 * Replaces referral codes longer than 8 characters with new 8-character ones. Who referred whom is stored by id, so only the shared
 * text changes. Run `node scripts/shortenReferralCodes.js` to preview, add `--apply` to write. Safe to run again.
 * Models in one group share the replacement, so a rider keeps ONE code across Food and Quick Commerce.
 */
const GROUPS = [
    { name: 'customers', prefix: '', models: [Customer] },
    { name: 'delivery partners', prefix: 'DP', models: [FoodDeliveryPartner, QCDeliveryPartner] },
    { name: 'restaurants', prefix: 'R', models: [FoodRestaurant] },
    { name: 'stores', prefix: 'R', models: [QCSeller] },
    { name: 'taxi drivers', prefix: 'D', models: [TaxiDriver] },
];
const apply = process.argv.includes('--apply');
const tooLong = { $expr: { $gt: [{ $strLenCP: { $cond: [{ $eq: [{ $type: '$referralCode' }, 'string'] }, '$referralCode', ''] } }, REFERRAL_CODE_LENGTH] } };

const freshCode = async ({ prefix, models }) => {
    for (;;) {
        const code = makeReferralCode(prefix);
        const taken = await Promise.all(models.map((m) => m.exists({ referralCode: code })));
        if (!taken.some(Boolean)) return code;
    }
};

await connectMongo();
try {
    for (const group of GROUPS) {
        const replaced = new Map(); // old code -> new code
        let records = 0;
        for (const Model of group.models) {
            const rows = await Model.find(tooLong).select('referralCode').lean();
            for (const row of rows) {
                if (!replaced.has(row.referralCode)) replaced.set(row.referralCode, await freshCode(group));
                if (apply) await Model.updateOne({ _id: row._id, referralCode: row.referralCode }, { $set: { referralCode: replaced.get(row.referralCode) } });
                records += 1;
            }
        }
        console.log(`${group.name}: ${records} record(s) ${apply ? 'updated' : 'to update (preview only)'}`);
    }
} finally { await disconnectMongo(); }
