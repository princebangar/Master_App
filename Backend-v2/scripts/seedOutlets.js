import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodBrand } from '../src/verticals/food/domains/restaurants/brand.model.js';
import { FoodZone } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { buildOutletDocument, nextOutletCode } from '../src/verticals/food/domains/restaurants/outletForm.js';
import { detectZoneId } from '../src/core/zones/geo.js';
import { fileStorage } from '../src/core/files/storage.js';
import { FoodOrder } from '../src/engines/commerce/orders/order.model.js';
import { ORDER_STATUS } from '../src/engines/commerce/orders/orderStatus.js';
import { sessions } from '../src/core/auth/sessions.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Dev-only: three outlets for the owner who signs in with 6268204871, built exactly as the outlet form builds them.
 *   node scripts/seedOutlets.js             add them (safe to run again: an outlet that exists is left alone)
 *   node scripts/seedOutlets.js --remove    take exactly these three out again
 *
 * The owner's existing restaurant on that number becomes the brand (named after it) and its first outlet; the three new ones are
 * approved and active, two online and one offline, so the Outlets list shows every state. Photos are the food pictures shipped in
 * Frontend/public/food. The business papers (PAN, bank ...) are copied from the owner's existing restaurant.
 */
const PHONE = '6268204871';
const PHOTOS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../Frontend/public/food');
const img = (file) => file; // a file name in Frontend/public/food; run() stores it and swaps in the stored link
const OUTLETS = [
    {
        outletName: 'Vijay Nagar', addressLine1: 'Plot 56, Scheme 74, Near C21 Mall', area: 'Vijay Nagar', landmark: 'Opposite Satya Sai Square', pincode: '452010', latitude: 22.7533, longitude: 75.8937,
        contactNumber: '6268204871', mainImage: img('chicken_biryani_deluxe.png'), images: [img('mutton_biryani_royal.png'), img('chicken_65_crispy.png'), img('food1.jpeg')],
        isVeg: false, openingTime: '11:00', closingTime: '23:30', openDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
        deliveryRadiusKm: 7, estimatedDeliveryTimeMinutes: 35, cuisines: ['Biryani', 'North Indian', 'Mughlai'], online: true,
    },
    {
        outletName: 'Palasia', addressLine1: '12, Palasia Square, AB Road', area: 'Palasia', landmark: 'Near Gurunanak Chauraha', pincode: '452001', latitude: 22.7244, longitude: 75.8839,
        contactNumber: '6268204871', mainImage: img('paneer_tikka_masala.png'), images: [img('veg_biryani_aromatic.png'), img('masala_kulcha.png'), img('mushroom_manchurian.png')],
        isVeg: true, openingTime: '09:00', closingTime: '22:30', openDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
        deliveryRadiusKm: 5, estimatedDeliveryTimeMinutes: 30, cuisines: ['North Indian', 'Chinese', 'Snacks'], online: true,
    },
    {
        outletName: 'Bhawarkuan', addressLine1: '24, Bhawarkuan Main Road, Near IPS Academy', area: 'Bhawarkuan', landmark: 'Beside Rajeev Gandhi Chauraha', pincode: '452014', latitude: 22.6962, longitude: 75.8688,
        contactNumber: '6268204871', mainImage: img('food2.jpeg'), images: [img('chicken_fried_rice.png'), img('wings_biryani_1.png'), img('fish_curry_kerala.png')],
        isVeg: false, openingTime: '12:00', closingTime: '23:00', openDays: ['Monday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
        deliveryRadiusKm: 6, estimatedDeliveryTimeMinutes: 40, cuisines: ['Chinese', 'Biryani', 'Seafood'], online: false,
    },
];

const run = async () => {
    if (config.nodeEnv === 'production') throw new Error('seedOutlets is for development only and refuses to run in production');
    const remove = process.argv.includes('--remove');
    await connectMongo();
    await FoodRestaurant.init();
    await FoodBrand.init();

    const owner = await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE, deletedAt: null }).sort({ createdAt: 1 }).lean();
    if (!owner) throw new Error(`No restaurant has the owner phone ${PHONE}. Register it first, then run this again.`);
    const ownerBrand = owner.brandId ? await FoodBrand.findById(owner.brandId).lean() : null;
    const brandName = ownerBrand?.name || owner.restaurantName;

    if (remove) {
        const brand = await FoodBrand.findOne({ nameNormalized: brandName.toLowerCase().replace(/\s+/g, ' '), deletedAt: null }).lean();
        const names = OUTLETS.map((o) => `${brandName} - ${o.outletName}`);
        const res = await FoodRestaurant.deleteMany({ ownerPhoneLast10: PHONE, restaurantName: { $in: names }, ...(brand ? { brandId: brand._id } : {}) });
        console.log(`Removed ${res.deletedCount} seeded outlet(s). The restaurant "${brandName}" and its brand were left alone.`);
        return;
    }

    const zones = await FoodZone.find({ isActive: true }).lean();
    let brand = await FoodBrand.findOne({ nameNormalized: brandName.toLowerCase().replace(/\s+/g, ' '), deletedAt: null }).lean();
    if (!brand) brand = (await FoodBrand.create({ name: brandName, ownerName: owner.ownerName, ownerPhone: owner.ownerPhone, ownerEmail: owner.ownerEmail || '', description: owner.description || '' })).toObject();
    if (!owner.brandId) {
        await FoodRestaurant.updateOne({ _id: owner._id }, { $set: { brandId: brand._id, outletName: 'Main outlet', outletCode: owner.outletCode || await nextOutletCode() } });
    }

    // Pictures are stored for real (WebP, public) so every app and panel gets a full link, not a path that only the web build can open.
    const stored = new Map();
    const store = async (file) => {
        if (!stored.has(file)) stored.set(file, (await fileStorage.put({ buffer: await fs.readFile(path.join(PHOTOS, file)), folder: 'restaurant/outlets', visibility: 'public' })).url);
        return stored.get(file);
    };

    if (process.argv.includes('--drop-main')) {
        // The owner's original restaurant, closed the way the owner's "Delete account" closes it (kept for accounting, no longer listed or able to sign in).
        const main = await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE, deletedAt: null, outletName: { $in: ['', null, 'Main outlet'] }, restaurantName: brandName }).lean();
        if (main) {
            const done = [ORDER_STATUS.DELIVERED, ORDER_STATUS.CANCELLED_BY_USER, ORDER_STATUS.CANCELLED_BY_RESTAURANT, ORDER_STATUS.CANCELLED_BY_ADMIN];
            if (await FoodOrder.exists({ restaurantId: main._id, orderStatus: { $nin: done } })) throw new Error('The original restaurant has open orders; finish them first.');
            await FoodRestaurant.updateOne({ _id: main._id }, { $set: { deletedAt: new Date(), isAcceptingOrders: false, rejectionReason: 'Removed by the admin' } });
            await sessions.revokeAll(main._id, 'RESTAURANT');
            console.log(`Deleted the original restaurant "${main.restaurantName}" (${main.outletCode || 'no code'}).`);
        } else console.log('The original restaurant is already gone.');
    }

    let added = 0; let skipped = 0;
    for (const o0 of OUTLETS) {
        const o = { ...o0, mainImage: await store(o0.mainImage), images: await Promise.all(o0.images.map(store)) };
        const full = `${brandName} - ${o.outletName}`;
        const existing = await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE, restaurantName: full, deletedAt: null }).select('_id').lean();
        if (existing) {
            await FoodRestaurant.updateOne({ _id: existing._id }, { $set: { coverImage: o.mainImage, galleryImages: o.images, menuImages: o.images } });
            skipped += 1; continue;
        }
        const zoneId = detectZoneId(zones, [o.longitude, o.latitude]);
        if (!zoneId) { console.warn(`  ! ${o.outletName}: no zone covers its pin, skipped.`); continue; }
        const { online, ...form } = o;
        const doc = buildOutletDocument({
            form: { ...form, ownerName: owner.ownerName, ownerEmail: owner.ownerEmail || undefined, ownerPhone: owner.ownerPhone, city: 'Indore', state: 'Madhya Pradesh' },
            brand, sibling: owner, zoneId, outletCode: await nextOutletCode(),
        });
        await FoodRestaurant.create({ ...doc, status: 'approved', isAcceptingOrders: online, rating: 0, totalRatings: 0 });
        added += 1;
    }
    const rows = await FoodRestaurant.find({ brandId: brand._id, deletedAt: null }).sort({ outletCode: 1 }).lean();
    console.log(`Outlets: ${added} added, ${skipped} already there (their pictures were refreshed). Brand "${brandName}" now has ${rows.length} outlet(s):`);
    for (const r of rows) console.log(`  ${r.outletCode || '-'}  ${r.outletName}  [${r.status}, ${r.isAcceptingOrders === false ? 'offline' : 'online'}]`);
};

run()
    .catch((err) => { console.error(err.message); process.exitCode = 1; })
    .finally(() => disconnectMongo());
