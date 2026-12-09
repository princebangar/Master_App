import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/adminHarness.js';
import { makeRestaurant, makeItem, makeCategory } from '../helpers/foodFactories.js';
import { AuditLog } from '../../src/core/audit/audit.js';
import { FoodRestaurant } from '../../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodBrand } from '../../src/verticals/food/domains/restaurants/brand.model.js';
import { FoodZone } from '../../src/verticals/food/domains/admin/pricingConfig.models.js';
import { FoodCategory } from '../../src/verticals/food/domains/menu/category.model.js';
import { FoodItem } from '../../src/verticals/food/domains/menu/food.model.js';
import { FoodAddon } from '../../src/verticals/food/domains/menu/addon.model.js';
import { Customer } from '../../src/core/customers/customer.model.js';
import { FoodOrder } from '../../src/engines/commerce/orders/order.model.js';

const sq = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];

describe('admin: brands and outlets (real app, real replica set)', () => {
    let app; let sa; let zoneA; let zoneB; let user; let seq = 0;
    before(async () => { app = await startAdminApp(); await FoodRestaurant.init(); await FoodBrand.init(); await FoodOrder.init(); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        zoneA = await FoodZone.create({ name: 'Zone A', coordinates: sq(22.6, 22.8, 75.7, 75.9) });
        zoneB = await FoodZone.create({ name: 'Zone B', coordinates: sq(23.0, 23.2, 76.0, 76.2) });
        user = await Customer.create({ phone: '9400000301', name: 'Asha' });
    });
    const call = (method, path, body, who = sa) => app.call(method, `/food/admin${path}`, { token: who.token, body });
    const brandOf = async (name = 'Spice Garden', over = {}) => (await call('POST', '/brands', { name, ownerName: 'Ravi', ownerPhone: '9811111111', ...over })).body.data.brand;
    const order = (restaurantId, { status = 'delivered', total = 300, createdAt } = {}) => {
        seq += 1;
        return FoodOrder.create({
            userId: user._id, restaurantId, customerName: 'Asha', customerPhone: '9400000301', items: [{ itemId: 'i1', name: 'Biryani', price: total, quantity: 1 }],
            deliveryAddress: { street: '12 MG Road', city: 'Indore', state: 'MP' }, pricing: { subtotal: total, total }, payment: { method: 'cash', status: 'cod_pending' }, orderStatus: status, deliveryOtp: '4821',
            ...(createdAt ? { createdAt } : {}),
        });
    };

    describe('creating and listing brands', () => {
        test('create: validated, unique by name, audited; optionally takes existing restaurants as outlets and names them "<brand> - <outlet>"', async () => {
            assert.equal((await call('POST', '/brands', {})).status, 400);
            assert.equal((await call('POST', '/brands', { name: 'x' })).status, 400, 'too short');
            assert.equal((await call('POST', '/brands', { name: 'Ok Brand', ownerEmail: 'not-an-email' })).status, 400);
            const r1 = await makeRestaurant({ restaurantName: 'Vijay Nagar Outlet', zoneId: zoneA._id });
            const r2 = await makeRestaurant({ restaurantName: 'Palasia Outlet', zoneId: zoneA._id });
            const res = await call('POST', '/brands', { name: 'Spice Garden', ownerName: 'Ravi', ownerPhone: '9811111111', outlets: [{ restaurantId: String(r1._id), outletName: 'Vijay Nagar' }, { restaurantId: String(r2._id) }] });
            assert.equal(res.status, 201, res.text);
            assert.equal(res.body.data.brand.outlets.total, 2);
            const a = await FoodRestaurant.findById(r1._id).lean(); const b = await FoodRestaurant.findById(r2._id).lean();
            assert.equal(String(a.brandId), res.body.data.brand.id);
            assert.equal(a.restaurantName, 'Spice Garden - Vijay Nagar');
            assert.equal(b.restaurantName, 'Palasia Outlet', 'no outlet name given: the restaurant keeps its own name');
            assert.equal((await call('POST', '/brands', { name: '  spice   GARDEN ' })).status, 409, 'the same name, however it is spaced or cased');
            assert.equal(await AuditLog.countDocuments({ action: 'brand.create' }), 1);
        });

        test('list: shape, search, status filter, outlet counts, and a brand with no outlets', async () => {
            const a = await brandOf('Alpha Foods'); const b = await brandOf('Beta Bites', { ownerPhone: '9822222222' });
            const r1 = await makeRestaurant({ zoneId: zoneA._id }); const r2 = await makeRestaurant({ zoneId: zoneA._id, status: 'pending' }); const r3 = await makeRestaurant({ zoneId: zoneA._id, isAcceptingOrders: false });
            await call('POST', `/brands/${a.id}/outlets`, { outlets: [{ restaurantId: String(r1._id), outletName: 'One' }, { restaurantId: String(r2._id), outletName: 'Two' }, { restaurantId: String(r3._id), outletName: 'Three' }] });
            await call('PATCH', `/brands/${b.id}`, { status: 'inactive' });
            const all = (await call('GET', '/brands')).body.data;
            assert.deepEqual(all.brands.map((x) => x.name), ['Alpha Foods', 'Beta Bites']);
            assert.deepEqual(all.brands[0].outlets, { total: 3, approved: 2, pending: 1, open: 1 }, 'open = approved and accepting orders');
            assert.equal(all.brands[1].outlets.total, 0);
            assert.deepEqual([all.counts.active, all.counts.inactive, all.counts.all], [1, 1, 2]);
            assert.deepEqual((await call('GET', '/brands?search=beta')).body.data.brands.map((x) => x.name), ['Beta Bites']);
            assert.deepEqual((await call('GET', '/brands?search=9811111111')).body.data.brands.map((x) => x.name), ['Alpha Foods'], 'by owner phone');
            assert.deepEqual((await call('GET', '/brands?status=inactive')).body.data.brands.map((x) => x.name), ['Beta Bites']);
            assert.equal((await call('GET', '/brands?status[$ne]=x&limit=-5')).status, 200, 'garbage filters fall back, never inject');
        });

        test('permissions: reading needs restaurants.read, changing needs restaurants.write, a request without a token is refused', async () => {
            const reader = await app.makeAdmin({ permissions: ['restaurants.read'] });
            const nobody = await app.makeAdmin({ permissions: ['orders.read'] });
            assert.equal((await call('GET', '/brands', undefined, reader)).status, 200);
            assert.equal((await call('POST', '/brands', { name: 'Nope Brand' }, reader)).status, 403);
            assert.equal((await call('GET', '/brands', undefined, nobody)).status, 403);
            assert.equal((await app.call('GET', '/food/admin/brands', {})).status, 401);
        });
    });

    describe('one brand: outlets, totals, edits', () => {
        test('detail: outlets with their own order and revenue figures, brand totals, cancelled and unpaid orders do not count as revenue', async () => {
            const br = await brandOf();
            const r1 = await makeRestaurant({ zoneId: zoneA._id }); const r2 = await makeRestaurant({ zoneId: zoneB._id });
            await call('POST', `/brands/${br.id}/outlets`, { outlets: [{ restaurantId: String(r1._id), outletName: 'Vijay Nagar' }, { restaurantId: String(r2._id), outletName: 'Palasia' }] });
            await order(r1._id, { total: 300 }); await order(r1._id, { total: 200 }); await order(r1._id, { status: 'cancelled_by_user', total: 999 }); await order(r1._id, { status: 'pending_payment', total: 999 });
            await order(r2._id, { total: 100 }); await order(r2._id, { total: 500, createdAt: new Date(Date.now() - 90 * 86_400_000) });
            const d = (await call('GET', `/brands/${br.id}`)).body.data;
            const o1 = d.outlets.find((o) => o.id === String(r1._id)); const o2 = d.outlets.find((o) => o.id === String(r2._id));
            assert.deepEqual([o1.orders, o1.delivered, o1.revenue], [3, 2, 500], 'unpaid orders are not counted; a cancelled one counts as an order, not as revenue');
            assert.deepEqual([o2.orders, o2.delivered, o2.revenue, o2.orders30, o2.revenue30], [2, 2, 600, 1, 100], 'the 30-day figures leave the old order out');
            assert.deepEqual([d.totals.outlets, d.totals.orders, d.totals.revenue, d.totals.revenue30], [2, 5, 1100, 600]);
            assert.equal(d.outlets.find((o) => o.id === String(r2._id)).zone, 'Zone B');
            assert.equal((await call('GET', '/brands/nope')).status, 400);
            assert.equal((await call('GET', '/brands/64b000000000000000000000')).status, 404);
        });

        test('edit: renaming the brand renames its outlets for customers; a duplicate name is 409; nothing to change is 400; audited with before and after', async () => {
            const br = await brandOf('Old Name');
            const r1 = await makeRestaurant({ zoneId: zoneA._id }); const r2 = await makeRestaurant({ restaurantName: 'Keeps Its Name', zoneId: zoneA._id });
            await call('POST', `/brands/${br.id}/outlets`, { outlets: [{ restaurantId: String(r1._id), outletName: 'Vijay Nagar' }, { restaurantId: String(r2._id) }] });
            await brandOf('Taken Name');
            assert.equal((await call('PATCH', `/brands/${br.id}`, { name: 'Taken Name' })).status, 409);
            assert.equal((await call('PATCH', `/brands/${br.id}`, {})).status, 400);
            const res = await call('PATCH', `/brands/${br.id}`, { name: 'New Name', logo: 'https://x/logo.png' });
            assert.equal(res.status, 200, res.text);
            assert.equal(res.body.data.outletsRenamed, 1);
            assert.equal((await FoodRestaurant.findById(r1._id).lean()).restaurantName, 'New Name - Vijay Nagar');
            assert.equal((await FoodRestaurant.findById(r2._id).lean()).restaurantName, 'Keeps Its Name');
            const au = await AuditLog.findOne({ action: 'brand.update' }).lean();
            assert.equal(au.before.name, 'Old Name'); assert.equal(au.after.name, 'New Name');
        });

        test('attach: an outlet of another brand needs an explicit move; an inactive brand takes none; unknown restaurants and duplicate outlet names are refused', async () => {
            const a = await brandOf('Alpha'); const b = await brandOf('Beta', { ownerPhone: '9833333333' });
            const r1 = await makeRestaurant({ zoneId: zoneA._id, ownerPhone: '9800000001' }); const r2 = await makeRestaurant({ zoneId: zoneA._id, ownerPhone: '9800000001' });
            assert.equal((await call('POST', `/brands/${a.id}/outlets`, { outlets: [{ restaurantId: String(r1._id), outletName: 'North' }] })).status, 200);
            const clash = await call('POST', `/brands/${b.id}/outlets`, { outlets: [{ restaurantId: String(r1._id), outletName: 'North' }] });
            assert.equal(clash.status, 409); assert.equal(clash.body.code, 'OUTLET_IN_OTHER_BRAND');
            assert.equal((await call('POST', `/brands/${b.id}/outlets`, { outlets: [{ restaurantId: String(r1._id), outletName: 'North' }], move: true })).status, 200);
            assert.equal(String((await FoodRestaurant.findById(r1._id).lean()).brandId), b.id, 'moved');
            // the same owner already has "Beta - North": a second outlet cannot take that name
            const dup = await call('POST', `/brands/${b.id}/outlets`, { outlets: [{ restaurantId: String(r2._id), outletName: 'North' }] });
            assert.equal(dup.status, 409, dup.text); assert.equal(dup.body.code, 'DUPLICATE_OUTLET_NAME');
            await call('PATCH', `/brands/${a.id}`, { status: 'inactive' });
            assert.equal((await call('POST', `/brands/${a.id}/outlets`, { outlets: [{ restaurantId: String(r2._id), outletName: 'South' }] })).body.code, 'BRAND_INACTIVE');
            assert.equal((await call('POST', `/brands/${b.id}/outlets`, { outlets: [{ restaurantId: '64b000000000000000000000' }] })).status, 404);
            assert.equal((await call('POST', `/brands/${b.id}/outlets`, { outlets: [] })).status, 400);
        });

        test('rename and detach an outlet; a brand with outlets cannot be removed; once emptied it can, and its name is free again', async () => {
            const br = await brandOf('Chain');
            const r1 = await makeRestaurant({ zoneId: zoneA._id }); const r2 = await makeRestaurant({ zoneId: zoneA._id });
            await call('POST', `/brands/${br.id}/outlets`, { outlets: [{ restaurantId: String(r1._id), outletName: 'One' }, { restaurantId: String(r2._id), outletName: 'Two' }] });
            const ren = await call('PATCH', `/brands/${br.id}/outlets/${r1._id}`, { outletName: 'First' });
            assert.equal(ren.status, 200, ren.text);
            assert.equal((await FoodRestaurant.findById(r1._id).lean()).restaurantName, 'Chain - First');
            assert.equal((await call('PATCH', `/brands/${br.id}/outlets/${r1._id}`, { outletName: '' })).status, 400);
            assert.equal((await call('PATCH', `/brands/${br.id}/outlets/64b000000000000000000000`, { outletName: 'X' })).status, 404);
            const del = await call('DELETE', `/brands/${br.id}`);
            assert.equal(del.status, 409); assert.equal(del.body.code, 'BRAND_HAS_OUTLETS');
            assert.equal((await call('DELETE', `/brands/${br.id}/outlets/${r1._id}`)).status, 200);
            const solo = await FoodRestaurant.findById(r1._id).lean();
            assert.equal(solo.brandId, null); assert.equal(solo.outletName, ''); assert.equal(solo.restaurantName, 'Chain - First', 'it keeps its name, menu, wallet and orders');
            await call('DELETE', `/brands/${br.id}/outlets/${r2._id}`);
            assert.equal((await call('DELETE', `/brands/${br.id}`)).status, 200);
            assert.equal((await call('GET', `/brands/${br.id}`)).status, 404);
            assert.equal((await call('POST', '/brands', { name: 'Chain' })).status, 201, 'the name is free again');
        });
    });

    describe('bulk actions across outlets', () => {
        const setup = async () => {
            const br = await brandOf();
            const live1 = await makeRestaurant({ zoneId: zoneA._id }); const live2 = await makeRestaurant({ zoneId: zoneB._id }); const waiting = await makeRestaurant({ zoneId: zoneA._id, status: 'pending' });
            await call('POST', `/brands/${br.id}/outlets`, { outlets: [live1, live2, waiting].map((x, i) => ({ restaurantId: String(x._id), outletName: `O${i}` })) });
            return { br, live1, live2, waiting };
        };

        test('availability: closes or opens every APPROVED outlet at once (a pending outlet is left alone), or only the ones named', async () => {
            const { br, live1, live2, waiting } = await setup();
            const closed = await call('PATCH', `/brands/${br.id}/availability`, { isAcceptingOrders: false });
            assert.equal(closed.status, 200, closed.text);
            assert.equal(closed.body.data.outlets, 2);
            assert.equal((await FoodRestaurant.findById(live1._id).lean()).isAcceptingOrders, false);
            assert.equal((await FoodRestaurant.findById(live2._id).lean()).isAcceptingOrders, false);
            assert.equal((await FoodRestaurant.findById(waiting._id).lean()).isAcceptingOrders, true, 'a pending outlet is untouched');
            await call('PATCH', `/brands/${br.id}/availability`, { isAcceptingOrders: true, restaurantIds: [String(live1._id)] });
            assert.equal((await FoodRestaurant.findById(live1._id).lean()).isAcceptingOrders, true);
            assert.equal((await FoodRestaurant.findById(live2._id).lean()).isAcceptingOrders, false, 'only the one named');
            assert.equal((await call('PATCH', `/brands/${br.id}/availability`, { isAcceptingOrders: 'yes' })).status, 400);
            assert.equal((await call('PATCH', `/brands/${br.id}/availability`, { isAcceptingOrders: true, restaurantIds: ['nope'] })).status, 400);
            assert.equal((await call('PATCH', `/brands/${br.id}/availability`, { isAcceptingOrders: true, restaurantIds: ['64b000000000000000000000'] })).status, 404, 'an outlet that is not in the brand is not changed');
        });

        test('commission: one percentage on every outlet (or the named ones), bounded, audited with the old values', async () => {
            const { br, live1, live2, waiting } = await setup();
            await FoodRestaurant.updateOne({ _id: live1._id }, { $set: { commissionPercent: 12 } });
            assert.equal((await call('PUT', `/brands/${br.id}/commission`, { commissionPercent: 150 })).status, 400);
            assert.equal((await call('PUT', `/brands/${br.id}/commission`, { commissionPercent: -1 })).status, 400);
            assert.equal((await call('PUT', `/brands/${br.id}/commission`, { commissionPercent: '15' })).status, 400, 'a number, not text');
            const res = await call('PUT', `/brands/${br.id}/commission`, { commissionPercent: 18 });
            assert.equal(res.status, 200, res.text);
            assert.equal(res.body.data.outlets, 3);
            for (const r of [live1, live2, waiting]) assert.equal((await FoodRestaurant.findById(r._id).lean()).commissionPercent, 18);
            await call('PUT', `/brands/${br.id}/commission`, { commissionPercent: 20, restaurantIds: [String(live2._id)] });
            assert.equal((await FoodRestaurant.findById(live2._id).lean()).commissionPercent, 20);
            assert.equal((await FoodRestaurant.findById(live1._id).lean()).commissionPercent, 18);
            const au = (await AuditLog.find({ action: 'brand.commission' }).sort({ createdAt: 1 }).lean())[0];
            assert.equal(au.before.commissions.find((c) => c.id === String(live1._id)).pct, 12, 'the old figure is recorded');
        });
    });

    describe('copying a menu between outlets', () => {
        const menu = async () => {
            const br = await brandOf();
            const src = await makeRestaurant({ zoneId: zoneA._id }); const t1 = await makeRestaurant({ zoneId: zoneA._id }); const t2 = await makeRestaurant({ zoneId: zoneB._id });
            await call('POST', `/brands/${br.id}/outlets`, { outlets: [src, t1, t2].map((x, i) => ({ restaurantId: String(x._id), outletName: `O${i}` })) });
            const global = await makeCategory({ name: 'Mains' });
            const privateCat = await FoodCategory.create({ name: 'House Specials', restaurantId: src._id, createdByRestaurantId: src._id });
            const raita = await FoodAddon.create({ restaurantId: src._id, draft: { name: 'Raita', price: 20 }, published: { name: 'Raita', price: 20 }, approvalStatus: 'approved', isAvailable: true });
            const unused = await FoodAddon.create({ restaurantId: src._id, draft: { name: 'Unused Dip', price: 10 }, published: { name: 'Unused Dip', price: 10 }, approvalStatus: 'approved' });
            const biryani = await makeItem(src._id, { name: 'Chicken Biryani', price: 280, categoryId: global._id, categoryName: 'Mains', addonIds: [raita._id], variantsEnabled: true, variants: [{ name: 'Half', price: 180, addonIds: [raita._id] }, { name: 'Full', price: 280 }] });
            const special = await makeItem(src._id, { name: 'Chef Special', price: 400, categoryId: privateCat._id, categoryName: 'House Specials' });
            await makeItem(src._id, { name: 'Pending Naan', price: 40, approvalStatus: 'pending' });
            await makeItem(src._id, { name: 'Festival Combo', price: 600, isCombo: true });
            return { br, src, t1, t2, global, privateCat, raita, unused, biryani, special };
        };
        const copy = (br, body) => call('POST', `/brands/${br.id}/menu-copy`, body);

        test('copies approved dishes with their sizes, the add-ons they use and the source outlet\'s own categories, onto several outlets at once', async () => {
            const { br, src, t1, t2, global, raita } = await menu();
            const res = await copy(br, { fromRestaurantId: String(src._id), toRestaurantIds: [String(t1._id), String(t2._id)] });
            assert.equal(res.status, 200, res.text);
            assert.equal(res.body.data.sourceDishes, 2, 'two approved dishes (the pending one and the combo are not copied)');
            for (const t of res.body.data.targets) assert.deepEqual([t.copied, t.skipped, t.addonsCopied, t.categoriesCreated, t.skippedCombos], [2, 0, 1, 1, 1]);
            for (const target of [t1, t2]) {
                const items = await FoodItem.find({ restaurantId: target._id }).lean();
                assert.deepEqual(items.map((i) => i.name).sort(), ['Chef Special', 'Chicken Biryani']);
                assert.ok(items.every((i) => i.approvalStatus === 'approved'));
                const b = items.find((i) => i.name === 'Chicken Biryani');
                assert.equal(String(b.categoryId), String(global._id), 'a global category is reused, not copied');
                assert.deepEqual(b.variants.map((v) => [v.name, v.price]), [['Half', 180], ['Full', 280]]);
                const ad = await FoodAddon.find({ restaurantId: target._id }).lean();
                assert.deepEqual(ad.map((a) => a.published.name), ['Raita'], 'only the add-on a copied dish uses');
                assert.deepEqual(b.addonIds.map(String), [String(ad[0]._id)], 'the dish points at the TARGET\'s add-on, not the source\'s');
                assert.deepEqual(b.variants[0].addonIds.map(String), [String(ad[0]._id)]);
                assert.notEqual(String(b.addonIds[0]), String(raita._id));
                const special = items.find((i) => i.name === 'Chef Special');
                const cat = await FoodCategory.findById(special.categoryId).lean();
                assert.equal(String(cat.restaurantId), String(target._id), 'the private category was recreated on the target');
                assert.equal(cat.name, 'House Specials');
            }
            assert.equal(await FoodItem.countDocuments({ restaurantId: src._id }), 4, 'the source outlet is untouched');
            assert.equal(await AuditLog.countDocuments({ action: 'brand.menu_copy' }), 1);
        });

        test('repeating the copy duplicates nothing; mode update brings price, description and diet type in line without touching sizes or deleting anything', async () => {
            const { br, src, t1, biryani } = await menu();
            await copy(br, { fromRestaurantId: String(src._id), toRestaurantIds: [String(t1._id)] });
            const again = await copy(br, { fromRestaurantId: String(src._id), toRestaurantIds: [String(t1._id)] });
            assert.deepEqual([again.body.data.targets[0].copied, again.body.data.targets[0].skipped, again.body.data.targets[0].addonsCopied, again.body.data.targets[0].categoriesCreated], [0, 2, 0, 0]);
            assert.equal(await FoodItem.countDocuments({ restaurantId: t1._id }), 2);
            assert.equal(await FoodAddon.countDocuments({ restaurantId: t1._id }), 1);
            await FoodItem.updateOne({ _id: biryani._id }, { $set: { price: 320, basePrice: 320, description: 'Now with saffron' } });
            await FoodItem.create({ restaurantId: t1._id, name: 'Only Here', price: 10, approvalStatus: 'approved' });
            const sizeIds = (await FoodItem.findOne({ restaurantId: t1._id, name: 'Chicken Biryani' }).lean()).variants.map((v) => String(v._id));
            const upd = await copy(br, { fromRestaurantId: String(src._id), toRestaurantIds: [String(t1._id)], mode: 'update' });
            assert.equal(upd.body.data.targets[0].updated, 2);
            const b = await FoodItem.findOne({ restaurantId: t1._id, name: 'Chicken Biryani' }).lean();
            assert.deepEqual([b.price, b.description], [320, 'Now with saffron']);
            assert.deepEqual(b.variants.map((v) => String(v._id)), sizeIds, 'sizes keep their ids (live carts hold them)');
            assert.ok(await FoodItem.exists({ restaurantId: t1._id, name: 'Only Here' }), 'a dish only the target has is never deleted');
        });

        test('rules: every outlet must be in the brand, the source cannot be a target, bad input is refused, and a zone-limited admin cannot copy outside their zones', async () => {
            const { br, src, t1 } = await menu();
            const stranger = await makeRestaurant({ zoneId: zoneA._id });
            assert.equal((await copy(br, { fromRestaurantId: String(src._id), toRestaurantIds: [String(stranger._id)] })).status, 400, 'a restaurant outside the brand');
            assert.equal((await copy(br, { fromRestaurantId: String(stranger._id), toRestaurantIds: [String(t1._id)] })).status, 400);
            assert.equal((await copy(br, { fromRestaurantId: String(src._id), toRestaurantIds: [] })).status, 400);
            assert.equal((await copy(br, { fromRestaurantId: 'nope', toRestaurantIds: [String(t1._id)] })).status, 400);
            assert.equal((await copy(br, { fromRestaurantId: String(src._id), toRestaurantIds: [String(t1._id)], mode: 'delete-everything' })).status, 400);
            const self = await copy(br, { fromRestaurantId: String(src._id), toRestaurantIds: [String(src._id)] });
            assert.equal(self.status, 200); assert.deepEqual(self.body.data.targets, [], 'copying onto itself does nothing');
            assert.equal(await FoodItem.countDocuments({ restaurantId: src._id }), 4);
            const onlyA = await app.makeAdmin({ permissions: ['foods.write', 'restaurants.read'], foodZoneIds: [zoneA._id] });
            const t2 = (await FoodRestaurant.find({ brandId: br.id, zoneId: zoneB._id }).lean())[0];
            assert.equal((await call('POST', `/brands/${br.id}/menu-copy`, { fromRestaurantId: String(src._id), toRestaurantIds: [String(t2._id)] }, onlyA)).status, 400, 'an outlet in a zone they cannot see');
        });
    });

    describe('reports and zones', () => {
        test('report: per-outlet orders, delivered, cancelled, revenue and average order value, with a date range', async () => {
            const br = await brandOf();
            const r1 = await makeRestaurant({ zoneId: zoneA._id }); const r2 = await makeRestaurant({ zoneId: zoneA._id });
            await call('POST', `/brands/${br.id}/outlets`, { outlets: [{ restaurantId: String(r1._id), outletName: 'A' }, { restaurantId: String(r2._id), outletName: 'B' }] });
            await order(r1._id, { total: 100 }); await order(r1._id, { total: 300 }); await order(r1._id, { status: 'cancelled_by_user', total: 50 }); await order(r2._id, { total: 90, createdAt: new Date(Date.now() - 40 * 86_400_000) });
            const all = (await call('GET', `/brands/${br.id}/report`)).body.data;
            const a = all.outlets.find((o) => o.id === String(r1._id));
            assert.deepEqual([a.orders, a.delivered, a.cancelled, a.revenue, a.avgOrderValue], [3, 2, 1, 400, 200]);
            assert.deepEqual([all.totals.orders, all.totals.revenue], [4, 490]);
            const from = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
            const recent = (await call('GET', `/brands/${br.id}/report?fromDate=${from}`)).body.data;
            assert.deepEqual([recent.totals.orders, recent.totals.revenue], [3, 400], 'the old order is outside the range');
            assert.equal(recent.outlets.find((o) => o.id === String(r2._id)).orders, 0, 'an outlet with no orders in range still appears, with zeros');
        });

        test('a zone-limited sub-admin sees only the outlets in their zones, and cannot change the brand as a whole', async () => {
            const br = await brandOf();
            const inA = await makeRestaurant({ zoneId: zoneA._id }); const inB = await makeRestaurant({ zoneId: zoneB._id });
            await call('POST', `/brands/${br.id}/outlets`, { outlets: [{ restaurantId: String(inA._id), outletName: 'A' }, { restaurantId: String(inB._id), outletName: 'B' }] });
            const onlyA = await app.makeAdmin({ permissions: ['restaurants.read', 'restaurants.write'], foodZoneIds: [zoneA._id] });
            const d = (await call('GET', `/brands/${br.id}`, undefined, onlyA)).body.data;
            assert.deepEqual(d.outlets.map((o) => o.id), [String(inA._id)]);
            assert.equal(d.limitedView, true);
            assert.equal((await call('GET', '/brands', undefined, onlyA)).body.data.brands[0].outlets.total, 1);
            assert.equal((await call('PATCH', `/brands/${br.id}`, { name: 'Renamed' }, onlyA)).status, 403);
            assert.equal((await call('DELETE', `/brands/${br.id}`, undefined, onlyA)).status, 403);
            assert.equal((await call('POST', '/brands', { name: 'Mine' }, onlyA)).status, 403);
            const closed = await call('PATCH', `/brands/${br.id}/availability`, { isAcceptingOrders: false }, onlyA);
            assert.equal(closed.body.data.outlets, 1, 'only their zone');
            assert.equal((await FoodRestaurant.findById(inB._id).lean()).isAcceptingOrders, true, 'the other zone\'s outlet is untouched');
        });
    });

    describe('the restaurant screens know about brands', () => {
        test('creating or editing a restaurant can set its brand and outlet name, names it "<brand> - <outlet>", can take it out again, and the list filters by brand', async () => {
            const br = await brandOf('Taste House');
            const body = { restaurantName: 'Placeholder', ownerName: 'Ravi', ownerPhone: '9811111111', brandId: br.id, outletName: 'Palasia', zoneId: String(zoneA._id) };
            const created = await call('POST', '/restaurants', body);
            assert.equal(created.status, 201, created.text);
            const rid = created.body.data.restaurant.id || created.body.data.restaurant._id;
            const row = await FoodRestaurant.findById(rid).lean();
            assert.equal(String(row.brandId), br.id); assert.equal(row.outletName, 'Palasia');
            assert.equal((await call('POST', '/restaurants', { ...body, restaurantName: 'Other', brandId: '64b000000000000000000000' })).status, 400, 'an unknown brand');
            const standalone = await makeRestaurant({ zoneId: zoneA._id });
            const listed = (await call('GET', `/restaurants?brandId=${br.id}`)).body.data.restaurants;
            assert.deepEqual(listed.map((x) => x.id), [String(rid)]);
            assert.equal(listed[0].brandName, 'Taste House');
            assert.deepEqual((await call('GET', '/restaurants?brandId=none')).body.data.restaurants.map((x) => x.id), [String(standalone._id)], 'standalone restaurants only');
            const out = await call('PATCH', `/restaurants/${rid}`, { brandId: '' });
            assert.equal(out.status, 200, out.text);
            const after = await FoodRestaurant.findById(rid).lean();
            assert.equal(after.brandId, null); assert.equal(after.outletName, '');
            const inactive = await brandOf('Sleepy Brand', { status: 'inactive' });
            assert.equal((await call('PATCH', `/restaurants/${rid}`, { brandId: inactive.id, outletName: 'X' })).body.code, 'BRAND_INACTIVE');
            assert.equal((await call('PATCH', `/restaurants/${rid}`, { brandId: br.id, outletName: 'Vijay Nagar' })).status, 200);
            assert.equal((await FoodRestaurant.findById(rid).lean()).restaurantName, 'Taste House - Vijay Nagar');
            // an admin changing the owner phone also moves the login key, so the owner can sign in with the new number
            assert.equal((await call('PATCH', `/restaurants/${rid}`, { ownerPhone: '+91 98765 43210' })).status, 200);
            const moved = await FoodRestaurant.findById(rid).lean();
            assert.equal(moved.ownerPhoneLast10, '9876543210');
            assert.equal(moved.restaurantNameNormalized, 'taste house - vijay nagar');
        });
    });
});
