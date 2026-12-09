// LOCAL DEV ONLY: sets up a Quick Commerce world in the local dev database so one QC delivery can be driven through the rider app.
import 'dotenv/config';
import mongoose from 'mongoose';
import { QCDeliveryPartner } from './src/verticals/quickCommerce/domains/delivery/deliveryPartner.model.js';

const B = 'http://localhost:5000/api/v1';
const phase = process.argv[2] || 'setup';

const call = async (method, path, { token, body } = {}) => {
    const res = await fetch(B + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    let json = {}; try { json = await res.json(); } catch { /* empty */ }
    return { status: res.status, data: json.data, message: json.message, json };
};
const need = (r, ok, what) => {
    const good = Array.isArray(ok) ? ok.includes(r.status) : r.status === ok;
    console.log(`${good ? 'ok ' : 'XX '} ${what} -> ${r.status} ${good ? '' : (r.message || JSON.stringify(r.json).slice(0, 300))}`);
    if (!good) throw new Error(`step failed: ${what}`);
    return r;
};
const sq = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const otp = async (kind, phone) => {
    await call('POST', `/qc/auth/${kind}/request-otp`, { body: { phone } });
    return call('POST', `/qc/auth/${kind}/verify-otp`, { body: { phone, otp: '123456' } });
};

await mongoose.connect(process.env.MONGO_URI || process.env.MONGODB_URI);
const db = mongoose.connection.db;
const STORE_PHONE = '6666666666';   // Demo Seller Store (collection qc_sellers, already approved)
const CUSTOMER_PHONE = '9400000777'; // Demo Customer
const RIDER_PHONE = '9910000001';   // Raju Yadav (approved Food rider): gets a QC account too

const admin = (await call('POST', '/food/auth/admin/login', { body: { email: 'admin@superapp.dev', password: 'Admin@12345' } })).data?.accessToken;
if (!admin) throw new Error('admin login failed');
const ADM = (m, p, body) => call(m, `/qc/admin${p}`, { token: admin, body });

if (phase === 'setup') {
    // zone
    let zones = (await ADM('GET', '/zones')).data;
    let zone = (zones?.zones || zones || []).find?.(z => /Indore QC/.test(z.name));
    if (!zone) { const z = need(await ADM('POST', '/zones', { name: 'Indore QC', coordinates: sq(22.6, 22.85, 75.7, 76.0) }), 201, 'create zone'); zone = z.data.zone; }
    const zoneId = zone.id || zone._id;
    console.log('zone', zoneId);
    // admin settings the order flow reads
    need(await ADM('PUT', '/fee-settings', { platformFee: 10, gstRate: 5, platformFeeGstRate: 18, codOrderLimit: 5000, freeDeliveryRule: { isEnabled: false, maxDistanceKm: 3, minOrderAmount: 300 } }), 200, 'fee settings');
    const rules = (await ADM('GET', '/delivery/commission-rules')).data?.rules || [];
    if (!rules.length) need(await ADM('POST', '/delivery/commission-rules', { name: 'All distances', minDistance: 0, maxDistance: null, userDeliveryFee: 20, commissionPerKm: 0, basePayout: 15 }), 201, 'delivery pay rule');
    need(await ADM('PUT', '/service-radius/settings', { maxRadiusKm: 12 }), 200, 'service radius ceiling');
    need(await ADM('PATCH', '/delivery-cash-limit', { deliveryCashLimit: 100000 }), 200, 'rider cash limit');

    // the store: location inside the zone (the store row had none)
    const upd = await db.collection('qc_sellers').updateOne({ ownerPhone: STORE_PHONE }, { $set: {
        zoneId: new mongoose.Types.ObjectId(zoneId), isAcceptingOrders: true, serviceRadiusKm: 8,
        location: { type: 'Point', coordinates: [75.8937, 22.7533], latitude: 22.7533, longitude: 75.8937, formattedAddress: '56, Scheme 74, Vijay Nagar, Indore', addressLine1: '56, Scheme 74, Vijay Nagar', area: 'Vijay Nagar', city: 'Indore', state: 'Madhya Pradesh', pincode: '452010' },
    } });
    console.log('ok  store location/zone set', upd.modifiedCount);
    const store = await db.collection('qc_sellers').findOne({ ownerPhone: STORE_PHONE });
    const storeId = String(store._id);
    const comm = await ADM('POST', '/restaurant-commissions', { restaurantId: storeId, defaultCommission: { type: 'percentage', value: 10 } });
    console.log(`${[201, 409].includes(comm.status) ? 'ok ' : 'XX '} store commission -> ${comm.status} ${comm.message || ''}`);

    // the store owner builds a small menu, admin approves it
    const owner = need(await otp('restaurant', STORE_PHONE), 200, 'store owner login').data.accessToken;
    const REST = (m, p, body) => call(m, `/qc/restaurant${p}`, { token: owner, body });
    const week = Object.fromEntries(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(d => [d, { isOpen: true, openingTime: '00:00', closingTime: '23:59' }]));
    need(await REST('PUT', '/outlet-timings', { outletTimings: week }), 200, 'store timings');
    need(await REST('PUT', '/service-radius', { serviceRadiusKm: 8 }), 200, 'store radius');
    const cat = need(await REST('POST', '/categories', { name: 'Daily needs', foodTypeScope: 'Both' }), [201, 409], 'category');
    const categoryId = cat.data?.category?.id;
    if (categoryId) {
        const f1 = need(await REST('POST', '/foods', { name: 'Amul Milk 1L', description: 'Fresh toned milk', basePrice: 68, foodType: 'Veg', categoryId, isAvailable: true }), 201, 'product 1');
        const f2 = need(await REST('POST', '/foods', { name: 'Brown Bread', description: 'Whole wheat loaf', basePrice: 45, foodType: 'Veg', categoryId, isAvailable: true }), 201, 'product 2');
        need(await ADM('PATCH', `/categories/${categoryId}/approve`, {}), 200, 'approve category');
        need(await ADM('PATCH', `/foods/${f1.data.food.id}/approve`, {}), 200, 'approve product 1');
        need(await ADM('PATCH', `/foods/${f2.data.food.id}/approve`, {}), 200, 'approve product 2');
    }
    console.log('storeId', storeId);

    // the rider: Raju already has an approved Food account; give him an approved QC account on the same phone
    const have = await QCDeliveryPartner.findOne({ phone: RIDER_PHONE });
    if (!have) {
        const food = await db.collection('food_delivery_partners').findOne({ phone: RIDER_PHONE });
        await QCDeliveryPartner.create({
            phone: RIDER_PHONE, name: food.name, status: 'approved', approvedAt: new Date(), email: food.email || 'raju@example.com', address: food.address || '5 Rajwada', city: food.city || 'Indore', state: food.state || 'MP',
            vehicleType: 'bike', vehicleBrand: 'Honda Shine', vehicleNumber: food.vehicleNumber || 'MP09AB1234', cashInHand: 0,
        });
        console.log('ok  created approved QC rider for', RIDER_PHONE);
    } else console.log('ok  QC rider already there:', have.status);
}

if (phase === 'order') {
    const store = await db.collection('qc_sellers').findOne({ ownerPhone: STORE_PHONE });
    const storeId = String(store._id);
    const cust = need(await otp('user', CUSTOMER_PHONE), 200, 'customer login').data.accessToken;
    const CUST = (m, p, body, h) => call(m, `/qc${p}`, { token: cust, body, h });
    let addr = (await CUST('GET', '/user/addresses')).data?.addresses?.find(a => a.label === 'QC Test');
    if (!addr) addr = need(await CUST('POST', '/user/addresses', { label: 'QC Test', street: '12 Palasia Square', city: 'Indore', state: 'MP', latitude: 22.7440, longitude: 75.8860 }), 201, 'address').data.address;
    const menu = need(await call('GET', `/qc/restaurant/restaurants/${storeId}/menu`), 200, 'public menu').data;
    const items = menu.menu.sections.flatMap(s => [...s.items, ...(s.subsections || []).flatMap(x => x.items)]);
    console.log('menu items:', items.map(i => i.name).join(', '));
    const body = { restaurantId: storeId, deliveryAddressId: addr._id || addr.id, items: items.slice(0, 2).map(i => ({ itemId: i._id || i.id, quantity: 1 })) };
    need(await CUST('POST', '/orders/calculate', body), 200, 'quote');
    const res = await fetch(B + '/qc/orders', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cust}`, 'idempotency-key': `qc-test-${Date.now()}` }, body: JSON.stringify({ ...body, paymentMethod: 'cash', note: 'QC delivery test' }) });
    const j = await res.json();
    console.log(res.status === 201 ? 'ok ' : 'XX ', 'place order ->', res.status, j.message || '');
    if (res.status !== 201) throw new Error(JSON.stringify(j).slice(0, 400));
    const order = j.data.order;
    console.log('ORDER', order._id, order.orderId || order.order_id, 'total', order.pricing?.total);
    const owner = need(await otp('restaurant', STORE_PHONE), 200, 'store owner login').data.accessToken;
    const REST = (m, p, b) => call(m, `/qc/restaurant${p}`, { token: owner, body: b });
    const accept = await REST('PATCH', `/orders/${order._id}/status`, { orderStatus: 'preparing' });
    console.log(accept.status === 200 ? 'ok ' : 'XX ', 'store: preparing ->', accept.status, accept.message || '');
}

if (phase === 'ready') {
    const o = await db.collection('qc_orders').find({}).sort({ createdAt: -1 }).limit(1).next();
    const owner = need(await otp('restaurant', STORE_PHONE), 200, 'store owner login').data.accessToken;
    const r = await call('PATCH', `/qc/restaurant/orders/${o._id}/status`, { token: owner, body: { orderStatus: 'ready_for_pickup' } });
    console.log(r.status === 200 ? 'ok ' : 'XX ', 'store: ready for pickup ->', r.status, r.message || '', String(o._id), o.orderId || o.order_id);
}

await mongoose.disconnect();
