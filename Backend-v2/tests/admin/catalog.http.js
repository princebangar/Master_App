import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/adminHarness.js';
import { makeRestaurant, makeItem, makeCategory } from '../helpers/foodFactories.js';
import { AuditLog } from '../../src/core/audit/audit.js';
import { FoodRestaurant } from '../../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodRestaurantCommission } from '../../src/verticals/food/domains/admin/restaurantCommission.model.js';
import { FoodZone } from '../../src/verticals/food/domains/admin/pricingConfig.models.js';
import { FoodOutlet } from '../../src/verticals/food/domains/restaurants/outlet.model.js';
import { FoodCategory } from '../../src/verticals/food/domains/menu/category.model.js';
import { FoodItem } from '../../src/verticals/food/domains/menu/food.model.js';
import { FoodAddon } from '../../src/verticals/food/domains/menu/addon.model.js';
import { FoodOffer } from '../../src/verticals/food/domains/offers/offers.models.js';
import { Customer } from '../../src/core/customers/customer.model.js';
import { FoodOrder } from '../../src/engines/commerce/orders/order.model.js';
import { verifyPassword } from '../../src/core/identity/password.js';

const sq = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];

describe('admin: restaurants, menu approvals, zones, coupons, customers (real app, real replica set)', () => {
    let app; let sa; let zoneA; let zoneB;
    before(async () => { app = await startAdminApp(); await FoodRestaurant.init(); await FoodRestaurantCommission.init(); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        zoneA = await FoodZone.create({ name: 'Zone A', coordinates: sq(22.6, 22.8, 75.7, 75.9) });
        zoneB = await FoodZone.create({ name: 'Zone B', coordinates: sq(23.0, 23.2, 76.0, 76.2) });
    });
    const as = (a) => (method, path, body) => app.call(method, `/food/admin${path}`, { token: a.token, body });
    const audits = (action) => AuditLog.countDocuments({ action });

    describe('restaurants', () => {
        test('list: shape, search, status filter, pagination bounds, and no secrets', async () => {
            const r1 = await makeRestaurant({ restaurantName: 'Spice Hub', zoneId: zoneA._id, accountNumber: '123456789012', portalPassword: 'scrypt$secret' });
            await makeRestaurant({ restaurantName: 'Pizza Town', status: 'pending', zoneId: zoneB._id });
            const call = as(sa);
            const all = await call('GET', '/restaurants');
            assert.equal(all.status, 200);
            assert.equal(all.body.data.restaurants.length, 2);
            assert.equal(all.body.data.total, 2);
            assert.ok(!/"portalPassword"|scrypt\$|fcmToken/.test(all.text));
            const row = all.body.data.restaurants.find((x) => x.id === String(r1._id));
            assert.equal(row.accountNumber, '••••••••9012'); // masked in lists
            assert.equal((await call('GET', '/restaurants?status=pending')).body.data.restaurants.length, 1);
            assert.equal((await call('GET', '/restaurants?search=spice')).body.data.restaurants.length, 1);
            // hostile / out-of-range query values
            assert.equal((await call('GET', '/restaurants?search[$ne]=x')).status, 200);
            assert.equal((await call('GET', '/restaurants?status[$ne]=approved')).body.data.restaurants.length, 2); // ignored, not evaluated
            assert.equal((await call('GET', '/restaurants?search=.*')).body.data.restaurants.length, 0); // regex is escaped
            const big = await call('GET', '/restaurants?limit=999999&page=-3');
            assert.equal(big.status, 200);
            assert.equal(big.body.data.limit, 1000);
            assert.equal(big.body.data.page, 1);
            assert.equal((await call('GET', '/restaurants?limit=abc&page=xyz')).body.data.limit, 50);
            assert.equal((await call('GET', '/restaurants/pending')).body.data.restaurants.length, 1);
        });

        test('detail shows the full account number to a restaurants admin; unknown and malformed ids are 404/400', async () => {
            const r = await makeRestaurant({ accountNumber: '123456789012' });
            const d = await as(sa)('GET', `/restaurants/${r._id}`);
            assert.equal(d.body.data.restaurant.accountNumber, '123456789012');
            assert.equal((await as(sa)('GET', '/restaurants/665f1f77bcf86cd799439011')).status, 404);
            assert.equal((await as(sa)('GET', '/restaurants/not-an-id')).status, 400);
            assert.equal((await as(sa)('GET', '/restaurants/%7B%22%24gt%22%3A%22%22%7D')).status, 400);
        });

        test('approve and reject are single, idempotent decisions with one audit entry; reject needs a reason', async () => {
            const r = await makeRestaurant({ status: 'pending' });
            const call = as(sa);
            assert.equal((await call('PATCH', `/restaurants/${r._id}/reject`, {})).status, 400);
            const [a, b] = await Promise.all([call('PATCH', `/restaurants/${r._id}/approve`, {}), call('PATCH', `/restaurants/${r._id}/approve`, {})]);
            assert.equal(a.status, 200); assert.equal(b.status, 200);
            assert.equal([a, b].filter((x) => x.body.data.changed).length, 1);
            assert.equal(await audits('restaurant.approve'), 1);
            assert.equal((await FoodRestaurant.findById(r._id)).status, 'approved');
            const rej = await call('PATCH', `/restaurants/${r._id}/reject`, { reason: 'Documents unclear' });
            assert.equal(rej.status, 200);
            assert.equal((await FoodRestaurant.findById(r._id)).rejectionReason, 'Documents unclear');
            assert.equal((await call('PATCH', `/restaurants/${r._id}/reject`, { reason: 'Documents unclear' })).body.data.changed, false);
            assert.equal(await audits('restaurant.reject'), 1);
        });

        test('create makes an approved restaurant, hashes the portal password and rejects duplicates and junk', async () => {
            const call = as(sa);
            const body = { restaurantName: 'Biryani House', ownerName: 'Ravi', ownerPhone: '9811111111', zoneId: String(zoneA._id), password: 'Secret123', location: { latitude: 22.7, longitude: 75.8 } };
            const r = await call('POST', '/restaurants', body);
            assert.equal(r.status, 201, r.text);
            assert.equal(r.body.data.restaurant.status, 'approved');
            assert.ok(!/Secret123|"portalPassword"|scrypt\$/.test(r.text));
            const stored = await FoodRestaurant.findById(r.body.data.restaurant._id).select('+portalPassword');
            assert.ok(await verifyPassword('Secret123', stored.portalPassword));
            assert.equal((await call('POST', '/restaurants', body)).status, 409);
            assert.equal((await call('POST', '/restaurants', { ...body, ownerPhone: '9822222222', restaurantName: 'X' })).status, 400);
            assert.equal((await call('POST', '/restaurants', { ...body, ownerPhone: '9822222222', restaurantName: 'Other Place', location: { latitude: 999, longitude: 1 } })).status, 400);
            assert.equal((await call('POST', '/restaurants', { ...body, restaurantName: 'Zone Less', ownerPhone: '9833333333', zoneId: '665f1f77bcf86cd799439011' })).status, 400);
            assert.equal(await audits('restaurant.create'), 1);
        });

        test('the partner list is enough to create a restaurant (no address, pin, zone or cuisines); edit, deactivate/activate and delete work on it', async () => {
            const call = as(sa);
            const r = await call('POST', '/restaurants', {
                restaurantName: 'Minimal Cafe', description: 'Family cafe since 1998', ownerName: 'Ravi Kumar', ownerEmail: 'ravi@example.com', ownerPhone: '9844444444', primaryContactNumber: '9855555555',
                panNumber: 'ABCDE1234F', nameOnPan: 'Ravi Kumar', gstRegistered: false, fssaiNumber: '12345678901234', fssaiExpiry: '2031-01-01',
                bankName: 'HDFC Bank', accountNumber: '123456789012', ifscCode: 'HDFC0001234', accountType: 'Savings', upiId: 'ravi@hdfc',
            });
            assert.equal(r.status, 201, r.text);
            const id = r.body.data.restaurant._id;
            let row = await FoodRestaurant.findById(id).lean();
            assert.equal(row.description, 'Family cafe since 1998');
            assert.equal(row.bankName, 'HDFC Bank');
            assert.equal(row.accountHolderName, 'Ravi Kumar', 'defaults to the owner name');
            assert.equal(row.zoneId, undefined);
            assert.equal(row.location, undefined);
            assert.equal(row.status, 'approved');

            assert.equal((await call('PATCH', `/restaurants/${id}`, { description: 'Now with a patio', bankName: 'SBI', upiId: 'ravi@sbi' })).status, 200);
            row = await FoodRestaurant.findById(id).lean();
            assert.equal(row.description, 'Now with a patio'); assert.equal(row.bankName, 'SBI'); assert.equal(row.upiId, 'ravi@sbi');

            assert.equal((await call('PATCH', `/restaurants/${id}/status`, { status: false })).status, 200);
            assert.equal((await FoodRestaurant.findById(id).lean()).isAcceptingOrders, false, 'deactivated');
            assert.equal((await call('PATCH', `/restaurants/${id}/status`, { status: true })).status, 200);
            assert.equal((await FoodRestaurant.findById(id).lean()).isAcceptingOrders, true, 'activated again');

            assert.equal((await call('DELETE', `/restaurants/${id}`)).status, 200);
            assert.ok((await FoodRestaurant.findById(id).lean()).deletedAt, 'deleted');
        });

        test('the admin sets the outlet of a restaurant (zone found from the pin); the older edit and location routes keep it in step', async () => {
            const call = as(sa);
            const r = await makeRestaurant({ restaurantName: 'Outlet Test' });
            const g = await call('GET', `/restaurants/${r._id}/outlet`);
            assert.equal(g.status, 200, g.text);
            assert.equal(g.body.data.saved, false);
            assert.equal(g.body.data.outlet.name, 'Outlet Test');
            assert.equal(g.body.data.complete, false);

            const s = await call('PUT', `/restaurants/${r._id}/outlet`, {
                name: 'Main Kitchen', description: 'Flagship', openingTime: '09:00', closingTime: '23:00', openDays: ['Monday', 'Tuesday', 'Wednesday'],
                addressLine1: '12 MG Road', area: 'Vijay Nagar', city: 'Indore', state: 'MP', pincode: '452010', latitude: 22.7, longitude: 75.8,
                isVeg: true, cuisines: ['Pizza', 'Cafe'], estimatedDeliveryTimeMinutes: 30, preparationTimeMinutes: 15, deliveryRadiusKm: 5,
                contactNumber: '9811112222', email: 'main@example.com', fulfilment: { delivery: true, pickup: true },
            });
            assert.equal(s.status, 200, s.text);
            assert.equal(s.body.data.complete, true, JSON.stringify(s.body.data.missing));
            assert.equal(s.body.data.outlet.zoneId, String(zoneA._id));
            let row = await FoodRestaurant.findById(r._id).lean();
            assert.equal(String(row.zoneId), String(zoneA._id)); assert.equal(row.city, 'Indore'); assert.equal(row.pureVegRestaurant, true); assert.equal(row.restaurantName, 'Outlet Test');
            assert.equal(await audits('restaurant.outlet_save'), 1);

            // the older routes edit the restaurant record; the saved outlet follows
            assert.equal((await call('PATCH', `/restaurants/${r._id}`, { cuisines: ['Biryani'], openingTime: '08:00', pureVegRestaurant: false })).status, 200);
            let out = await FoodOutlet.findOne({ restaurantId: r._id }).lean();
            assert.deepEqual(out.cuisines, ['Biryani']); assert.equal(out.openingTime, '08:00'); assert.equal(out.isVeg, false); assert.equal(out.name, 'Main Kitchen', 'outlet-only fields are untouched');
            assert.equal((await call('PATCH', `/restaurants/${r._id}/location`, { latitude: 22.75, longitude: 75.85, city: 'Indore West' })).status, 200);
            out = await FoodOutlet.findOne({ restaurantId: r._id }).lean();
            assert.deepEqual(out.location.coordinates, [75.85, 22.75]); assert.equal(out.city, 'Indore West');
            assert.equal((await call('PUT', `/restaurants/${r._id}/service-radius`, { serviceRadiusKm: 4 })).status, 200);
            assert.equal((await FoodOutlet.findOne({ restaurantId: r._id }).lean()).deliveryRadiusKm, 4);

            assert.equal((await call('PUT', `/restaurants/${r._id}/outlet`, { latitude: 28.6, longitude: 77.2 })).status, 400, 'a pin outside every zone');
            assert.equal((await call('PUT', `/restaurants/${r._id}/outlet`, { openingTime: '9am' })).status, 400);
            assert.equal((await call('GET', '/restaurants/665f1f77bcf86cd799439011/outlet')).status, 404);
        });

        test('edit takes only the whitelisted fields: status, commission and password cannot be smuggled in', async () => {
            const r = await makeRestaurant({ status: 'pending' });
            const call = as(sa);
            const res = await call('PATCH', `/restaurants/${r._id}`, { ownerName: 'New Owner', status: 'approved', commissionPercent: 99, portalPassword: 'hacked', $set: { status: 'approved' } });
            assert.equal(res.status, 200);
            const d = await FoodRestaurant.findById(r._id).select('+portalPassword').lean();
            assert.equal(d.ownerName, 'New Owner');
            assert.equal(d.status, 'pending');
            assert.ok(!d.commissionPercent);
            assert.ok(!d.portalPassword);
            assert.equal((await call('PATCH', `/restaurants/${r._id}`, { pureVegRestaurant: 'yes' })).status, 400);
            assert.equal((await call('PATCH', `/restaurants/${r._id}`, {})).status, 400);
        });

        test('commission: percent only, 0-100, keeps the restaurant in step, one per restaurant, toggle and delete clear it', async () => {
            const r = await makeRestaurant();
            const call = as(sa);
            assert.equal((await call('POST', '/restaurant-commissions', { restaurantId: String(r._id), defaultCommission: { type: 'percentage', value: 120 } })).status, 400);
            assert.equal((await call('POST', '/restaurant-commissions', { restaurantId: String(r._id), defaultCommission: { type: 'percentage', value: -1 } })).status, 400);
            assert.equal((await call('POST', '/restaurant-commissions', { restaurantId: String(r._id), defaultCommission: { type: 'amount', value: 10 } })).status, 400);
            const c = await call('POST', '/restaurant-commissions', { restaurantId: String(r._id), defaultCommission: { type: 'percentage', value: 12.5 } });
            assert.equal(c.status, 201, c.text);
            assert.equal((await FoodRestaurant.findById(r._id)).commissionPercent, 12.5);
            assert.equal((await call('POST', '/restaurant-commissions', { restaurantId: String(r._id), defaultCommission: { type: 'percentage', value: 5 } })).status, 409);
            const id = c.body.data.commission._id;
            await call('PATCH', `/restaurant-commissions/${id}`, { defaultCommission: { type: 'percentage', value: 8 } });
            assert.equal((await FoodRestaurant.findById(r._id)).commissionPercent, 8);
            await call('PATCH', `/restaurant-commissions/${id}/toggle`, {});
            assert.equal((await FoodRestaurant.findById(r._id)).commissionPercent, null);
            await call('PATCH', `/restaurant-commissions/${id}/toggle`, {});
            assert.equal((await FoodRestaurant.findById(r._id)).commissionPercent, 8);
            assert.equal((await call('DELETE', `/restaurant-commissions/${id}`)).status, 200);
            assert.equal((await FoodRestaurant.findById(r._id)).commissionPercent, null);
            const boot = await call('GET', '/restaurant-commissions/bootstrap');
            assert.equal(boot.status, 200);
        });

        test('service radius is bounded by the platform ceiling; free delivery rules validate', async () => {
            const r = await makeRestaurant();
            const call = as(sa);
            assert.equal((await call('PUT', '/service-radius/settings', { maxRadiusKm: 500 })).status, 400);
            assert.equal((await call('PUT', '/service-radius/settings', { maxRadiusKm: 10 })).status, 200);
            assert.equal((await call('PUT', `/restaurants/${r._id}/service-radius`, { serviceRadiusKm: 15 })).status, 400);
            assert.equal((await call('PUT', `/restaurants/${r._id}/service-radius`, { serviceRadiusKm: 6 })).status, 200);
            assert.equal((await FoodRestaurant.findById(r._id)).serviceRadiusUpdatedBy, 'admin');
            assert.equal((await call('PUT', `/restaurants/${r._id}/free-delivery`, { mode: 'custom', maxDistanceKm: -2 })).status, 400);
            assert.equal((await call('PUT', `/restaurants/${r._id}/free-delivery`, { mode: 'custom', maxDistanceKm: 4, minOrderAmount: 250 })).status, 200);
            assert.equal((await call('PUT', `/restaurants/${r._id}/free-delivery`, { mode: 'whatever' })).status, 400);
        });

        test('a zone-limited sub-admin sees and touches only restaurants in their zones', async () => {
            const a = await makeRestaurant({ zoneId: zoneA._id }); const b = await makeRestaurant({ zoneId: zoneB._id });
            const sub = await app.makeAdmin({ permissions: ['restaurants.write'], foodZoneIds: [zoneA._id] });
            const call = as(sub);
            const list = await call('GET', '/restaurants');
            assert.deepEqual(list.body.data.restaurants.map((x) => x.id), [String(a._id)]);
            assert.equal((await call('GET', `/restaurants/${b._id}`)).status, 404);
            assert.equal((await call('PATCH', `/restaurants/${b._id}/approve`, {})).status, 404);
            assert.equal((await call('PATCH', `/restaurants/${a._id}`, { zoneId: String(zoneB._id) })).status, 400); // cannot move it out of their reach
            assert.equal((await call('PATCH', `/restaurants/${a._id}`, { ownerName: 'Mine' })).status, 200);
        });

        test('the panel\'s create form: images as {url}, nulls, blank dates, text coordinates and the address it collected all go through', async () => {
            const call = as(sa);
            // Exactly what AddRestaurant sends: uploaded images are objects, empty ones null, blanks are "".
            const form = {
                restaurantName: 'Biryani House', pureVegRestaurant: false, ownerName: 'Ravi Kumar', ownerEmail: 'ravi@example.com', ownerPhone: '9811111111', primaryContactNumber: '',
                zoneId: String(zoneA._id),
                location: { addressLine1: '12 MG Road', addressLine2: '', area: 'Vijay Nagar', city: 'Indore', state: 'MP', pincode: '452010', landmark: 'Near the temple', formattedAddress: '12 MG Road, Indore', latitude: '22.7196', longitude: '75.8577' },
                menuImages: [{ url: 'https://cdn.test/menu1.jpg', publicId: 'a' }, 'https://cdn.test/menu2.jpg'], profileImage: { url: 'https://cdn.test/p.jpg', publicId: 'p' },
                cuisines: ['North Indian'], estimatedDeliveryTime: '30-40 mins', openingTime: '10:00', closingTime: '23:00', openDays: ['Mon', 'Tue'],
                panNumber: 'ABCDE1234F', nameOnPan: 'Ravi Kumar', panImage: null, gstRegistered: false, gstNumber: '', gstLegalName: '', gstAddress: '', gstImage: null,
                fssaiNumber: '12345678901234', fssaiExpiry: '', fssaiImage: null, accountNumber: '123456789012', ifscCode: 'HDFC0001234', accountHolderName: 'Ravi Kumar', accountType: 'savings',
            };
            const r = await call('POST', '/restaurants', form);
            assert.equal(r.status, 201, r.text);
            const d = await FoodRestaurant.findById(r.body.data.restaurant._id).lean();
            assert.equal(d.profileImage, 'https://cdn.test/p.jpg');
            assert.deepEqual(d.menuImages, ['https://cdn.test/menu1.jpg', 'https://cdn.test/menu2.jpg']);
            assert.equal(d.panImage, undefined); // an empty upload is no image, not the word "null"
            assert.equal(d.fssaiExpiry, undefined);
            assert.deepEqual(d.location.coordinates, [75.8577, 22.7196]); // text coordinates became numbers
            assert.equal(d.location.formattedAddress, '12 MG Road, Indore');
            assert.equal(d.city, 'Indore'); assert.equal(d.pincode, '452010'); assert.equal(d.landmark, 'Near the temple'); // the address is on the restaurant too
            // A form where the map was never touched: no position at all is fine, junk is not.
            const noMap = await call('POST', '/restaurants', { ...form, restaurantName: 'No Map Cafe', ownerPhone: '9822222222', location: { addressLine1: '', latitude: '', longitude: '' } });
            assert.equal(noMap.status, 201, noMap.text);
            assert.equal((await call('POST', '/restaurants', { ...form, restaurantName: 'Bad Map', ownerPhone: '9833333333', location: { latitude: '22.7' } })).status, 400); // one coordinate only
            assert.equal((await call('POST', '/restaurants', { ...form, restaurantName: 'Bad Veg', ownerPhone: '9844444444', pureVegRestaurant: 'maybe' })).status, 400); // real fields stay strict
        });

        test('edit: the old panel\'s names (name, estimatedDeliveryTimeMinutes) work, and isActive can never flip the on/off switch', async () => {
            const r = await makeRestaurant({ restaurantName: 'Old Name', isAcceptingOrders: false });
            const call = as(sa);
            const res = await call('PATCH', `/restaurants/${r._id}`, { name: 'New Name', ownerEmail: '', estimatedDeliveryTimeMinutes: '35', isActive: true, email: 'x@y.com', offer: '20% off' });
            assert.equal(res.status, 200, res.text);
            const d = await FoodRestaurant.findById(r._id).lean();
            assert.equal(d.restaurantName, 'New Name');
            assert.equal(d.estimatedDeliveryTimeMinutes, 35);
            assert.equal(d.estimatedDeliveryTime, '35 mins');
            assert.equal(d.offer, '20% off');
            assert.equal(d.isAcceptingOrders, false); // saving details must not switch a closed restaurant back on
            // switching it on is its own deliberate call
            assert.equal((await call('PATCH', `/restaurants/${r._id}/status`, { status: true })).status, 200);
            assert.equal((await FoodRestaurant.findById(r._id).lean()).isAcceptingOrders, true);
        });

        test('list carries counts per status for the page\'s cards, whatever the filter', async () => {
            await makeRestaurant({ zoneId: zoneA._id }); await makeRestaurant({ zoneId: zoneA._id, isAcceptingOrders: false });
            await makeRestaurant({ status: 'pending', zoneId: zoneA._id }); await makeRestaurant({ status: 'rejected', zoneId: zoneB._id });
            const call = as(sa);
            const filtered = await call('GET', '/restaurants?status=pending');
            assert.equal(filtered.body.data.restaurants.length, 1);
            assert.equal(filtered.body.data.restaurants[0].zone, 'Zone A'); // the panel filters joining requests by the zone's name
            assert.equal((await call('GET', '/restaurants/pending')).body.data.restaurants[0].zone, 'Zone A');
            assert.deepEqual(filtered.body.data.counts, { approved: 2, pending: 1, rejected: 1, offline: 1, all: 4 });
            const sub = await app.makeAdmin({ permissions: ['restaurants.read'], foodZoneIds: [zoneA._id] });
            assert.deepEqual((await as(sub)('GET', '/restaurants')).body.data.counts, { approved: 2, pending: 1, rejected: 0, offline: 1, all: 3 }); // counts stay inside their zones
        });

        test('reject needs a reason, can be reversed by approving, and a rejected restaurant stays in the list for that', async () => {
            const r = await makeRestaurant({ status: 'pending' });
            const call = as(sa);
            assert.equal((await call('PATCH', `/restaurants/${r._id}/reject`, {})).status, 400);
            assert.equal((await call('PATCH', `/restaurants/${r._id}/reject`, { reason: 'ab' })).status, 400);
            const rej = await call('PATCH', `/restaurants/${r._id}/reject`, { reason: 'Documents are blurry' });
            assert.equal(rej.body.data.restaurant.status, 'rejected');
            assert.equal((await call('PATCH', `/restaurants/${r._id}/reject`, { reason: 'Documents are blurry' })).body.data.changed, false); // a second click changes nothing
            assert.equal((await call('GET', '/restaurants?status=rejected')).body.data.restaurants[0].rejectionReason, 'Documents are blurry');
            const back = await call('PATCH', `/restaurants/${r._id}/approve`, {});
            assert.equal(back.body.data.restaurant.status, 'approved');
            assert.equal((await FoodRestaurant.findById(r._id).lean()).rejectionReason, '');
            assert.equal(await audits('restaurant.reject'), 1);
            assert.equal(await audits('restaurant.approve'), 1);
        });

        test('delete removes it from sight but keeps the record; refused while an order is live; the same shop can register again', async () => {
            const r = await makeRestaurant({ restaurantName: 'Spice Hub', ownerPhone: '9855555555', zoneId: zoneA._id, status: 'approved', portalPassword: 'scrypt$x' });
            const call = as(sa);
            await call('POST', '/restaurant-commissions', { restaurantId: String(r._id), defaultCommission: { value: 12 } });
            const user = await Customer.create({ phone: '9400000999', name: 'Asha' });
            const order = (status) => FoodOrder.create({
                userId: user._id, restaurantId: r._id, zoneId: zoneA._id, customerName: 'Asha', customerPhone: '9400000999',
                items: [{ itemId: 'i1', name: 'Biryani', price: 200, quantity: 1 }], deliveryAddress: { street: 'x', city: 'Indore', state: 'MP' },
                pricing: { subtotal: 200, total: 200 }, payment: { method: 'razorpay', status: 'paid', razorpay: { orderId: `o${Math.random()}`, paymentId: `pay_${Math.random()}`, signature: 's' } }, orderStatus: status, deliveryOtp: '1234',
            });
            const live = await order('preparing');
            const blocked = await call('DELETE', `/restaurants/${r._id}`);
            assert.equal(blocked.status, 409);
            assert.match(blocked.body.message, /1 order in progress/);
            assert.equal((await FoodRestaurant.findById(r._id).lean()).deletedAt, null); // nothing happened
            await FoodOrder.updateOne({ _id: live._id }, { $set: { orderStatus: 'delivered' } });
            await order('cancelled_by_user'); await order('pending_payment'); // finished or abandoned orders do not block
            const gone = await call('DELETE', `/restaurants/${r._id}`);
            assert.equal(gone.status, 200, gone.text);
            assert.equal(gone.body.data.changed, true);
            const kept = await FoodRestaurant.findById(r._id).select('+portalPassword').lean();
            assert.ok(kept.deletedAt); assert.equal(kept.isAcceptingOrders, false); assert.equal(kept.status, 'rejected'); assert.equal(kept.portalPassword, undefined);
            assert.equal(await FoodOrder.countDocuments({ restaurantId: r._id }), 3); // the orders stay
            assert.equal(await FoodRestaurantCommission.countDocuments({ restaurantId: r._id }), 0);
            assert.equal((await call('GET', '/restaurants')).body.data.restaurants.length, 0);
            assert.equal((await call('GET', `/restaurants/${r._id}`)).status, 404);
            assert.equal((await call('GET', '/restaurants?status=rejected')).body.data.restaurants.length, 0);
            assert.equal((await call('GET', '/restaurant-commissions/bootstrap')).body.data.restaurants.length, 0);
            assert.equal((await call('DELETE', `/restaurants/${r._id}`)).status, 404); // already gone
            assert.equal(await audits('restaurant.delete'), 1);
            // the same name and phone are free again
            const again = await call('POST', '/restaurants', { restaurantName: 'Spice Hub', ownerName: 'Ravi', ownerPhone: '9855555555', zoneId: String(zoneA._id), location: { latitude: 22.7, longitude: 75.8 } });
            assert.equal(again.status, 201, again.text);
            // a viewer cannot delete; a zone-limited admin cannot reach another zone's restaurant
            const viewer = await app.makeAdmin({ permissions: ['restaurants.read'] });
            assert.equal((await as(viewer)('DELETE', `/restaurants/${again.body.data.restaurant._id}`)).status, 403);
            const other = await makeRestaurant({ zoneId: zoneB._id });
            const limited = await app.makeAdmin({ permissions: ['restaurants.write'], foodZoneIds: [zoneA._id] });
            assert.equal((await as(limited)('DELETE', `/restaurants/${other._id}`)).status, 404);
        });

        test('a restaurant\'s zone and position are kept together: found from the position, checked on create, edit and move, and saved by the location form', async () => {
            const call = as(sa);
            const base = { restaurantName: 'Zone Cafe', ownerName: 'Ravi', ownerPhone: '9866666666' };
            // zone A covers 22.6-22.8 / 75.7-75.9, zone B 23.0-23.2 / 76.0-76.2
            const inA = { latitude: 22.7, longitude: 75.8 };
            // no zone sent: it is found from the position
            const auto = await call('POST', '/restaurants', { ...base, location: inA });
            assert.equal(auto.status, 201, auto.text);
            assert.equal(String(auto.body.data.restaurant.zoneId), String(zoneA._id));
            // a zone and a position that disagree are refused, whichever way round
            const clash = await call('POST', '/restaurants', { ...base, restaurantName: 'Clash Cafe', ownerPhone: '9877777777', zoneId: String(zoneB._id), location: inA });
            assert.equal(clash.status, 400);
            assert.match(clash.body.message, /outside the Zone B zone/);
            // a position no zone covers is allowed when no zone is demanded: the restaurant is simply not in a zone yet
            const nowhere = await call('POST', '/restaurants', { ...base, restaurantName: 'Far Cafe', ownerPhone: '9888888888', location: { latitude: 10, longitude: 10 } });
            assert.equal(nowhere.status, 201);
            assert.equal(nowhere.body.data.restaurant.zoneId, undefined);
            // the location form carries the zone: it is saved, and checked against the position
            const id = auto.body.data.restaurant._id;
            const move = await call('PATCH', `/restaurants/${id}/location`, { zoneId: String(zoneB._id), latitude: 23.1, longitude: 76.1, formattedAddress: 'B town' });
            assert.equal(move.status, 200, move.text);
            assert.equal(String(move.body.data.restaurant.zoneId), String(zoneB._id));
            assert.equal((await call('PATCH', `/restaurants/${id}/location`, { zoneId: String(zoneA._id), latitude: 23.1, longitude: 76.1 })).status, 400); // zone A does not cover that
            // moving the pin alone, out of the restaurant's own zone, is refused too
            assert.equal((await call('PATCH', `/restaurants/${id}/location`, { latitude: 22.7, longitude: 75.8 })).status, 400);
            // and so is moving the restaurant to another zone that does not cover where it stands
            assert.equal((await call('PATCH', `/restaurants/${id}`, { zoneId: String(zoneA._id) })).status, 400);
            // an empty zone from a blank form field is "not given", not an error
            assert.equal((await call('PATCH', `/restaurants/${id}/location`, { zoneId: '', latitude: 23.15, longitude: 76.15 })).status, 200);
            assert.equal(String((await FoodRestaurant.findById(id).lean()).zoneId), String(zoneB._id));
            // a zone-limited admin cannot use a zone outside theirs
            const limited = await app.makeAdmin({ permissions: ['restaurants.write'], foodZoneIds: [zoneA._id] });
            assert.equal((await as(limited)('POST', '/restaurants', { ...base, restaurantName: 'Mine', ownerPhone: '9899999999', zoneId: String(zoneB._id) })).status, 403);
        });

        test('BOGO rows must be dishes of that restaurant', async () => {
            const r = await makeRestaurant(); const other = await makeRestaurant();
            const mine = await makeItem(r._id); const theirs = await makeItem(other._id);
            const sub = await app.makeAdmin({ permissions: ['restaurants.read', 'promotions.write'] });
            const call = as(sub);
            assert.equal((await call('PUT', `/restaurants/${r._id}/bogo-offer`, { offers: [{ itemId: String(theirs._id) }] })).status, 400);
            assert.equal((await call('PUT', `/restaurants/${r._id}/bogo-offer`, { offers: [{ itemId: String(mine._id), buyQty: 1, getQty: 1 }] })).status, 200);
            assert.equal((await call('PUT', `/restaurants/${r._id}/bogo-offer`, { offers: [{ itemId: String(mine._id), buyQty: 0 }] })).status, 400);
        });
    });

    describe('categories, dishes and add-ons', () => {
        test('category tree: two levels only, no self-parent, unknown zone refused, delete blocked while in use', async () => {
            const call = as(sa);
            const top = await call('POST', '/categories', { name: 'Rice' });
            assert.equal(top.status, 201);
            const kid = await call('POST', '/categories', { name: 'Biryani', parentId: top.body.data.category.id });
            assert.equal(kid.status, 201);
            assert.equal((await call('POST', '/categories', { name: 'Veg Biryani', parentId: kid.body.data.category.id })).status, 400);
            assert.equal((await call('PATCH', `/categories/${top.body.data.category.id}`, { parentId: top.body.data.category.id })).status, 400);
            assert.equal((await call('PATCH', `/categories/${top.body.data.category.id}`, { parentId: kid.body.data.category.id })).status, 400);
            assert.equal((await call('POST', '/categories', { name: 'Zoned', zoneId: '665f1f77bcf86cd799439011' })).status, 400);
            assert.equal((await call('DELETE', `/categories/${top.body.data.category.id}`)).status, 409); // has a sub-category
            const r = await makeRestaurant();
            await makeItem(r._id, { categoryId: kid.body.data.category.id });
            assert.equal((await call('DELETE', `/categories/${kid.body.data.category.id}`)).status, 409); // dishes use it
            const toggled = await call('PATCH', `/categories/${kid.body.data.category.id}/toggle`, {});
            assert.equal(toggled.body.data.category.isActive, false);
        });

        test('restaurant category requests: approve/reject once with reasons; make-global; legacy rows count as approved', async () => {
            const r = await makeRestaurant();
            const c = await makeCategory({ restaurantId: r._id, approvalStatus: 'pending', isApproved: false });
            const call = as(sa);
            assert.equal((await call('PATCH', `/categories/${c._id}/reject`, {})).status, 400);
            assert.equal((await call('PATCH', `/categories/${c._id}/reject`, { reason: 'Duplicate of Rice' })).status, 200);
            assert.equal((await call('PATCH', `/categories/${c._id}/reject`, { reason: 'Duplicate of Rice' })).body.data.changed, false);
            const [x, y] = await Promise.all([call('PATCH', `/categories/${c._id}/approve`, {}), call('PATCH', `/categories/${c._id}/approve`, {})]);
            assert.equal([x, y].filter((z) => z.body.data.changed).length, 1);
            assert.equal(await audits('category.approve'), 1);
            const g = await call('PATCH', `/categories/${c._id}/make-global`, {});
            assert.equal(g.body.data.changed, true);
            assert.equal((await FoodCategory.findById(c._id)).restaurantId, undefined);
            assert.equal((await call('PATCH', `/categories/${c._id}/make-global`, {})).body.data.changed, false);
            const list = await call('GET', '/categories?approvalStatus=approved');
            assert.ok(list.body.data.categories.some((k) => k.id === String(c._id)));
        });

        test('dish approval queue: pending list with paging flag, approve/reject once, bulk approve per restaurant, zone scope', async () => {
            const a = await makeRestaurant({ zoneId: zoneA._id }); const b = await makeRestaurant({ zoneId: zoneB._id });
            const d1 = await makeItem(a._id, { approvalStatus: 'pending', requestedAt: new Date() });
            await makeItem(a._id, { approvalStatus: 'pending' }); await makeItem(b._id, { approvalStatus: 'pending' });
            const call = as(sa);
            const q = await call('GET', '/foods/pending-approvals?limit=2');
            assert.equal(q.body.data.requests.length, 2);
            assert.equal(q.body.data.hasMore, true);
            assert.equal(q.body.data.requests[0].restaurantName.startsWith('Restaurant'), true);
            assert.equal((await call('PATCH', `/foods/${d1._id}/reject`, { reason: '' })).status, 400);
            assert.equal((await call('PATCH', `/foods/${d1._id}/approve`, {})).body.data.changed, true);
            assert.equal((await call('PATCH', `/foods/${d1._id}/approve`, {})).body.data.changed, false);
            const bulk = await call('POST', '/foods/bulk-approve', { restaurantId: String(a._id) });
            assert.equal(bulk.body.data.approved, 1);
            const sub = await app.makeAdmin({ permissions: ['foods.write'], foodZoneIds: [zoneA._id] });
            assert.equal((await as(sub)('GET', '/foods/pending-approvals')).body.data.requests.length, 0);
            const bItem = await FoodItem.findOne({ restaurantId: b._id });
            assert.equal((await as(sub)('PATCH', `/foods/${bItem._id}/approve`, {})).status, 404);
            assert.equal((await as(sub)('POST', '/foods/bulk-approve', { restaurantId: String(b._id) })).body.data.approved, 0);
        });

        test('availability page: the dish list filters on/off, and a dish is switched off and on again from the admin', async () => {
            const r = await makeRestaurant();
            const on = await makeItem(r._id, { name: 'Dal Makhani' });
            const off = await makeItem(r._id, { name: 'Naan', isAvailable: false });
            const call = as(sa);
            const names = async (q) => (await call('GET', `/foods?${q}`)).body.data.foods.map((f) => f.name).sort();
            assert.deepEqual(await names('isAvailable=true'), ['Dal Makhani']);
            assert.deepEqual(await names('isAvailable=false'), ['Naan']);
            assert.deepEqual(await names(''), ['Dal Makhani', 'Naan'], 'no filter: both');
            assert.equal((await call('PATCH', `/foods/${on._id}`, { isAvailable: false })).status, 200);
            assert.deepEqual(await names('isAvailable=false'), ['Dal Makhani', 'Naan']);
            assert.equal((await call('PATCH', `/foods/${off._id}`, { isAvailable: true })).status, 200);
            assert.deepEqual(await names('isAvailable=true'), ['Naan']);
            const reader = await app.makeAdmin({ permissions: ['foods.read'] });
            assert.equal((await as(reader)('PATCH', `/foods/${on._id}`, { isAvailable: true })).status, 403, 'read access cannot switch a dish');
        });

        test('dish create/edit validates prices and refs, whitelists fields and writes audit; delete works', async () => {
            const r = await makeRestaurant(); const cat = await makeCategory();
            const call = as(sa);
            const base = { restaurantId: String(r._id), name: 'Paneer Tikka', price: 220, categoryId: String(cat._id), foodType: 'Veg' };
            assert.equal((await call('POST', '/foods', { ...base, price: -5 })).status, 400);
            assert.equal((await call('POST', '/foods', { ...base, price: 'free' })).status, 400);
            assert.equal((await call('POST', '/foods', { ...base, restaurantId: '665f1f77bcf86cd799439011' })).status, 404);
            assert.equal((await call('POST', '/foods', { ...base, categoryId: '665f1f77bcf86cd799439011' })).status, 400);
            assert.equal((await call('POST', '/foods', { ...base, variants: [{ name: 'S', price: 10 }, { name: 's', price: 20 }] })).status, 400);
            const ok = await call('POST', '/foods', { ...base, approvalStatus: 'pending', isRecommended: true });
            assert.equal(ok.status, 201, ok.text);
            assert.equal(ok.body.data.food.approvalStatus, 'approved'); // admin-made dishes are live; the field cannot be chosen
            const id = ok.body.data.food._id;
            const up = await call('PATCH', `/foods/${id}`, { price: 240, restaurantId: String(r._id), approvalStatus: 'pending' });
            assert.equal(up.status, 200);
            const stored = await FoodItem.findById(id).lean();
            assert.equal(stored.price, 240); assert.equal(stored.approvalStatus, 'approved');
            assert.equal((await call('PATCH', `/foods/${id}`, { discountPercent: 150 })).status, 400);
            assert.equal((await call('DELETE', `/foods/${id}`)).status, 200);
            assert.equal(await audits('food.create'), 1);
            assert.equal(await audits('food.delete'), 1);
        });

        test('add-ons: approving publishes the draft, rejecting needs a reason, both once', async () => {
            const r = await makeRestaurant();
            const addon = await FoodAddon.create({ restaurantId: r._id, draft: { name: 'Raita', price: 30 }, approvalStatus: 'pending', requestedAt: new Date() });
            const call = as(sa);
            assert.equal((await call('GET', '/item-extras?approvalStatus=pending')).body.data.addons.length, 1);
            assert.equal((await call('PATCH', `/item-extras/${addon._id}/reject`, {})).status, 400);
            const ap = await call('PATCH', `/item-extras/${addon._id}/approve`, {});
            assert.equal(ap.body.data.changed, true);
            assert.equal((await FoodAddon.findById(addon._id)).published.name, 'Raita');
            assert.equal((await call('PATCH', `/item-extras/${addon._id}/approve`, {})).body.data.changed, false);
            assert.equal((await call('PATCH', `/item-extras/${addon._id}`, { price: 35 })).status, 200);
            assert.equal((await FoodAddon.findById(addon._id)).published.price, 35);
            assert.equal((await call('PATCH', `/item-extras/${addon._id}`, { price: -1 })).status, 400);
            assert.equal((await call('DELETE', `/item-extras/${addon._id}`)).status, 200);
            assert.equal((await call('GET', '/item-extras')).body.data.addons.length, 0);
        });

        test('the panel\'s own payloads: category form (status, "global"), sub-category, list counts, base-price dishes with sized variants, admin add-ons', async () => {
            const call = as(sa);
            const rest = await makeRestaurant({ restaurantName: 'Menu House', zoneId: zoneA._id });
            // category form: `status` is the switch, "global" means no zone
            const cat = await call('POST', '/categories', { name: 'Starters', type: '', status: true, zoneId: 'global', foodTypeScope: 'Both' });
            assert.equal(cat.status, 201, cat.text);
            assert.equal(cat.body.data.category.status, true);
            assert.equal(cat.body.data.category.isGlobal, true);
            assert.equal((await FoodCategory.findById(cat.body.data.category.id).lean()).zoneId, undefined);
            assert.equal((await call('POST', '/categories', { name: 'starters', zoneId: 'global' })).status, 409); // same name, same level
            const sub = await call('POST', '/categories', { name: 'Tikka', parentId: cat.body.data.category.id, zoneId: String(zoneA._id) });
            assert.equal(sub.status, 201, sub.text);
            assert.equal(sub.body.data.category.parentName, 'Starters');
            assert.equal(sub.body.data.category.zoneName, 'Zone A');
            const off = await call('PATCH', `/categories/${cat.body.data.category.id}`, { name: 'Starters', status: false, zoneId: 'global', foodTypeScope: 'Veg' });
            assert.equal(off.status, 200, off.text);
            assert.equal(off.body.data.category.status, false);
            // a dish with only a BASE price (what the panel sends): the charged price comes from the standing discount
            const veg = await call('POST', '/foods', { restaurantId: String(rest._id), categoryId: sub.body.data.category.id, name: 'Paneer Tikka', basePrice: 200, discountPercent: 10, variantsEnabled: false, variants: [], foodType: 'Veg', isAvailable: true, freeDelivery: false, showIn99Store: false, packagingCharge: { isEnabled: true, amount: 10, unitsPerCharge: 2 }, availabilitySchedule: { isEnabled: false, days: [] } });
            assert.equal(veg.status, 201, veg.text);
            assert.equal(veg.body.data.food.price, 180);
            assert.equal(veg.body.data.food.basePrice, 200);
            assert.equal(veg.body.data.food.categoryName, 'Tikka');
            assert.equal(veg.body.data.food.packagingCharge.unitsPerCharge, 2);
            // a dish sold by sizes: each size is priced from its base, the dish lists its cheapest
            const addon = await call('POST', '/item-extras', { restaurantId: String(rest._id), name: 'Extra cheese', price: 30 });
            assert.equal(addon.status, 201, addon.text);
            assert.equal(addon.body.data.addon.approvalStatus, 'approved');
            assert.equal(addon.body.data.addon.restaurant.name, 'Menu House');
            assert.equal((await call('POST', '/item-extras', { restaurantId: String(rest._id), name: 'extra CHEESE', price: 30 })).status, 409);
            assert.equal((await call('POST', '/item-extras', { restaurantId: String(rest._id), name: 'Bad', price: -5 })).status, 400);
            const sized = await call('POST', '/foods', { restaurantId: String(rest._id), name: 'Pizza', variantsEnabled: true, foodType: 'Veg', variants: [
                { name: 'Large', price: 400, basePrice: 400, addons: [{ addonId: addon.body.data.addon.id, price: 50 }] }, { name: 'Small', price: 250, basePrice: 250, addons: [] }] });
            assert.equal(sized.status, 201, sized.text);
            assert.equal(sized.body.data.food.price, 250);
            const large = sized.body.data.food.variants.find((v) => v.name === 'Large');
            assert.deepEqual(large.addonIds.map(String), [addon.body.data.addon.id]);
            // an add-on from another restaurant cannot be paired
            const other = await makeRestaurant({ restaurantName: 'Other' });
            const foreign = await call('POST', '/item-extras', { restaurantId: String(other._id), name: 'Dip', price: 10 });
            assert.equal((await call('POST', '/foods', { restaurantId: String(rest._id), name: 'Wrap', basePrice: 90, variants: [{ name: 'One', price: 90, addons: [{ addonId: foreign.body.data.addon.id, price: null }] }], variantsEnabled: true })).status, 400);
            assert.equal((await call('POST', '/foods', { restaurantId: String(rest._id), name: 'Free' })).status, 400); // no price at all
            // editing the discount reprices from the base; the schedule can be switched off with null
            const edit = await call('PATCH', `/foods/${veg.body.data.food.id}`, { discountPercent: 25, availabilitySchedule: null });
            assert.equal(edit.status, 200, edit.text);
            assert.equal(edit.body.data.food.price, 150);
            // list counts dishes and sub-categories
            const list = (await call('GET', '/categories')).body.data.categories;
            assert.equal(list.find((c) => c.name === 'Tikka').itemCount, 1);
            assert.equal(list.find((c) => c.name === 'Starters').subCount, 1);
        });

        test('the approval queue lists dishes and add-ons in the page\'s shape; bulk approve covers both, for one restaurant or all, within the admin\'s zones', async () => {
            const call = as(sa);
            const a = await makeRestaurant({ restaurantName: 'Alpha', zoneId: zoneA._id });
            const b = await makeRestaurant({ restaurantName: 'Beta', zoneId: zoneB._id });
            await makeItem(a._id, { name: 'Dal', approvalStatus: 'pending', foodType: 'Veg', categoryName: 'Mains', price: 120, packagingCharge: { isEnabled: true, amount: 5, unitsPerCharge: 1 } });
            await makeItem(b._id, { name: 'Naan', approvalStatus: 'pending' });
            await FoodAddon.create({ restaurantId: a._id, draft: { name: 'Raita', price: 25 }, approvalStatus: 'pending', requestedAt: new Date() });
            const q = (await call('GET', '/foods/pending-approvals')).body.data;
            assert.equal(q.requests.length, 3);
            assert.equal(q.total, 3);
            // the sidebar badge counts what the queue lists: two dishes and one add-on
            assert.equal((await call('GET', '/sidebar-badges')).body.counts.foodApprovals, 3);
            const dal =q.requests.find((x) => x.itemName === 'Dal');
            assert.equal(dal.entityType, 'food'); assert.equal(dal.category, 'Mains'); assert.equal(dal.restaurantName, 'Alpha'); assert.equal(dal.isActionable, true);
            assert.equal(dal.restaurantRef, String(a._id)); assert.equal(dal.packagingCharge.amount, 5);
            const raita = q.requests.find((x) => x.itemName === 'Raita');
            assert.equal(raita.entityType, 'addon'); assert.equal(raita.price, 25); assert.equal(raita.restaurantName, 'Alpha');
            // a zone-limited admin only touches their zone's items
            const sub = await app.makeAdmin({ permissions: ['foods.write'], foodZoneIds: [zoneA._id] });
            const mine = await as(sub)('POST', '/foods/bulk-approve', {});
            assert.equal(mine.status, 200, mine.text);
            assert.equal(mine.body.data.dishes, 1); assert.equal(mine.body.data.addons, 1);
            assert.equal((await FoodItem.findOne({ name: 'Naan' }).lean()).approvalStatus, 'pending');
            const published = await FoodAddon.findOne({ 'draft.name': 'Raita' }).lean();
            assert.equal(published.approvalStatus, 'approved'); assert.equal(published.published.name, 'Raita');
            // everything else, with no restaurant named
            const rest = await call('POST', '/foods/bulk-approve', {});
            assert.equal(rest.body.data.approved, 1);
            assert.equal((await call('GET', '/foods/pending-approvals')).body.data.requests.length, 0);
        });
    });

    describe('zones and geofencing', () => {
        test('shape rules: 3+ points, area, no crossing edges, circle needs a radius; point lookup', async () => {
            const call = as(sa);
            assert.equal((await call('POST', '/zones', { name: 'Two', coordinates: [{ latitude: 1, longitude: 1 }, { latitude: 2, longitude: 2 }] })).status, 400);
            assert.equal((await call('POST', '/zones', { name: 'Line', coordinates: [{ latitude: 1, longitude: 1 }, { latitude: 2, longitude: 2 }, { latitude: 3, longitude: 3 }] })).status, 400);
            const bow = [{ latitude: 0, longitude: 0 }, { latitude: 1, longitude: 1 }, { latitude: 0, longitude: 1 }, { latitude: 1, longitude: 0 }];
            assert.equal((await call('POST', '/zones', { name: 'Bow tie', coordinates: bow })).status, 400);
            assert.equal((await call('POST', '/zones', { name: 'Bad lat', coordinates: [{ latitude: 95, longitude: 1 }, { latitude: 1, longitude: 2 }, { latitude: 2, longitude: 2 }] })).status, 400);
            assert.equal((await call('POST', '/zones', { name: 'Circle', boundary_mode: 'circle' })).status, 400);
            const ok = await call('POST', '/zones', { name: 'Ring', boundary_mode: 'circle', circle_center: { lat: 22.7, lng: 75.8 }, circle_radius_meters: 3000 });
            assert.equal(ok.status, 201, ok.text);
            const hit = await call('GET', '/zones/detect?lat=22.7&lng=75.8');
            assert.equal(hit.body.data.zoneId, ok.body.data.zone.id);
            assert.equal((await call('GET', '/zones/detect?lat=999&lng=1')).status, 400);
            assert.equal((await call('GET', '/zones?search=Ring')).body.data.zones.length, 1);
        });

        test('zone with restaurants cannot be deleted; a zone-limited admin cannot create or delete zones', async () => {
            await makeRestaurant({ zoneId: zoneA._id });
            const call = as(sa);
            assert.equal((await call('DELETE', `/zones/${zoneA._id}`)).status, 409);
            assert.equal((await call('DELETE', `/zones/${zoneB._id}`)).status, 200);
            const sub = await app.makeAdmin({ permissions: ['zones.write'], foodZoneIds: [zoneA._id] });
            assert.equal((await as(sub)('POST', '/zones', { name: 'New', coordinates: sq(1, 2, 1, 2) })).status, 403);
            assert.equal((await as(sub)('DELETE', `/zones/${zoneA._id}`)).status, 403);
            assert.equal((await as(sub)('PATCH', `/zones/${zoneA._id}`, { name: 'Zone A2' })).status, 200);
            assert.equal((await as(sub)('PATCH', `/zones/${(await FoodZone.create({ name: 'Elsewhere', coordinates: sq(5, 6, 5, 6) }))._id}`, { name: 'Hijack' })).status, 403);
        });

        test('surge per zone: bounds, upsert, toggle, audit', async () => {
            const call = as(sa);
            assert.equal((await call('PUT', '/delivery/zone-surge', { zoneId: String(zoneA._id), surgeAmount: -5, isEnabled: true })).status, 400);
            assert.equal((await call('PUT', '/delivery/zone-surge', { zoneId: '665f1f77bcf86cd799439011', surgeAmount: 5, isEnabled: true })).status, 404);
            assert.equal((await call('PUT', '/delivery/zone-surge', { zoneId: String(zoneA._id), surgeAmount: 15, isEnabled: true })).status, 200);
            assert.equal((await call('PATCH', `/delivery/zone-surge/${zoneA._id}/status`, { isEnabled: false })).status, 200);
            const list = await call('GET', '/delivery/zone-surge');
            assert.equal(list.body.data.surges.find((s) => s.zoneId === String(zoneA._id)).isEnabled, false);
            assert.equal(await audits('pricing.surge'), 1);
        });
    });

    describe('coupons', () => {
        const body = (over = {}) => ({ couponCode: 'welcome50', discountType: 'percentage', discountValue: 50, maxDiscount: 100, minOrderValue: 200, usageLimit: 100, perUserLimit: 1, ...over });
        test('create validates; codes are unique and upper-case; list, hide in cart, delete, audit', async () => {
            const call = as(sa);
            assert.equal((await call('POST', '/deals', body({ discountValue: 150 }))).status, 400);
            assert.equal((await call('POST', '/deals', body({ discountValue: 0 }))).status, 400);
            assert.equal((await call('POST', '/deals', body({ couponCode: 'a b' }))).status, 400);
            assert.equal((await call('POST', '/deals', body({ restaurantScope: 'selected' }))).status, 400);
            assert.equal((await call('POST', '/deals', body({ startDate: '2030-01-10', endDate: '2030-01-01' }))).status, 400);
            assert.equal((await call('POST', '/deals', body({ discountType: 'flat-price', discountValue: 75 }))).status, 201);
            assert.equal((await call('POST', '/deals', body({ couponCode: 'WELCOME50' }))).status, 409);
            const list = await call('GET', '/deals');
            const row = list.body.data.offers[0];
            assert.equal(row.couponCode, 'WELCOME50');
            assert.equal((await call('PATCH', `/deals/${row.id}/cart-visibility`, { itemId: row.dishId, showInCart: false })).status, 200);
            assert.equal((await FoodOffer.findById(row.id)).showInCart, false);
            assert.equal((await call('PATCH', `/deals/${row.id}/status`, { status: 'paused' })).body.data.changed, true);
            assert.equal((await call('PATCH', `/deals/${row.id}/status`, { status: 'paused' })).body.data.changed, false);
            assert.equal((await call('PATCH', `/deals/${row.id}/status`, { status: 'weird' })).status, 400);
            assert.equal((await call('DELETE', `/deals/${row.id}`)).status, 200);
            assert.equal((await call('DELETE', `/deals/${row.id}`)).status, 404);
            assert.equal(await audits('offer.create'), 1);
        });
    });

    describe('customers', () => {
        test('list/filter/detail without push tokens; deactivating ends their access; cod block toggles once', async () => {
            const u = await Customer.create({ phone: '9400000101', name: 'Asha', fcmTokens: ['tok-secret'], isActive: true });
            await Customer.create({ phone: '9400000102', name: 'Ben', isActive: false });
            const call = as(sa);
            const list = await call('GET', '/customers');
            assert.equal(list.body.data.customers.length, 2);
            assert.ok(!/tok-secret|fcmTokens/.test(list.text));
            assert.equal((await call('GET', '/customers?status=inactive')).body.data.customers.length, 1);
            assert.equal((await call('GET', '/customers?search=asha')).body.data.customers.length, 1);
            assert.equal((await call('GET', '/customers?search[$ne]=1')).status, 200);
            const d = await call('GET', `/customers/${u._id}`);
            assert.equal(d.body.data.user.name, 'Asha');
            assert.ok(!/tok-secret/.test(d.text));
            assert.equal((await call('PATCH', `/customers/${u._id}/status`, { isActive: 'no' })).status, 400);
            assert.equal((await call('PATCH', `/customers/${u._id}/status`, { isActive: false })).body.data.changed, true);
            assert.equal((await call('PATCH', `/customers/${u._id}/status`, { isActive: false })).body.data.changed, false);
            assert.equal((await Customer.findById(u._id)).isActive, false);
            assert.equal((await call('PATCH', `/customers/${u._id}/cod-block`, { isBlockedFromCOD: true })).body.data.changed, true);
            assert.equal(await audits('customer.deactivate'), 1);
            assert.equal((await call('GET', '/customers/665f1f77bcf86cd799439011')).status, 404);
        });
    });
});
