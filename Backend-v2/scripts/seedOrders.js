import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { FoodDeliveryPartner } from '../src/verticals/food/domains/delivery/deliveryPartner.model.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodItem } from '../src/verticals/food/domains/menu/food.model.js';
import { FoodOrder } from '../src/engines/commerce/orders/order.model.js';
import { createSettlementService } from '../src/verticals/food/domains/orders/settlement.service.js';
import { postEntries, toPaise } from '../src/core/ledger/ledger.js';
import { LedgerEntry } from '../src/core/ledger/ledger.js';

/**
 * Dev-only: demo customers, riders and ~48 orders over the last two weeks, so Orders, Customers, Riders, Finance and the
 * reports have something to show. Run "npm run seed:restaurants" and "npm run seed:menu" first.
 *   npm run seed:orders              add them (does nothing if they are already there)
 *   npm run seed:orders -- --remove  take exactly these out again, with their ledger entries and wallet credits
 *
 * Delivered orders are settled through the real settlement service, so the ledger, the restaurant wallets and the rider
 * wallets carry real postings. Everything here is made up (names, phones 99000xxxxx, addresses are real Indore areas).
 */
// `--phone 6268204871` seeds the orders onto the restaurants of that owner instead of the demo restaurants (own tag, so it can be removed on its own).
const phoneArg = (() => { const i = process.argv.indexOf('--phone'); return i > -1 ? String(process.argv[i + 1] || '').replace(/\D/g, '').slice(-10) : ''; })();
const TAG = phoneArg ? 'seed:perf' : 'seed:demo';
const RIDER_PHONE = (i) => `99100000${String(i).padStart(2, '0')}`;
const CUSTOMER_PHONE = (i) => `99000000${String(i).padStart(2, '0')}`;

const CUSTOMERS = [
    ['Aarav Sharma', 'Vijay Nagar', 22.7533, 75.8937], ['Diya Patel', 'Palasia', 22.7244, 75.8839], ['Rohan Verma', 'Bhawarkua', 22.6895, 75.8577],
    ['Ananya Joshi', 'Saket Nagar', 22.7196, 75.887], ['Kabir Khan', 'Scheme 54', 22.7456, 75.8934], ['Meera Iyer', 'Sudama Nagar', 22.7002, 75.8512],
    ['Vikram Singh', 'AB Road', 22.7312, 75.8821], ['Isha Gupta', 'Rajwada', 22.7186, 75.8577],
];
const RIDERS = [['Raju Yadav', true], ['Sunil Kumar', true], ['Imran Ali', false], ['Deepak Rao', false]];

