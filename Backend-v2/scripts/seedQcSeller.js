/**
 * Dev-only: one APPROVED Quick Commerce seller, so the seller app can sign in as a store straight away.
 *   node scripts/seedQcSeller.js 6666666666            add it (a number that already has a store is left alone and reported)
 *   node scripts/seedQcSeller.js 6666666666 --remove   take it out again
 * Sign in on the partner app with that number and the dev OTP (OTP_FIXED_CODE in .env, 1234). The details are made up.
 */
import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { QCSeller as QCRestaurant } from '../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { approveAll } from '../src/core/partners/documentChecks.js';

if (config.nodeEnv === 'production') { console.error('Dev only: refused in production.'); process.exit(1); }

const phone = String(process.argv[2] || '').replace(/\D/g, '').slice(-10);
const remove = process.argv.includes('--remove');
if (!/^[6-9]\d{9}$/.test(phone)) { console.error('Give a 10-digit mobile number that starts with 6-9, e.g. 6666666666'); process.exit(1); }

await connectMongo();
try {
    const existing = await QCRestaurant.findOne({ ownerPhoneLast10: phone, deletedAt: null }).select('restaurantName status').lean();
    if (remove) {
        const r = await QCRestaurant.deleteOne({ ownerPhoneLast10: phone, restaurantName: 'Demo Seller Store' });
        console.log(r.deletedCount ? `Removed the demo seller on ${phone}.` : 'Nothing to remove (only the seller this script made is removed).');
    } else if (existing) {
        console.log(`${phone} already has a store: "${existing.restaurantName}" (${existing.status}). Nothing changed.`);
    } else if (await FoodRestaurant.exists({ ownerPhoneLast10: phone, deletedAt: null })) {
        console.error(`${phone} belongs to a Food restaurant: a number is one kind of partner. Use another number.`);
        process.exitCode = 1;
    } else {
        const now = new Date();
        const doc = await QCRestaurant.create({
            restaurantName: 'Demo Seller Store', storeType: 'grocery', description: 'Daily groceries and household items.',
            ownerName: 'Demo Seller', ownerEmail: `seller${phone}@example.com`, ownerPhone: phone, primaryContactNumber: phone,
            pureVegRestaurant: false, openingTime: '08:00', closingTime: '22:00', estimatedDeliveryTime: '30 mins',
            location: { type: 'Point', coordinates: [75.8937, 22.7533], latitude: 22.7533, longitude: 75.8937, addressLine1: '56, Scheme 74, Vijay Nagar', area: 'Vijay Nagar', city: 'Indore', state: 'Madhya Pradesh', pincode: '452010', formattedAddress: '56, Scheme 74, Vijay Nagar, Indore' },
            panNumber: 'ABCDE1234F', nameOnPan: 'Demo Seller', gstRegistered: false, fssaiNumber: '12345678901234', fssaiExpiry: new Date('2030-12-31'),
            bankName: 'HDFC Bank', accountHolderName: 'Demo Seller', accountNumber: '50492166730100', ifscCode: 'HDFC0001234', accountType: 'savings',
            status: 'approved', approvedAt: now, applicationSubmittedAt: now, termsAcceptedAt: now, isAcceptingOrders: true,
            documentChecks: approveAll({}, { at: now }),
        });
        console.log(`Created and approved: "${doc.restaurantName}" (id ${doc._id}) on ${phone}. Sign in with the dev OTP.`);
    }
} finally {
    await disconnectMongo();
}
