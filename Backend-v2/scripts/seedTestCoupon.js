import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { FoodOffer } from '../src/verticals/food/domains/offers/offers.models.js';

/** Dev-only: one test coupon for Food (admin-funded, all restaurants, all customers). Safe to re-run.
 *   node scripts/seedTestCoupon.js */
const run = async () => {
    if (config.nodeEnv === 'production') throw new Error('Development only');
    await connectMongo();
    const doc = await FoodOffer.findOneAndUpdate(
        { couponCode: 'SUPER50' },
        { $set: { discountType: 'percentage', discountValue: 50, maxDiscount: 100, minOrderValue: 0, customerScope: 'all', restaurantScope: 'all',
            usageLimit: null, perUserLimit: null, startDate: null, endDate: null, isFirstOrderOnly: false, status: 'active', showInCart: true, createdByRole: 'ADMIN' } },
        { upsert: true, new: true, setDefaultsOnInsert: true },
    ).lean();
    console.log('coupon ready:', doc.couponCode, doc.discountType, doc.discountValue, 'max', doc.maxDiscount, doc.status);
    await disconnectMongo();
};
run().catch((e) => { console.error(e); process.exit(1); });
