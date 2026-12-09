import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { FoodCategory } from '../src/verticals/food/domains/menu/category.model.js';
import { FoodItem } from '../src/verticals/food/domains/menu/food.model.js';
import { FoodAddon } from '../src/verticals/food/domains/menu/addon.model.js';
import { fileStorage } from '../src/core/files/storage.js';

/**
 * Dev-only: gives every category, dish and add-on that has no picture a fitting food photo from Frontend/public/food
 * (stored for real as WebP, public), so the Inventory screens are not full of blank tiles.
 *   node scripts/seedMenuPhotos.js            fill the empty ones
 *   node scripts/seedMenuPhotos.js --force    replace every picture
 * The first keyword that matches the name wins; anything else rotates through the general pictures.
 */
const PHOTOS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../Frontend/public/food');

const BY_NAME = [
    [/paneer|tikka|masala|curry|main course|dal|sabzi|veg main/i, 'paneer_tikka_masala.png'],
    [/biryani|rice|combo|bread|thali/i, 'chicken_biryani_deluxe.png'],
    [/kulcha|naan|roti|paratha/i, 'masala_kulcha.png'],
    [/fish|sea|prawn/i, 'fish_curry_kerala.png'],
    [/mushroom|manchurian|chinese|noodle|wok/i, 'mushroom_manchurian.png'],
    [/fried rice/i, 'chicken_fried_rice.png'],
    [/starter|snack|65|chilly|fry|kebab|wings/i, 'chicken_65_crispy.png'],
    [/dessert|beverage|sweet|drink|shake|lassi|soda/i, 'masala_kulcha.png'],
];
// food1.jpeg and food2.jpeg are advertising billboards, not dishes, so they are never used.
const GENERAL = ['chicken_biryani_sp_1.png', 'kamju_biryani_1.png', 'rambo_biryani_1.png', 'natu_kodi_biryani_1.png', 'wings_biryani_1.png', 'mutton_biryani_royal.png', 'prawns_biryani_spicy.png', 'chicken_snack_chilly_1.png'];

const run = async () => {
    if (config.nodeEnv === 'production') throw new Error('seedMenuPhotos is for development only and refuses to run in production');
    const force = process.argv.includes('--force');
    await connectMongo();
    const stored = new Map();
    const store = async (file) => {
        if (!stored.has(file)) stored.set(file, (await fileStorage.put({ buffer: await fs.readFile(path.join(PHOTOS, file)), folder: 'menu/photos', visibility: 'public' })).url);
        return stored.get(file);
    };
    let spare = 0;
    const pick = (name) => BY_NAME.find(([re]) => re.test(name || ''))?.[1] || GENERAL[spare++ % GENERAL.length];

    // A picture that is empty, or only a web-app path like /food/x.png (which a phone cannot open), gets a stored one. A web-app path keeps its own photo.
    const needs = (v) => !v || v.startsWith('/food/');
    const fileFor = async (current, name) => {
        const own = typeof current === 'string' ? path.basename(current) : '';
        if ((current || '').startsWith('/food/') && await fs.access(path.join(PHOTOS, own)).then(() => true, () => false)) return own;
        return pick(name);
    };

    const fill = async (Model, label) => {
        const rows = await Model.find({}).select('name image').lean();
        let n = 0;
        for (const r of rows) {
            if (!force && !needs(r.image)) continue;
            const file = await fileFor(r.image, r.name);
            await Model.updateOne({ _id: r._id }, { $set: { image: await store(file) } });
            console.log(`${label}: ${r.name} -> ${file}`);
            n += 1;
        }
        return n;
    };

    // An add-on keeps its text in `draft` (what the owner typed) and, once approved, `published` (what customers see): both get the picture.
    const fillAddons = async () => {
        const rows = await FoodAddon.find({ isDeleted: { $ne: true } }).select('draft published').lean();
        let n = 0;
        for (const r of rows) {
            const cur = r.published?.image || r.draft?.image;
            if (!force && !needs(cur)) continue;
            const name = r.published?.name || r.draft?.name;
            const file = await fileFor(cur, name);
            const url = await store(file);
            await FoodAddon.updateOne({ _id: r._id }, { $set: { 'draft.image': url, ...(r.published ? { 'published.image': url } : {}) } });
            console.log(`add-on: ${name} -> ${file}`);
            n += 1;
        }
        return n;
    };

    const c = await fill(FoodCategory, 'category');
    const i = await fill(FoodItem, 'item');
    const a = await fillAddons();
    console.log(`Gave ${c} categories, ${i} items and ${a} add-ons a photo.`);
    await disconnectMongo();
};

run().catch((err) => { console.error(err.message); process.exit(1); });
