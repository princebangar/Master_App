/**
 * Dev-only: gives each seeded item brand a product photo (Wikimedia Commons, generic food/drink pictures, NOT the brand's own logo),
 * square-cropped and stored via the file storage (converted to WebP there). Replaces the placeholder tile logos.
 * Replace them from admin > Item Brands with the real logos. Run: node scripts/seedItemBrandLogos.js
 */
import 'dotenv/config';
import sharp from 'sharp';
import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { FoodItemBrand } from '../src/verticals/food/domains/menu/itemBrand.model.js';
import { fileStorage } from '../src/core/files/storage.js';

const PHOTO = {
    "amul": "https://thumb.wikimedia.org/wikipedia/commons/thumb/3/30/Milk_bottle_and_two_doughnuts.jpg/960px-Milk_bottle_and_two_doughnuts.jpg",
    "haldiram's": "https://thumb.wikimedia.org/wikipedia/commons/thumb/e/e3/A_tray_full_of_Indian_sweets_mithai_desserts_c.jpg/960px-A_tray_full_of_Indian_sweets_mithai_desserts_c.jpg",
    "ching's secret": "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a0/Tasty_hakka_noodles_image.jpg/960px-Tasty_hakka_noodles_image.jpg",
    "nescafé": "https://thumb.wikimedia.org/wikipedia/commons/thumb/e/e4/Latte_and_dark_coffee.jpg/960px-Latte_and_dark_coffee.jpg",
    "lipton": "https://upload.wikimedia.org/wikipedia/commons/f/f3/Glass_of_iced_tea_-_Evan_Swigart.jpg",
    "coca-cola": "https://thumb.wikimedia.org/wikipedia/commons/thumb/2/23/Glass_of_Cola.jpg/960px-Glass_of_Cola.jpg",
    "oreo": "https://thumb.wikimedia.org/wikipedia/commons/thumb/3/3e/Oreo-Two-Cookies.jpg/960px-Oreo-Two-Cookies.jpg",
    "cadbury": "https://thumb.wikimedia.org/wikipedia/commons/thumb/5/54/2020-02-23_02_26_30_A_Ghirardelli_Milk_Chocolate_Caramel_Square_broken_into_two_pieces_in_the_Parkway_Village_section_of_Ewing_Township%2C_Mercer_County%2C_New_Jersey.jpg/960px-thumbnail.jpg",
    "mccain": "https://thumb.wikimedia.org/wikipedia/commons/thumb/8/8e/Truffle_oil_french_fries_%2833024792848%29.jpg/960px-Truffle_oil_french_fries_%2833024792848%29.jpg",
    "venky's": "https://thumb.wikimedia.org/wikipedia/commons/thumb/1/12/Impossible_chicken_nuggets_3.jpg/960px-Impossible_chicken_nuggets_3.jpg",
};
const UA = { 'User-Agent': 'SuperAppSeed/1.0 (dev seed)' };

const run = async () => {
    if (config.nodeEnv === 'production') throw new Error('Development only');
    await connectMongo();
    for (const brand of await FoodItemBrand.find({ deletedAt: null })) {
        const src = PHOTO[brand.nameNormalized];
        if (!src) continue;
        const res = await fetch(src, { headers: UA });
        if (!res.ok) { console.log(brand.name, 'download failed', res.status); continue; }
        const img = await sharp(Buffer.from(await res.arrayBuffer())).resize(400, 400, { fit: 'cover' }).jpeg({ quality: 85 }).toBuffer();
        const { url } = await fileStorage.put({ buffer: img, folder: 'item-brands', visibility: 'public' });
        brand.logo = url;
        await brand.save();
        console.log(brand.name, url);
    }
    await disconnectMongo();
};
run().catch((err) => { console.error(err.message); process.exit(1); });
