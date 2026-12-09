import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { fileStorage } from '../src/core/files/storage.js';

/**
 * Dev-only: gives every restaurant without a cover picture a fitting food photo from Frontend/public/food
 * (stored for real as WebP, public) as its cover image plus two gallery pictures. A restaurant that already has a cover is left alone.
 *   node scripts/seedRestaurantPhotos.js
 *   node scripts/seedRestaurantPhotos.js --force     replace the cover of every restaurant
 */
const PHOTOS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../Frontend/public/food');

// First match on the restaurant name wins; anything else rotates through the general pictures.
const BY_NAME = [
    [/spice route|dhaba|thali/i, ['mutton_biryani_royal.png', 'paneer_tikka_masala.png', 'masala_kulcha.png']],
    [/biryani/i, ['chicken_biryani_deluxe.png', 'mutton_biryani_royal.png', 'wings_biryani_1.png']],
    [/chaat|snack|momo/i, ['mushroom_manchurian.png', 'chicken_65_crispy.png', 'masala_kulcha.png']],
    [/chinese|wok/i, ['chicken_fried_rice.png', 'mushroom_manchurian.png', 'chicken_65_crispy.png']],
    [/pizza|burger/i, ['chicken_snack_chilly_1.png', 'masala_kulcha.png', 'chicken_65_crispy.png']],
    [/kebab/i, ['chicken_65_crispy.png', 'chicken_snack_chilly_1.png', 'wings_biryani_1.png']],
];
const GENERAL = [
    ['paneer_tikka_masala.png', 'masala_kulcha.png', 'veg_biryani_aromatic.png'],
    ['chicken_biryani_sp_1.png', 'fish_curry_kerala.png', 'chicken_65_crispy.png'],
    ['kamju_biryani_1.png', 'prawns_biryani_spicy.png', 'mutton_biryani_royal.png'],
];

const run = async () => {
    if (config.nodeEnv === 'production') throw new Error('seedRestaurantPhotos is for development only and refuses to run in production');
    const force = process.argv.includes('--force');
    await connectMongo();
    const stored = new Map();
    const store = async (file) => {
        if (!stored.has(file)) stored.set(file, (await fileStorage.put({ buffer: await fs.readFile(path.join(PHOTOS, file)), folder: 'restaurant/photos', visibility: 'public' })).url);
        return stored.get(file);
    };

    const rows = await FoodRestaurant.find({ deletedAt: null }).select('restaurantName coverImage').lean();
    // A cover that is only a web-app path like /food/x.png cannot be opened on a phone, so it counts as missing.
    let n = 0;
    let spare = 0;
    for (const r of rows) {
        if (r.coverImage && !r.coverImage.startsWith('/food/') && !force) continue;
        const pick = BY_NAME.find(([re]) => re.test(r.restaurantName || ''))?.[1] || GENERAL[spare++ % GENERAL.length];
        const [cover, ...gallery] = await Promise.all(pick.map(store));
        await FoodRestaurant.updateOne({ _id: r._id }, { $set: { coverImage: cover, galleryImages: gallery } });
        n += 1;
        console.log(`${r.restaurantName}: ${pick[0]}`);
    }
    console.log(`Gave ${n} restaurant(s) a photo.`);
    await disconnectMongo();
};

run().catch((err) => { console.error(err.message); process.exit(1); });