// small deterministic generator, so a re-run after --remove gives the same demo
let state = 20261028;
const rnd = () => { state = (state * 1664525 + 1013904223) % 4294967296; return state / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const r2 = (n) => Math.round(n * 100) / 100;

const COMMENTS = ['Piping hot and on time.', 'Tasty, packing was neat.', 'Good portion size.', 'Delivery was quick.', 'Could be spicier.', 'Loved it!'];
// delivered orders spread over the last 14 days, a few cancelled, and a handful still moving right now
const PLAN = [
    ...Array(31).fill('delivered'), ...Array(5).fill('cancelled_by_user'), ...Array(4).fill('cancelled_by_restaurant'),
    'created', 'created', 'confirmed', 'confirmed', 'preparing', 'preparing', 'ready_for_pickup', 'picked_up',
];

const run = async () => {
    if (config.nodeEnv === 'production') throw new Error('seed:orders is for development only and refuses to run in production');
    const remove = process.argv.includes('--remove');
    await connectMongo();

    const demoOrders = await FoodOrder.find({ note: TAG }).select('_id').lean();
    if (remove) {
        const ids = demoOrders.map((o) => o._id);
        const riders = await FoodDeliveryPartner.find({ phone: { $in: RIDERS.map((_, i) => RIDER_PHONE(i + 1)) } }).select('_id').lean();
        const users = await Customer.find({ phone: { $in: CUSTOMERS.map((_, i) => CUSTOMER_PHONE(i + 1)) } }).select('_id').lean();
        const restaurants = await FoodRestaurant.distinct('_id', { _id: { $in: await FoodOrder.distinct('restaurantId', { _id: { $in: ids } }) } });
        const { Wallet, WalletTransaction } = await import('../src/core/wallet/wallet.js');
        const ledger = await LedgerEntry.deleteMany({ orderId: { $in: ids } });
        const owners = [...riders.map((x) => x._id), ...restaurants];
        const tx = await WalletTransaction.deleteMany({ orderId: { $in: ids } });
        // wallets of the demo riders existed only for this; restaurants' wallets are recomputed from what remains
        await Wallet.deleteMany({ ownerId: { $in: riders.map((x) => x._id) } });
        const orders = await FoodOrder.deleteMany({ _id: { $in: ids } });
        await FoodDeliveryPartner.deleteMany({ _id: { $in: riders.map((x) => x._id) } });
        await Customer.deleteMany({ _id: { $in: users.map((x) => x._id) } });
        console.log(`Removed ${orders.deletedCount} order(s), ${ledger.deletedCount} ledger entr(ies), ${tx.deletedCount} wallet transaction(s), ${riders.length} rider(s), ${users.length} customer(s).`);
        if (restaurants.length && owners.length) console.log('Note: restaurant wallet balances still hold the removed demo credits; clear them from the Wallet screens if needed.');
        return;
    }
    if (demoOrders.length) { console.log(`Already seeded: ${demoOrders.length} demo orders. Use -- --remove first to start again.`); return; }

    const restaurants = await FoodRestaurant.find(phoneArg ? { status: 'approved', deletedAt: null, ownerPhoneLast10: phoneArg } : { status: 'approved', deletedAt: null, ownerPhone: /^97700100/ }).lean();
    if (!restaurants.length) throw new Error('The seeded restaurants are not there. Run "npm run seed:restaurants" and "npm run seed:menu" first.');
    const dishesBy = new Map();
    for (const r of restaurants) {
        const items = await FoodItem.find({ restaurantId: r._id, approvalStatus: 'approved', isActive: true }).lean();
        if (items.length) dishesBy.set(String(r._id), items);
    }
    const usable = restaurants.filter((r) => dishesBy.has(String(r._id)));
    if (!usable.length) throw new Error('The seeded restaurants have no dishes. Run "npm run seed:menu" first.');

    // people
    const customers = [];
    for (const [i, [name, area, lat, lng]] of CUSTOMERS.entries()) {
        let c = await Customer.findOne({ phone: CUSTOMER_PHONE(i + 1) });
        if (!c) {
            c = await Customer.create({
                phone: CUSTOMER_PHONE(i + 1), name, email: `${name.split(' ')[0].toLowerCase()}@demo.superapp.dev`, isVerified: true,
                addresses: [{ label: 'Home', street: `${10 + i}, ${area}`, city: 'Indore', state: 'Madhya Pradesh', zipCode: '452001', phone: CUSTOMER_PHONE(i + 1), isDefault: true, location: { type: 'Point', coordinates: [lng, lat] } }],
            });
        }
        customers.push({ c, area, lat, lng });
    }
    const riders = [];
    for (const [i, [name, online]] of RIDERS.entries()) {
        let p = await FoodDeliveryPartner.findOne({ phone: RIDER_PHONE(i + 1) });
        if (!p) p = await FoodDeliveryPartner.create({ phone: RIDER_PHONE(i + 1), name, status: 'approved', isOnline: online, city: 'Indore', state: 'Madhya Pradesh', vehicleType: 'bike', vehicleNumber: `MP09 ZZ ${1000 + i}`, ...(online ? { location: { type: 'Point', coordinates: [75.8577 + i * 0.01, 22.7186 + i * 0.01] }, lastLocationAt: new Date() } : {}) });
        riders.push(p);
    }

    const settlement = createSettlementService();
    const now = Date.now();
    const DAY = 86_400_000;
    const plan = [...PLAN].sort(() => rnd() - 0.5);
    let delivered = 0; let cancelled = 0; let live = 0; let settled = 0;

    for (const [n, status] of plan.entries()) {
        const rest = pick(usable);
        const dishes = dishesBy.get(String(rest._id));
        const lines = [...new Set(Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(dishes)))].map((d) => ({ d, qty: 1 + Math.floor(rnd() * 2) }));
        const isLive = !['delivered', 'cancelled_by_user', 'cancelled_by_restaurant'].includes(status);
        const createdAt = new Date(isLive ? now - (5 + Math.floor(rnd() * 40)) * 60_000 : now - rnd() * 14 * DAY);
        const items = lines.map(({ d, qty }) => ({ itemId: String(d._id), name: d.name, price: d.price, quantity: qty, ...(d.foodType ? { foodType: d.foodType } : {}) }));
        const subtotal = r2(lines.reduce((s, { d, qty }) => s + d.price * qty, 0));
        const packagingFee = r2(lines.reduce((s, { d, qty }) => s + (d.packagingCharge?.isEnabled ? d.packagingCharge.amount * Math.ceil(qty / (d.packagingCharge.unitsPerCharge || 1)) : 0), 0));
        const tax = r2(subtotal * 0.05);
        const deliveryFee = subtotal >= 500 ? 0 : pick([25, 35, 45]);
        const platformFee = 6; const platformFeeGst = r2(platformFee * 0.18);
        const coupon = rnd() < 0.2;
        const discount = coupon ? Math.min(100, r2(subtotal * 0.1)) : 0;
        const total = r2(subtotal + tax + packagingFee + deliveryFee + platformFee + platformFeeGst - discount);
        const pct = Number(rest.commissionPercent) || 0;
        const method = rnd() < 0.4 ? 'cash' : 'razorpay';
        const cust = pick(customers);
        const rider = pick(riders.filter((x) => x.isOnline || !isLive));
        const withRider = ['delivered', 'ready_for_pickup', 'picked_up'].includes(status);
        const payout = withRider ? pick([38, 42, 48, 55]) : 0;
        const cancelled_ = status.startsWith('cancelled');
        const at = (min) => new Date(createdAt.getTime() + min * 60_000);
        const trail = ['created', 'confirmed', 'preparing', 'ready_for_pickup', 'picked_up', 'delivered'];
        const upto = status === 'delivered' ? 6 : trail.indexOf(status) + 1;
        const history = cancelled_
            ? [{ at: createdAt, byRole: 'USER', to: 'created' }, { at: at(3), byRole: status === 'cancelled_by_user' ? 'USER' : 'RESTAURANT', from: 'created', to: status }]
            : trail.slice(0, upto).map((to, i) => ({ at: at(i * 8), byRole: i === 0 ? 'USER' : i < 4 ? 'RESTAURANT' : 'DELIVERY_PARTNER', from: i ? trail[i - 1] : undefined, to }));
        const paidOnline = method === 'razorpay';
        const payStatus = cancelled_ ? (paidOnline ? 'refunded' : 'cod_pending') : status === 'delivered' ? 'paid' : (paidOnline ? 'paid' : 'cod_pending');
        const order = await FoodOrder.create({
            userId: cust.c._id, restaurantId: rest._id, zoneId: rest.zoneId, customerName: cust.c.name, customerPhone: cust.c.phone,
            items, note: TAG, orderStatus: status, createdAt, updatedAt: history[history.length - 1].at,
            deliveryAddress: { street: `${10 + customers.indexOf(cust)}, ${cust.area}`, city: 'Indore', state: 'Madhya Pradesh', zipCode: '452001', location: { type: 'Point', coordinates: [cust.lng, cust.lat] } },
            pricing: {
                subtotal, tax, packagingFee, deliveryFee, platformFee, platformFeeGst, platformFeeGstRate: 18, gstRate: 5, discount, discountFundedByPlatform: coupon, couponCode: coupon ? 'WELCOME10' : null,
                restaurantCommission: r2(subtotal * pct / 100), commissionableAmount: subtotal, packagingMode: 'RESTAURANT', monetizationMode: 'commission', totalBeforeTip: total, total,
            },
            payment: {
                method, status: payStatus, amountDue: 0,
                ...(paidOnline ? { razorpay: { orderId: `order_demo_${n}`, paymentId: `pay_demo_${n}` } } : {}),
                ...(cancelled_ && paidOnline ? { refund: { status: 'processed', amount: total, refundId: `rfnd_demo_${n}`, processedAt: at(4) } } : {}),
            },
            statusHistory: history,
            ...(cancelled_ ? { cancelledBy: status === 'cancelled_by_user' ? 'user' : 'restaurant', cancelledAt: at(3), cancellationReason: status === 'cancelled_by_user' ? 'Changed my mind' : pick(['Item not available', 'Kitchen is too busy']) } : {}),
            ...(withRider ? { dispatch: { status: 'accepted', deliveryPartnerId: rider._id, assignedAt: at(10), acceptedAt: at(11) } } : {}),
            ...(status === 'delivered' || status === 'picked_up' ? { deliveryState: { status: status === 'delivered' ? 'delivered' : 'picked_up', pickedUpAt: at(32), deliveredAt: status === 'delivered' ? at(48) : null } } : {}),
            ...(withRider ? { riderBasePay: payout - 8, riderDeliveryFeeShare: 8, riderTotalPayout: payout, riderEarning: payout } : {}),
            ...(status === 'delivered' && rnd() < 0.55 ? { ratings: { restaurant: { rating: 3 + Math.floor(rnd() * 3), comment: pick(COMMENTS) }, deliveryPartner: { rating: 4 + Math.floor(rnd() * 2) } } } : {}),
        });

        if (cancelled_) cancelled += 1; else if (isLive) live += 1; else delivered += 1;

        // money, as the real flow would have booked it
        const totalP = toPaise(total);
        if (paidOnline && (status === 'delivered' || cancelled_ || ['picked_up', 'ready_for_pickup', 'preparing', 'confirmed', 'created'].includes(status))) {
            await postEntries(`pay:${order._id}`, 'order.payment', [{ account: 'gateway', direction: 'debit', amountPaise: totalP }, { account: 'escrow', direction: 'credit', amountPaise: totalP }], { orderId: order._id, meta: { source: 'seed', paymentId: `pay_demo_${n}` } });
        }
        if (cancelled_ && paidOnline) {
            await postEntries(`refund:${order._id}:0`, 'order.refund', [{ account: 'escrow', direction: 'debit', amountPaise: totalP }, { account: 'gateway', direction: 'credit', amountPaise: totalP }], { orderId: order._id, meta: { reason: 'seed' } });
        }
        if (status === 'delivered') {
            if (!paidOnline) await FoodDeliveryPartner.updateOne({ _id: rider._id }, { $inc: { cashInHand: total } });
            if ((await settlement.settleOrder(order._id)).settled) settled += 1;
        }
    }

    const per = await FoodOrder.aggregate([{ $match: { note: TAG } }, { $group: { _id: '$orderStatus', n: { $sum: 1 } } }]);
    console.log(`Customers: ${customers.length}. Riders: ${riders.length}. Orders: ${plan.length} (${delivered} delivered, ${cancelled} cancelled, ${live} in progress). Settled through the ledger: ${settled}.`);
    console.log('By status:', per.map((x) => `${x._id}=${x.n}`).join(', '));
};

run()
    .catch((err) => { console.error(err.message); process.exitCode = 1; })
    .finally(() => disconnectMongo());
