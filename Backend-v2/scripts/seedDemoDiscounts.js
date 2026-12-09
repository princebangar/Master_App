import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { FoodItem } from '../src/verticals/food/domains/menu/food.model.js';
import { QCItem } from '../src/verticals/quickCommerce/domains/menu/food.model.js';

/**
 * Dev-only: gives menu items that have NO discount a real one (5 to 20 percent), so the apps show both the actual price (struck through)
 * and the selling price on every card. Same rule the partner panel uses: price = basePrice x (1 - discountPercent / 100).
 * Prices are whole rupees. Items that already have a discount are left alone, so running it twice changes nothing.
 * `--fix-whole` first rounds the discounted prices already in the database to whole rupees (and the percent to match).
 *   node scripts/seedDemoDiscounts.js
 */
const PERCENTS = [5, 8, 10, 12, 15, 18, 20];
const round2 = (n) => Math.round(n * 100) / 100;
const whole = (n) => Math.round(n); // demo prices are whole rupees: nothing after the point shows anywhere

const run = async () => {
    if (config.nodeEnv === 'production') throw new Error('This script is for development only and refuses to run in production');
    await connectMongo();
    for (const [name, Model] of [['food', FoodItem], ['qc', QCItem]]) {
        if (process.argv.includes('--fix-whole')) {
            const cut = await Model.find({ discountPercent: { $gt: 0 } }).lean();
            let m = 0;
            for (const r of cut) {
                const set = {};
                if (r.variantsEnabled && (r.variants || []).length) {
                    const variants = r.variants.map((v) => ({ ...v, price: Number.isInteger(v.price) ? v.price : whole(v.price) }));
                    set.variants = variants; set.price = Math.min(...variants.map((v) => v.price));
                } else if (!Number.isInteger(r.price)) set.price = whole(r.price);
                if (!Object.keys(set).length) continue;
                const base = Number(r.basePrice) || 0;
                if (base > 0 && set.price !== undefined) set.discountPercent = Math.max(0, Math.round(((base - set.price) / base) * 100));
                await Model.updateOne({ _id: r._id }, { $set: set });
                m += 1;
            }
            console.log(`${name}: ${m} price(s) rounded to whole rupees`);
        }
        const rows = await Model.find({ $or: [{ discountPercent: 0 }, { discountPercent: null }, { discountPercent: { $exists: false } }] }).lean();
        let n = 0;
        for (const r of rows) {
            const pct = PERCENTS[n % PERCENTS.length];
            const k = 1 - pct / 100;
            const set = { discountPercent: pct };
            if (r.variantsEnabled && (r.variants || []).length) {
                const variants = r.variants.map((v) => { const base = Number(v.basePrice) || Number(v.price) || 0; return { ...v, basePrice: round2(base), price: whole(base * k) }; });
                set.variants = variants;
                set.basePrice = Math.min(...variants.map((v) => v.basePrice));
                set.price = Math.min(...variants.map((v) => v.price));
            } else {
                const base = Number(r.basePrice) || Number(r.price) || 0;
                if (!(base > 0)) continue;
                set.basePrice = round2(base);
                set.price = whole(base * k);
            }
            await Model.updateOne({ _id: r._id }, { $set: set });
            n += 1;
        }
        console.log(`${name}: ${n} item(s) given a discount, of ${rows.length} without one`);
    }
    await disconnectMongo();
};

run().catch((err) => { console.error(err.message); process.exit(1); });
