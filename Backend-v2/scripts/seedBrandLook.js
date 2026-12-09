import sharp from 'sharp';
import mongoose from 'mongoose';
import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { PlatformProfile } from '../src/core/settings/platformProfile.model.js';
import { fileStorage } from '../src/core/files/storage.js';

/**
 * Dev-only: sets the partner app colours to the Aodo logo's (Master settings > Partner app) and gives the test owner's
 * restaurant a logo (a steaming bowl in those colours).
 *   node scripts/seedBrandLook.js <ownerPhone>
 */
const COLORS = { primaryColor: '#00A3A3', headerColorFrom: '#0F403A', headerColorTo: '#176B62' };
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#00A3A3"/><stop offset="1" stop-color="#0F403A"/></linearGradient></defs>
<rect width="512" height="512" rx="112" fill="url(#g)"/>
<g fill="none" stroke="#FFFF00" stroke-width="16" stroke-linecap="round">
<path d="M196 150c-22 24 22 40 0 68"/><path d="M256 126c-26 28 26 48 0 82"/><path d="M316 150c-22 24 22 40 0 68"/></g>
<path d="M92 262h328c0 84-62 150-164 150S92 346 92 262z" fill="#FFFFFF"/>
<rect x="72" y="244" width="368" height="28" rx="14" fill="#2FAC82"/>
<circle cx="256" cy="346" r="16" fill="#00A3A3" opacity=".25"/>
</svg>`;

const run = async () => {
    if (config.nodeEnv === 'production') throw new Error('Development only');
    const phone = process.argv[2];
    if (!phone) throw new Error('Usage: node scripts/seedBrandLook.js <ownerPhone>');
    await connectMongo();
    await PlatformProfile.findOneAndUpdate({ _id: 'platform' }, { $set: Object.fromEntries(Object.entries(COLORS).map(([k, v]) => [`partnerApp.${k}`, v])) }, { upsert: true, setDefaultsOnInsert: true });
    const png = await sharp(Buffer.from(SVG)).png().toBuffer();
    const { url } = await fileStorage.put({ buffer: png, folder: 'restaurant-profile', visibility: 'public' });
    const db = mongoose.connection.db;
    const a = await db.collection('food_restaurants').updateMany({ ownerPhone: phone }, { $set: { profileImage: url } });
    const b = await db.collection('food_restaurant_brands').updateMany({ ownerPhone: phone }, { $set: { logo: url } });
    const ids = (await db.collection('food_restaurants').find({ ownerPhone: phone }).project({ _id: 1 }).toArray()).map((r) => r._id);
    const c = await db.collection('food_outlets').updateMany({ restaurantId: { $in: ids } }, { $set: { logo: url } }).catch(() => ({ matchedCount: 'n/a' }));
    console.log({ url, restaurants: a.modifiedCount, brands: b.modifiedCount, outlets: c.modifiedCount ?? c.matchedCount, ...COLORS });
    await disconnectMongo();
};
run().catch((err) => { console.error(err.message); process.exit(1); });
