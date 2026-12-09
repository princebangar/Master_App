/**
 * Dev-only: puts real photos on the demo grocery products (replaces the generated tiles).
 *   node scripts/seedQcGroceryPhotos.js <folder with map.json + jpgs> [sellerPhone=6666666666]
 * map.json is { "<product name>": { "f": "<file in the folder>" } }. Each photo is fitted (never cropped) onto a white square and stored
 * as HD WebP, so product cards (which fill the picture area) show the whole item.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { QCSeller } from '../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { QCItem } from '../src/verticals/quickCommerce/domains/menu/food.model.js';
import { fileStorage } from '../src/core/files/storage.js';

if (config.nodeEnv === 'production') { console.error('Dev only: refused in production.'); process.exit(1); }
const dir = process.argv[2];
const phone = process.argv[3] || '6666666666';
if (!dir) { console.error('Usage: node scripts/seedQcGroceryPhotos.js <folder> [sellerPhone]'); process.exit(1); }
const map = JSON.parse(await fs.readFile(path.join(dir, 'map.json'), 'utf8'));

await connectMongo();
try {
    const store = await QCSeller.findOne({ ownerPhoneLast10: phone, deletedAt: null }).select('_id').lean();
    if (!store) throw new Error(`No QC seller on ${phone}`);
    let n = 0, missing = 0;
    for (const [name, v] of Object.entries(map)) {
        const item = await QCItem.findOne({ restaurantId: store._id, name }).select('_id').lean();
        if (!item) { missing += 1; continue; }
        const png = await sharp(path.join(dir, v.f)).rotate()
            .resize({ width: 1000, height: 1000, fit: 'contain', background: '#ffffff' }).flatten({ background: '#ffffff' }).png().toBuffer();
        const { url } = await fileStorage.put({ buffer: png, folder: 'qc/products', visibility: 'public', hd: true });
        await QCItem.updateOne({ _id: item._id }, { $set: { image: url } });
        n += 1;
    }
    console.log(`Photos set on ${n} products (${missing} names not found).`);
} finally {
    await disconnectMongo();
}
