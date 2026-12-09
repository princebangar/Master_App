/**
 * Dev-only: 5 more APPROVED grocery sellers in Indore, each with its own slice of the demo catalogue, so Dailyneeds in the customer app
 * lists several stores to choose from.
 *   node scripts/seedQcSellers.js            add (a seller whose number already has a store is left alone)
 *   node scripts/seedQcSellers.js --remove   remove exactly the sellers (and their products) this script made
 * Needs the demo seller from seedQcSeller.js + seedQcGrocery.js (6666666666): its products are copied (same pictures, same prices), so
 * nothing is generated twice. Safe to run again. Sign in on the partner app with a seller's number and the dev OTP.
 */
import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { QCSeller } from '../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { QCItem } from '../src/verticals/quickCommerce/domains/menu/food.model.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { approveAll } from '../src/core/partners/documentChecks.js';

if (config.nodeEnv === 'production') { console.error('Dev only: refused in production.'); process.exit(1); }
const remove = process.argv.includes('--remove');
const TAG = 'seedQcSellers';
const DEMO_PHONE = '6666666666';

// name, shop type, phone, owner, [lat, lng], area, pincode, address line, opens, closes, delivery time, which products (index modulo -> keeps ~70-90%)
const SELLERS = [
    ['Fresh Basket Kirana', 'kirana', '6666666661', 'Ramesh Patel', [22.7243, 75.8839], 'Old Palasia', '452018', '14, Old Palasia Main Road', '07:00', '22:30', '25 mins', 9],
    ['Daily Mart Supermarket', 'supermarket', '6666666662', 'Sunita Jain', [22.7533, 75.8937], 'Vijay Nagar', '452010', '102, Scheme 54, Vijay Nagar', '08:00', '23:00', '30 mins', 7],
    ['Apna Grocery Store', 'grocery', '6666666663', 'Mohit Verma', [22.7196, 75.8577], 'Rajwada', '452002', '8, Rajwada Chowk', '07:30', '21:30', '35 mins', 8],
    ['Green Leaf Organics', 'grocery', '6666666664', 'Anjali Sharma', [22.6919, 75.8627], 'Bhawarkuan', '452001', '27, Bhawarkuan Square', '09:00', '21:00', '30 mins', 6],
    ['Sapna Fresh Market', 'kirana', '6666666665', 'Deepak Agrawal', [22.7114, 75.8723], 'Sapna Sangeeta', '452001', '41, Sapna Sangeeta Road', '06:30', '22:00', '20 mins', 10],
];

await connectMongo();
try {
    if (remove) {
        const made = await QCSeller.find({ ownerPhoneLast10: { $in: SELLERS.map((s) => s[2]) }, restaurantName: { $in: SELLERS.map((s) => s[0]) } }).select('_id').lean();
        const ids = made.map((m) => m._id);
        const items = await QCItem.deleteMany({ restaurantId: { $in: ids }, sku: new RegExp(`^${TAG}-`) });
        const sellers = await QCSeller.deleteMany({ _id: { $in: ids } });
        console.log(`Removed ${sellers.deletedCount} sellers and ${items.deletedCount} products.`);
    } else {
        const demo = await QCSeller.findOne({ ownerPhoneLast10: DEMO_PHONE, deletedAt: null }).lean();
        if (!demo) { console.error('No demo seller. Run: node scripts/seedQcSeller.js 6666666666 && node scripts/seedQcGrocery.js'); process.exitCode = 1; }
        const products = demo ? await QCItem.find({ restaurantId: demo._id, deletedAt: null }).sort({ createdAt: 1 }).lean() : [];
        if (demo && !products.length) { console.error('The demo seller has no products. Run: node scripts/seedQcGrocery.js'); process.exitCode = 1; }
        else if (demo) {
            const now = new Date();
            for (const [name, storeType, phone, owner, [lat, lng], area, pincode, line, opens, closes, eta, skip] of SELLERS) {
                if (await QCSeller.exists({ ownerPhoneLast10: phone, deletedAt: null })) { console.log(`${phone} already has a store, skipped.`); continue; }
                if (await FoodRestaurant.exists({ ownerPhoneLast10: phone, deletedAt: null })) { console.log(`${phone} belongs to a Food restaurant, skipped.`); continue; }
                const seller = await QCSeller.create({
                    restaurantName: name, storeType, description: `${name}: groceries and daily needs, delivered fast.`,
                    ownerName: owner, ownerEmail: `seller${phone}@example.com`, ownerPhone: phone, primaryContactNumber: phone,
                    pureVegRestaurant: false, openingTime: opens, closingTime: closes, estimatedDeliveryTime: eta,
                    location: { type: 'Point', coordinates: [lng, lat], latitude: lat, longitude: lng, addressLine1: line, area, city: 'Indore', state: 'Madhya Pradesh', pincode, formattedAddress: `${line}, ${area}, Indore` },
                    panNumber: 'ABCDE1234F', nameOnPan: owner, gstRegistered: false, fssaiNumber: '12345678901234', fssaiExpiry: new Date('2030-12-31'),
                    bankName: 'HDFC Bank', accountHolderName: owner, accountNumber: '50492166730100', ifscCode: 'HDFC0001234', accountType: 'savings',
                    status: 'approved', approvedAt: now, applicationSubmittedAt: now, termsAcceptedAt: now, isAcceptingOrders: true, zoneId: demo.zoneId,
                    documentChecks: approveAll({}, { at: now }),
                });
                // each store carries most of the catalogue, minus every `skip`-th product, so no two stores look the same
                let n = 0;
                const docs = [];
                products.forEach((p, i) => {
                    if ((i + 1) % skip === 0) return;
                    n += 1;
                    const { _id, createdAt, updatedAt, __v, ...rest } = p;
                    docs.push({ ...rest, restaurantId: seller._id, sku: `${TAG}-${phone.slice(-1)}-${String(n).padStart(3, '0')}` });
                });
                await QCItem.insertMany(docs);
                console.log(`Created "${name}" (${storeType}, ${area}) on ${phone} with ${docs.length} products.`);
            }
        }
    }
} finally {
    await disconnectMongo();
}
