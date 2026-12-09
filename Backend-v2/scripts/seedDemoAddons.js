import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodAddon } from '../src/verticals/food/domains/menu/addon.model.js';
import { fileStorage } from '../src/core/files/storage.js';

/**
 * Dev-only: a few approved, live add-ons for the restaurant that signs in with 9000000011 (Spice Route Kitchen), so the Inventory > Add-ons
 * screen has something to show. Safe to run again: an add-on with the same name is left alone.
 *   node scripts/seedDemoAddons.js
 *   node scripts/seedDemoAddons.js --remove     take exactly these out again
 */
const PHONE = '9000000011';
const PHOTOS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../Frontend/public/food');
const ADDONS = [
    { name: 'Extra Cheese', description: 'Adds extra cheese', price: 40, file: 'masala_kulcha.png' },
    { name: 'Paneer Tikka', description: 'Tandoori paneer cubes', price: 60, file: 'paneer_tikka_masala.png' },
    { name: 'Garlic Bread', description: 'Buttery garlic bread', price: 70, file: 'masala_kulcha.png' },
    { name: 'Extra Sauce', description: 'Choice of sauce', price: 20, file: 'chicken_snack_chilly_1.png' },
];

const run = async () => {
    if (config.nodeEnv === 'production') throw new Error('seedDemoAddons is for development only and refuses to run in production');
    await connectMongo();
    const owner = await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE, deletedAt: null }).select('_id').lean();
    if (!owner) throw new Error(`No restaurant has the owner phone ${PHONE}.`);
    if (process.argv.includes('--remove')) {
        const res = await FoodAddon.deleteMany({ restaurantId: owner._id, 'draft.name': { $in: ADDONS.map((a) => a.name) } });
        console.log(`Removed ${res.deletedCount} demo add-on(s).`);
    } else {
        let added = 0;
        for (const a of ADDONS) {
            if (await FoodAddon.exists({ restaurantId: owner._id, 'draft.name': a.name, isDeleted: { $ne: true } })) continue;
            const image = (await fileStorage.put({ buffer: await fs.readFile(path.join(PHOTOS, a.file)), folder: 'menu/photos', visibility: 'public' })).url;
            const payload = { name: a.name, description: a.description, price: a.price, image, images: [] };
            await FoodAddon.create({ restaurantId: owner._id, draft: payload, published: payload, approvalStatus: 'approved', approvedAt: new Date(), isAvailable: true });
            added += 1;
        }
        console.log(`Added ${added} demo add-on(s).`);
    }
    await disconnectMongo();
};

run().catch((err) => { console.error(err.message); process.exit(1); });
