import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from './helpers/adminHarness.js';
import { multipart, PNG, JPG } from './helpers/partnerHarness.js';
import { makeRestaurant, makeItem } from './helpers/foodFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodItem } from '../src/verticals/food/domains/menu/food.model.js';
import { FoodCategory } from '../src/verticals/food/domains/menu/category.model.js';
import { FoodAddon } from '../src/verticals/food/domains/menu/addon.model.js';
import { FoodOffer } from '../src/verticals/food/domains/offers/offers.models.js';
import { FoodZone, FoodDeliveryCommissionRule } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { FoodFeeSettings } from '../src/verticals/food/domains/admin/feeSettings.model.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { IdempotencyKey } from '../src/core/idempotency/idempotency.js';
import { settings } from '../src/core/settings/resolver.js';

const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const point = (lng, lat) => ({ type: 'Point', coordinates: [lng, lat] });

describe('menu / inventory / offers audit (restaurant partner, admin and customer sides, real app)', () => {
    let app; let sa; let a; let b; let ta; let tb; let cust; let ct;
    before(async () => {
        app = await startAdminApp();
        await Promise.all([FoodRestaurant.init(), FoodItem.init(), FoodCategory.init(), FoodAddon.init(), FoodOffer.init(), Customer.init(), IdempotencyKey.init()]);
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        settings.invalidateCache();
        sa = await app.superAdmin();
        const zone = await FoodZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        a = await makeRestaurant({ restaurantName: 'Spice Garden', location: point(75.86, 22.72), zoneId: zone._id });
        b = await makeRestaurant({ restaurantName: 'Other Place', location: point(75.87, 22.73), zoneId: zone._id });
        ta = signAccessToken({ userId: String(a._id), role: 'RESTAURANT' });
        tb = signAccessToken({ userId: String(b._id), role: 'RESTAURANT' });
        cust = await Customer.create({ phone: '9400000001' });
        ct = signAccessToken({ userId: String(cust._id), role: 'USER' });
        await FoodFeeSettings.create({ platformFee: 10, gstRate: 5, platformFeeGstRate: 18 });
        await FoodDeliveryCommissionRule.create({ name: 'All', minDistance: 0, maxDistance: null, userDeliveryFee: 20, commissionPerKm: 0, basePayout: 15 });
    });
    const R = (tok) => (method, path, { body, mp } = {}) => {
        if (mp) return app.call(method, `/food/restaurant${path}`, { token: tok, raw: mp.body, headers: { 'content-type': mp.contentType } });
        return app.call(method, `/food/restaurant${path}`, { token: tok, body });
    };
    const mineA = (...x) => R(ta)(...x);
    const mineB = (...x) => R(tb)(...x);
    const ADM = (method, path, body) => app.call(method, `/food/admin${path}`, { token: sa.token, body });
    const calc = (items, over = {}) => app.call('POST', '/food/orders/calculate', { token: ct, body: { restaurantId: String(a._id), items, address: { street: '12 MG', city: 'Indore', state: 'MP', location: point(75.9, 22.75) }, ...over } });
    const publicItems = async (rid = a._id) => {
        const r = await app.call('GET', `/food/restaurant/restaurants/${rid}/menu`);
        assert.equal(r.status, 200, r.text);
        return r.body.data.menu.sections.flatMap((s) => [...s.items, ...s.subsections.flatMap((x) => x.items)]);
    };

    describe('categories', () => {
        test('create, duplicate name, rename, reorder, deactivate, delete with items inside', async () => {
            const c = await mineA('POST', '/categories', { body: { name: 'Starters', sortOrder: 2 } });
            assert.equal(c.status, 201, c.text);
            const id = c.body.data.category.id;
            assert.equal(c.body.data.category.approvalStatus, 'pending');
            assert.equal((await mineA('POST', '/categories', { body: { name: 'starters' } })).status, 409, 'duplicate name, any case');
            assert.equal((await mineA('POST', '/categories', { body: { name: 'x' } })).status, 400, 'too short');
            assert.equal((await mineA('POST', '/categories', { body: { name: 'N'.repeat(81) } })).status, 400, 'too long');
            assert.equal((await mineA('PATCH', `/categories/${id}`, { body: { sortOrder: -1 } })).status, 400);
            const re = await mineA('PATCH', `/categories/${id}`, { body: { name: 'Appetisers', sortOrder: 5, isActive: false } });
            assert.equal(re.status, 200, re.text);
            const doc = await FoodCategory.findById(id).lean();
            assert.deepEqual([doc.name, doc.sortOrder, doc.isActive], ['Appetisers', 5, false]);
            const f = await mineA('POST', '/foods', { body: { name: 'Paneer Tikka', basePrice: 200, foodType: 'Veg', categoryId: id } });
            assert.equal(f.status, 201, f.text);
            const del = await mineA('DELETE', `/categories/${id}`);
            assert.equal(del.status, 409, 'cannot delete a category that holds dishes');
            assert.equal(await FoodCategory.countDocuments({ _id: id }), 1);
            assert.equal((await mineB('PATCH', `/categories/${id}`, { body: { name: 'Hacked' } })).status, 404);
            assert.equal((await mineB('DELETE', `/categories/${id}`)).status, 404);
            await FoodItem.deleteMany({ restaurantId: a._id });
            assert.equal((await mineA('DELETE', `/categories/${id}`)).status, 200);
        });
    });

    describe('duplicate names', () => {
        test('category: refused against own and admin-provided categories (case and spacing blind), also on rename; other restaurants unaffected', async () => {
            await FoodCategory.create({ name: 'Main Course', approvalStatus: 'approved', isApproved: true });
            const dup = (name) => mineA('POST', '/categories', { body: { name } });
            for (const n of ['Main Course', 'main course', '  MAIN   course ']) {
                const r = await dup(n);
                assert.equal(r.status, 409, `${n} -> ${r.status} ${r.text}`);
            }
            const own = await dup('Desserts');
            assert.equal(own.status, 201, own.text);
            assert.equal((await dup('desserts ')).status, 409);
            assert.equal((await dup('Des  serts')).status, 201, 'a different name is fine');
            const other = await mineB('POST', '/categories', { body: { name: 'Desserts' } });
            assert.equal(other.status, 201, 'the same name in another restaurant is fine');
            const ren = await mineA('PATCH', `/categories/${own.body.data.category.id}`, { body: { name: 'main  COURSE' } });
            assert.equal(ren.status, 409, ren.text);
            assert.equal(await FoodCategory.countDocuments({ name: /main\s+course/i }), 1);
        });
        test('dish (spacing blind) and add-on names are refused on create and rename; coupon codes stay unique', async () => {
            const cat = await FoodCategory.create({ name: 'Mains', restaurantId: a._id, approvalStatus: 'approved' });
            const dish = (name) => mineA('POST', '/foods', { body: { name, basePrice: 90, foodType: 'Veg', categoryId: String(cat._id) } });
            assert.equal((await dish('Dal Tadka')).status, 201);
            assert.equal((await dish('dal   tadka')).status, 409);
            const ad = (name) => mineA('POST', '/item-extras', { body: { name, price: 10 } });
            const one = await ad('Extra Cheese');
            assert.equal(one.status, 201, one.text);
            assert.equal((await ad('extra  cheese')).status, 409);
            assert.equal((await mineB('POST', '/item-extras', { body: { name: 'Extra Cheese', price: 10 } })).status, 201);
            const two = await ad('Raita');
            assert.equal((await mineA('PATCH', `/item-extras/${two.body.data.addon.id}`, { body: { name: 'EXTRA CHEESE' } })).status, 409);
            assert.equal((await mineA('PATCH', `/item-extras/${two.body.data.addon.id}`, { body: { price: 15 } })).status, 200, 'editing without renaming is fine');
            const c = { couponCode: 'ONLYONE', discountType: 'percentage', discountValue: 10 };
            assert.equal((await mineA('POST', '/my-deals', { body: c })).status, 201);
            assert.equal((await mineA('POST', '/my-deals', { body: { ...c, couponCode: 'onlyone' } })).status, 409);
        });
    });

    describe('dishes', () => {
        const post = (body) => mineA('POST', '/foods', { body });
        test('price rules: zero, negative, NaN, huge, decimals', async () => {
            for (const p of [0, -5, 'abc', 'NaN', 1e9, 100001, null]) {
                const r = await post({ name: `Dish ${String(p)}`, basePrice: p, foodType: 'Veg' });
                assert.equal(r.status, 400, `price ${p} -> ${r.status} ${r.text}`);
            }
            const ok = await post({ name: 'Decimal', basePrice: 99.999, foodType: 'Veg', discountPercent: 10 });
            assert.equal(ok.status, 201, ok.text);
            assert.equal(ok.body.data.food.basePrice, 100);
            assert.equal(ok.body.data.food.price, 90);
        });
        test('discount bounds, name and description length, prep time', async () => {
            for (const d of [-1, 101, 'x']) assert.equal((await post({ name: 'Disc', basePrice: 100, foodType: 'Veg', discountPercent: d })).status, 400, `discount ${d}`);
            assert.equal((await post({ name: 'L'.repeat(121), basePrice: 100, foodType: 'Veg' })).status, 400);
            assert.equal((await post({ name: 'Desc', description: 'd'.repeat(1001), basePrice: 100, foodType: 'Veg' })).status, 400);
            assert.equal((await post({ name: 'Prep', preparationTime: 'p'.repeat(41), basePrice: 100, foodType: 'Veg' })).status, 400);
            assert.equal((await post({ name: 'A', basePrice: 100, foodType: 'Veg' })).status, 400, 'name too short');
            assert.equal((await post({ name: 'Fine', basePrice: 100, foodType: 'Vegan' })).status, 400, 'bad foodType');
        });
        test('duplicate names: refused on create and on rename in the same category', async () => {
            const cat = await FoodCategory.create({ name: 'Mains', restaurantId: a._id, approvalStatus: 'approved' });
            const one = await post({ name: 'Burger', basePrice: 100, foodType: 'Veg', categoryId: String(cat._id) });
            assert.equal(one.status, 201, one.text);
            assert.equal((await post({ name: 'burger', basePrice: 100, foodType: 'Veg', categoryId: String(cat._id) })).status, 409);
            const two = await post({ name: 'Burger Two', basePrice: 100, foodType: 'Veg', categoryId: String(cat._id) });
            assert.equal(two.status, 201, two.text);
            const ren = await mineA('PATCH', `/foods/${two.body.data.food.id}`, { body: { name: 'BURGER' } });
            assert.equal(ren.status, 409, `rename to an existing name must conflict, got ${ren.status}`);
        });
        test('changing only the discount re-derives the charged price (pending dish)', async () => {
            const r = await post({ name: 'Disc Dish', basePrice: 200, foodType: 'Veg' });
            const id = r.body.data.food.id;
            const u = await mineA('PATCH', `/foods/${id}`, { body: { discountPercent: 25 } });
            assert.equal(u.status, 200, u.text);
            assert.equal(u.body.data.food.price, 150, 'price must follow the discount');
            const live = await FoodItem.findById(id).lean();
            assert.equal(live.price, 150);
        });
        test('sized dishes: a standing discount applies to each size price like the admin form', async () => {
            const r = await post({ name: 'Sized', foodType: 'Veg', variantsEnabled: true, discountPercent: 10, variants: [{ name: 'Small', basePrice: 100 }, { name: 'Large', basePrice: 200 }] });
            assert.equal(r.status, 201, r.text);
            const f = r.body.data.food;
            assert.deepEqual(f.variants.map((v) => v.price), [90, 180], 'charged size prices must carry the discount');
            assert.equal(f.price, 90);
        });
        test('variants: duplicate names, zero variants while enabled, zero price, negative', async () => {
            const base = { name: 'Pz', foodType: 'Veg', variantsEnabled: true };
            assert.equal((await post({ ...base, variants: [{ name: 'S', basePrice: 10 }, { name: 's', basePrice: 20 }] })).status, 400);
            assert.equal((await post({ ...base, variants: [] })).status, 400);
            assert.equal((await post({ ...base, variants: [{ name: 'S', basePrice: 0 }] })).status, 400);
            assert.equal((await post({ ...base, variants: [{ name: 'S', basePrice: -3 }] })).status, 400);
            const ok = await post({ ...base, variants: [{ name: 'S', basePrice: 10.5 }, { name: 'L', basePrice: 20 }] });
            assert.equal(ok.status, 201, ok.text);
            assert.equal(ok.body.data.food.price, 10.5);
        });
        test('image: multipart PNG/JPG are stored through central storage as WebP; garbage is refused', async () => {
            for (const [buf, type, name] of [[PNG, 'image/png', 'a.png'], [JPG, 'image/jpeg', 'a.jpg']]) {
                const mp = multipart({ name: `Img ${name}`, basePrice: '120', foodType: 'Veg' }, [{ name: 'image', filename: name, buffer: buf, type }]);
                const r = await mineA('POST', '/foods', { mp });
                assert.equal(r.status, 201, r.text);
                assert.match(r.body.data.food.image, /\.webp(\?|$)/, `stored image is webp: ${r.body.data.food.image}`);
            }
            const bad = multipart({ name: 'Bad Img', basePrice: '120', foodType: 'Veg' }, [{ name: 'image', filename: 'a.png', buffer: Buffer.from('not an image at all, just text'), type: 'image/png' }]);
            const r = await mineA('POST', '/foods', { mp: bad });
            assert.ok(r.status >= 400 && r.status < 500, `garbage image status ${r.status}`);
            assert.equal(await FoodItem.countDocuments({ name: 'Bad Img' }), 0);
        });
        test('double submit with the same idempotency key creates one dish', async () => {
            const h = { 'idempotency-key': 'dish-key-1' };
            const go = () => app.call('POST', '/food/restaurant/foods', { token: ta, body: { name: 'Twice', basePrice: 50, foodType: 'Veg' }, headers: h });
            const [x, y] = await Promise.all([go(), go()]);
            assert.ok([x.status, y.status].includes(201));
            assert.equal(await FoodItem.countDocuments({ name: 'Twice' }), 1);
        });
        test('ownership: another restaurant gets 404 editing/deleting; foreign ids are refused when referenced', async () => {
            const it = await makeItem(a._id, { name: 'Mine', price: 50, approvalStatus: 'approved' });
            assert.equal((await mineB('PATCH', `/foods/${it._id}`, { body: { name: 'Stolen' } })).status, 404);
            assert.equal((await mineB('DELETE', `/foods/${it._id}`)).status, 404);
            assert.equal((await mineA('PATCH', '/foods/not-an-id', { body: { name: 'Stolen' } })).status, 404);
            const m = await mineB('GET', '/menu');
            assert.equal(JSON.stringify(m.body).includes('Mine'), false);
            const theirs = await makeItem(b._id, { name: 'Theirs', price: 50 });
            assert.equal((await mineA('PATCH', `/foods/${it._id}`, { body: { suggestedItemIds: [String(theirs._id)] } })).status, 400);
            const foreignCat = await FoodCategory.create({ name: 'Foreign', restaurantId: b._id, approvalStatus: 'approved' });
            assert.equal((await mineA('PATCH', `/foods/${it._id}`, { body: { categoryId: String(foreignCat._id) } })).status, 400);
        });
    });

    describe('availability, review and checkout', () => {
        test('sold-out dish cannot be ordered, toggles instantly; pending / rejected dish invisible and not orderable', async () => {
            const it = await makeItem(a._id, { name: 'Dal', price: 100, approvalStatus: 'approved' });
            const line = [{ itemId: String(it._id), quantity: 1 }];
            assert.equal((await calc(line)).status, 200);
            assert.equal((await mineA('PATCH', `/foods/${it._id}`, { body: { isAvailable: false } })).status, 200);
            const off = await calc(line);
            assert.equal(off.status, 400, JSON.stringify(off.body));
            await mineA('PATCH', `/foods/${it._id}`, { body: { isAvailable: true } });
            assert.equal((await calc(line)).status, 200);

            const created = await mineA('POST', '/foods', { body: { name: 'New Dish', basePrice: 80, foodType: 'Veg' } });
            const nid = created.body.data.food.id;
            assert.equal((await publicItems()).some((x) => String(x._id || x.id) === nid), false, 'pending not visible');
            assert.equal((await calc([{ itemId: nid, quantity: 1 }])).status, 400, 'pending not orderable');
            assert.equal((await ADM('PATCH', `/foods/${nid}/reject`, { reason: 'Photo missing' })).status, 200);
            assert.equal((await publicItems()).some((x) => String(x._id || x.id) === nid), false, 'rejected not visible');
            assert.equal((await calc([{ itemId: nid, quantity: 1 }])).status, 400, 'rejected not orderable');
            const seen = (await mineA('GET', '/menu')).body.data.sections.flatMap((s) => s.items).find((x) => x.id === nid);
            assert.equal(seen.approvalStatus, 'rejected');
            assert.equal((await ADM('PATCH', `/foods/${nid}/approve`, {})).status, 200);
            assert.ok((await publicItems()).some((x) => String(x._id || x.id) === nid), 'approved visible');
            assert.equal((await calc([{ itemId: nid, quantity: 1 }])).status, 200);
        });
        test('a dish from another restaurant cannot be ordered through this restaurant', async () => {
            const theirs = await makeItem(b._id, { name: 'Theirs', price: 100, approvalStatus: 'approved' });
            assert.equal((await calc([{ itemId: String(theirs._id), quantity: 1 }])).status, 400);
        });
    });

    describe('add-ons', () => {
        test('create pending, attach, delete while attached detaches it; ownership', async () => {
            const ad = await mineA('POST', '/item-extras', { body: { name: 'Raita', price: 30 } });
            assert.equal(ad.status, 201, ad.text);
            const aid = ad.body.data.addon.id;
            assert.equal((await mineA('POST', '/item-extras', { body: { name: 'Neg', price: -1 } })).status, 400);
            assert.equal((await mineA('POST', '/item-extras', { body: { name: 'Free', price: 0 } })).status, 201, 'a free add-on is allowed');
            assert.equal((await ADM('PATCH', `/item-extras/${aid}/approve`, {})).status, 200);
            const it = await makeItem(a._id, { name: 'Biryani', price: 200, approvalStatus: 'approved' });
            const att = await mineA('PATCH', `/foods/${it._id}`, { body: { addonIds: [aid] } });
            assert.equal(att.status, 200, att.text);
            assert.equal((await mineB('DELETE', `/item-extras/${aid}`)).status, 404);
            const foreign = await FoodAddon.create({ restaurantId: b._id, draft: { name: 'X', price: 5 }, published: { name: 'X', price: 5 }, approvalStatus: 'approved' });
            assert.equal((await mineA('PATCH', `/foods/${it._id}`, { body: { addonIds: [String(foreign._id)] } })).status, 400, 'cannot attach another restaurant add-on');
            assert.equal((await mineA('DELETE', `/item-extras/${aid}`)).status, 200);
            const after = await FoodItem.findById(it._id).lean();
            assert.deepEqual((after.addonIds || []).map(String), []);
            assert.equal((await mineA('GET', '/item-extras')).body.data.addons.some((x) => String(x.id) === aid), false);
        });
    });

    describe('coupons', () => {
        const C = { couponCode: 'SAVE20', discountType: 'percentage', discountValue: 20, minOrderValue: 100 };
        const day = 86400000;
        test('validation: percent bounds, flat vs min order, dates, usage limits, duplicate code', async () => {
            const post = (o) => mineA('POST', '/my-deals', { body: { ...C, ...o } });
            assert.equal((await post({ discountValue: 101 })).status, 400);
            assert.equal((await post({ discountValue: 0 })).status, 400);
            assert.equal((await post({ discountValue: -5 })).status, 400);
            assert.equal((await post({ discountType: 'flat-price', discountValue: 500, minOrderValue: 100 })).status, 400);
            assert.equal((await post({ endDate: new Date(Date.now() - day).toISOString() })).status, 400, 'ended already');
            assert.equal((await post({ startDate: new Date(Date.now() + 2 * day).toISOString(), endDate: new Date(Date.now() + day).toISOString() })).status, 400, 'end before start');
            assert.equal((await post({ startDate: 'garbage' })).status, 400);
            assert.equal((await post({ couponCode: 'a' })).status, 400);
            assert.equal((await post({ usageLimit: -1 })).status, 400);
            assert.equal((await post({ maxDiscount: -1 })).status, 400);
            assert.equal((await post({})).status, 201);
            assert.equal((await post({ couponCode: 'NOLIMIT', usageLimit: 0, perUserLimit: 0 })).status, 201, '0 means unlimited in the coupon systems');
            assert.equal((await post({ couponCode: 'save20' })).status, 409, 'duplicate code, any case');
            assert.equal((await app.call('POST', '/food/restaurant/my-deals', { token: tb, body: { ...C } })).status, 409, 'code is unique platform-wide');
        });
        test('checkout applies percent with cap, flat, min order, pause and expiry; another restaurant coupon is refused', async () => {
            const it = await makeItem(a._id, { name: 'Biryani', price: 400, approvalStatus: 'approved' });
            const cheap = await makeItem(a._id, { name: 'Tea', price: 50, approvalStatus: 'approved' });
            const line = [{ itemId: String(it._id), quantity: 1 }];
            const mk = async (o) => (await mineA('POST', '/my-deals', { body: { ...C, ...o } })).body.data.offer;
            const pct = await mk({ couponCode: 'PCT', maxDiscount: 50 });
            const flat = await mk({ couponCode: 'FLAT', discountType: 'flat-price', discountValue: 60, minOrderValue: 100 });
            const r1 = await calc(line, { couponCode: 'PCT' });
            assert.equal(r1.body.data.pricing.discount, 50, JSON.stringify(r1.body));
            const r2 = await calc(line, { couponCode: 'FLAT' });
            assert.equal(r2.body.data.pricing.discount, 60);
            const r3 = await calc([{ itemId: String(cheap._id), quantity: 1 }], { couponCode: 'FLAT' });
            assert.ok(!r3.body?.data?.pricing?.discount, `below min order must not discount: ${JSON.stringify(r3.body)}`);
            await mineA('PATCH', `/my-deals/${pct.id}/status`, { body: { status: 'paused' } });
            const r4 = await calc(line, { couponCode: 'PCT' });
            assert.ok(!r4.body?.data?.pricing?.discount, 'paused coupon gives nothing');
            await FoodOffer.updateOne({ _id: flat.id }, { endDate: new Date(Date.now() - 1000) });
            const r5 = await calc(line, { couponCode: 'FLAT' });
            assert.ok(!r5.body?.data?.pricing?.discount, 'expired gives nothing');
            assert.equal((await mineA('PATCH', `/my-deals/${flat.id}/status`, { body: { status: 'active' } })).status, 400, 'cannot reactivate an expired coupon');
            const lim = await mk({ couponCode: 'ONCE', usageLimit: 1 });
            await FoodOffer.updateOne({ _id: lim.id }, { usedCount: 1 });
            const r6 = await calc(line, { couponCode: 'ONCE' });
            assert.ok(!r6.body?.data?.pricing?.discount, 'usage limit reached gives nothing');
            await app.call('POST', '/food/restaurant/my-deals', { token: tb, body: { ...C, couponCode: 'BONLY' } });
            const r7 = await calc(line, { couponCode: 'BONLY' });
            assert.ok(!r7.body?.data?.pricing?.discount, 'not valid for this restaurant');
            assert.equal((await mineB('PATCH', `/my-deals/${pct.id}/status`, { body: { status: 'active' } })).status, 404);
            assert.equal((await mineB('DELETE', `/my-deals/${pct.id}`)).status, 404);
        });
    });

    describe('BOGO and freebie', () => {
        test('own dishes only, bad input refused, round trip, deactivate', async () => {
            const mine = await makeItem(a._id, { name: 'Pizza', price: 300, approvalStatus: 'approved' });
            const theirs = await makeItem(b._id, { name: 'Theirs', price: 100, approvalStatus: 'approved' });
            const put = (o) => mineA('PUT', '/bogo-offer', { body: o });
            const bad = await put({ offers: [{ itemId: String(theirs._id), buyQty: 1, getQty: 1 }] });
            assert.equal(bad.status, 400, bad.text);
            const ok = await put({ isActive: true, offers: [{ itemId: String(mine._id), buyQty: 1, getQty: 1 }] });
            assert.equal(ok.status, 200, ok.text);
            assert.equal((await mineA('GET', '/bogo-offer')).body.data.offer.offers.length, 1);
            assert.equal((await put({ isActive: false })).body.data.offer.isActive, false);
            assert.equal((await mineB('GET', '/bogo-offer')).body.data.offer.offers.length, 0);
            assert.equal((await put({})).status, 400);
            const fb = await mineA('PUT', '/freebie-offer', { body: { isActive: true, tiers: [{ minOrderValue: 500, rewardItemId: String(theirs._id) }] } });
            assert.equal(fb.status, 400, fb.text);
            const fok = await mineA('PUT', '/freebie-offer', { body: { isActive: true, tiers: [{ minOrderValue: 500, rewardItemId: String(mine._id) }] } });
            assert.equal(fok.status, 200, fok.text);
        });
    });

    describe('live dishes, references and store 99', () => {
        test('discount-only edit on an approved dish waits for review with the new price, and approving puts it live (plain and sized)', async () => {
            const dal = await makeItem(a._id, { name: 'Dal', price: 100, basePrice: 100, approvalStatus: 'approved', foodType: 'Veg' });
            const r = await mineA('PATCH', `/foods/${dal._id}`, { body: { discountPercent: 20 } });
            assert.equal(r.status, 200, r.text);
            assert.deepEqual(r.body.data.food.review.fields.sort(), ['discountPercent', 'price']);
            assert.equal((await FoodItem.findById(dal._id).lean()).price, 100, 'customers keep the old price until approval');
            assert.equal((await ADM('PATCH', `/foods/${dal._id}/approve`, {})).status, 200);
            const live = await FoodItem.findById(dal._id).lean();
            assert.deepEqual([live.price, live.basePrice, live.discountPercent], [80, 100, 20]);

            const pz = await makeItem(a._id, { name: 'Pizza', price: 200, basePrice: 200, approvalStatus: 'approved', variantsEnabled: true, variants: [{ name: 'Small', price: 200, basePrice: 200 }, { name: 'Large', price: 300, basePrice: 300 }] });
            const s = await mineA('PATCH', `/foods/${pz._id}`, { body: { discountPercent: 10 } });
            assert.equal(s.status, 200, s.text);
            assert.ok(s.body.data.food.review.fields.includes('variants'));
            assert.deepEqual(s.body.data.food.variants.map((v) => [v.price, v.basePrice]), [[180, 200], [270, 300]]);
            await ADM('PATCH', `/foods/${pz._id}/approve`, {});
            const q = await calc([{ itemId: String(pz._id), variantId: String((await FoodItem.findById(pz._id).lean()).variants[1]._id), quantity: 1 }]);
            assert.equal(q.status, 200, q.text);
            assert.equal(q.body.data.pricing.subtotal, 270, 'checkout charges the discounted size price');
        });
        test('a photo sent as a file on a category and an add-on is stored (WebP) and not dropped', async () => {
            const webp = /\.webp(\?|$)/;
            const c = await mineA('POST', '/categories', { mp: multipart({ name: 'With Photo' }, [{ name: 'image', filename: 'c.png', buffer: PNG }]) });
            assert.equal(c.status, 201, c.text);
            assert.match(c.body.data.category.image, webp);
            const c2 = await mineA('POST', '/categories', { body: { name: 'No Photo' } });
            const up = await mineA('PATCH', `/categories/${c2.body.data.category.id}`, { mp: multipart({}, [{ name: 'image', filename: 'c.jpg', buffer: JPG, type: 'image/jpeg' }]) });
            assert.equal(up.status, 200, up.text);
            assert.match(up.body.data.category.image, webp);
            const ad = await mineA('POST', '/item-extras', { mp: multipart({ name: 'Cheese', price: '20' }, [{ name: 'image', filename: 'a.png', buffer: PNG }]) });
            assert.equal(ad.status, 201, ad.text);
            assert.match(ad.body.data.addon.image, webp);
            const dish = await makeItem(a._id, { name: 'Roti', price: 20, approvalStatus: 'approved' });
            const d = await mineA('PATCH', `/foods/${dish._id}`, { mp: multipart({}, [{ name: 'image', filename: 'd.png', buffer: PNG }]) });
            assert.equal(d.status, 200, d.text);
            assert.match(d.body.data.food.image, webp);
        });
        test('store 99: needs a price, never above the normal price or the ceiling', async () => {
            const it = await makeItem(a._id, { name: 'Samosa', price: 40, basePrice: 40, approvalStatus: 'approved' });
            const on = (b) => mineA('PATCH', `/foods/${it._id}`, { body: { showIn99Store: true, ...b } });
            const store = (await mineA('GET', '/store99')).body.data.store;
            assert.equal((await on({})).status, 400, 'no price');
            assert.equal((await on({ store99Price: 0 })).status, 400);
            assert.equal((await on({ store99Price: -1 })).status, 400);
            assert.equal((await on({ store99Price: 41 })).status, 400, 'above normal price');
            assert.equal((await on({ store99Price: store.maxPrice + 1 })).status, 400, 'above ceiling');
            assert.equal((await on({ store99Price: 30 })).status, 200);
        });
        test('combos: price must beat the parts, toggle hides it, a deleted part hides it; a deleted dish is cleaned out of offers', async () => {
            const x = await makeItem(a._id, { name: 'Burger', price: 100, approvalStatus: 'approved' });
            const y = await makeItem(a._id, { name: 'Fries', price: 60, approvalStatus: 'approved' });
            const parts = [{ itemId: String(x._id) }, { itemId: String(y._id) }];
            assert.equal((await mineA('POST', '/combos', { body: { name: 'Meal', comboPrice: 160, components: parts } })).status, 400, 'no cheaper than the parts');
            const ok = await mineA('POST', '/combos', { body: { name: 'Meal', comboPrice: 140, components: parts } });
            assert.equal(ok.status, 201, ok.text);
            const cid = String(ok.body.data.combo._id);
            await ADM('PATCH', `/foods/${cid}/approve`, {});
            const shown = async () => (await publicItems()).some((i) => String(i._id || i.id) === cid);
            assert.equal(await shown(), true);
            assert.equal((await mineA('PATCH', `/combos/${cid}/status`, { body: { isActive: false } })).status, 200);
            assert.equal(await shown(), false);
            assert.equal((await mineB('PATCH', `/combos/${cid}/status`, { body: { isActive: true } })).status, 404);
            await mineA('PATCH', `/combos/${cid}/status`, { body: { isActive: true } });
            await mineA('PUT', '/bogo-offer', { body: { isActive: true, offers: [{ itemId: String(x._id), buyQty: 1, getQty: 1 }] } });
            await mineA('POST', '/my-deals', { body: { couponCode: 'DISHONLY', discountType: 'percentage', discountValue: 10, minOrderValue: 0, itemIds: [String(x._id)] } });
            const del = await mineA('DELETE', `/foods/${x._id}`);
            assert.equal(del.status, 200, del.text);
            assert.equal(await shown(), false, 'combo with a deleted part is hidden');
            const bogo = (await mineA('GET', '/bogo-offer')).body.data.offer;
            assert.equal(bogo.offers.some((o) => String(o.itemId) === String(x._id)), false, 'a BOGO rule for a deleted dish must not stay');
            const o = await FoodOffer.findOne({ couponCode: 'DISHONLY' }).lean();
            assert.equal((o.itemIds || []).map(String).includes(String(x._id)), false, 'a dish-only coupon must not keep a deleted dish id');
            assert.equal(o.status, 'inactive', 'a coupon that was for that one dish is switched off, not widened to every dish');
        });
    });
});
