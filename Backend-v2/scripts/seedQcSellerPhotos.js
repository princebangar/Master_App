/**
 * Dev-only: gives every QC seller that has no store picture a cover (collage of its own product photos) and a logo (coloured initials tile).
 *   node scripts/seedQcSellerPhotos.js           only sellers without a cover/logo
 *   node scripts/seedQcSellerPhotos.js --force   redo all
 */
import sharp from 'sharp';
import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { QCSeller } from '../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { QCItem } from '../src/verticals/quickCommerce/domains/menu/food.model.js';
import { fileStorage } from '../src/core/files/storage.js';

if (config.nodeEnv === 'production') { console.error('Dev only: refused in production.'); process.exit(1); }
const force = process.argv.includes('--force');
const COLORS = ['#0F766E', '#B45309', '#1D4ED8', '#15803D', '#9333EA', '#BE123C'];
const keyOf = (url) => /\/api\/v1\/files\/(public\/.+)$/.exec(String(url || ''))?.[1];

await connectMongo();
try {
    const sellers = await QCSeller.find({ deletedAt: null }).select('restaurantName coverImage profileImage').lean();
    let n = 0;
    for (const [i, s] of sellers.entries()) {
        if (!force && s.coverImage && s.profileImage) continue;
        const items = await QCItem.find({ restaurantId: s._id, deletedAt: null, image: { $nin: [null, ''] } }).select('image').limit(40).lean();
        const tiles = [];
        for (const it of items.sort(() => Math.random() - 0.5)) {
            const key = keyOf(it.image);
            if (!key) continue;
            try { tiles.push((await fileStorage.readPublic(key)).buffer); } catch { /* skip missing file */ }
            if (tiles.length === 4) break;
        }
        const set = {};
        if (tiles.length) {
            const W = 400;
            const parts = await Promise.all(tiles.map(async (b, k) => ({ input: await sharp(b).resize(W, 600, { fit: 'contain', background: '#ffffff' }).flatten({ background: '#fff' }).png().toBuffer(), left: k * W, top: 0 })));
            const cover = await sharp({ create: { width: W * 4, height: 600, channels: 3, background: '#ffffff' } }).composite(parts).png().toBuffer();
            set.coverImage = (await fileStorage.put({ buffer: cover, folder: 'qc/stores', visibility: 'public', hd: true })).url;
        }
        const initials = s.restaurantName.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="${COLORS[i % COLORS.length]}"/><text x="256" y="330" font-family="Arial,sans-serif" font-size="210" font-weight="700" fill="#fff" text-anchor="middle">${initials}</text></svg>`;
        set.profileImage = (await fileStorage.put({ buffer: await sharp(Buffer.from(svg)).png().toBuffer(), folder: 'qc/stores', visibility: 'public' })).url;
        await QCSeller.updateOne({ _id: s._id }, { $set: set });
        n += 1;
        console.log(`${s.restaurantName}: cover from ${tiles.length} product photos, logo ${initials}`);
    }
    console.log(`Updated ${n} sellers.`);
} finally {
    await disconnectMongo();
}
