import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodBrand } from '../src/verticals/food/domains/restaurants/brand.model.js';
import { FoodZone } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { FoodCategory } from '../src/verticals/food/domains/menu/category.model.js';
import { FoodItem } from '../src/verticals/food/domains/menu/food.model.js';
import { FoodAddon } from '../src/verticals/food/domains/menu/addon.model.js';
import { buildOutletDocument, nextOutletCode } from '../src/verticals/food/domains/restaurants/outletForm.js';
import { detectZoneId } from '../src/core/zones/geo.js';
import { fileStorage } from '../src/core/files/storage.js';

/**
 * Dev-only: two real-looking outlets for the owner who signs in with 6268204871, and a full menu for each (categories, dishes with
 * sizes, add-ons), every one with a real photo (Wikimedia Commons, free licences; authors in seedData/amanKurilDhaba/credits.json).
 *   node scripts/seedAmanKurilDhaba.js            add it (safe to run again: anything that exists is refreshed or left alone)
 *   node scripts/seedAmanKurilDhaba.js --remove   take the outlets' menus, add-ons and these categories out again (outlets keep their onboarding record)
 *
 * The owner's own onboarding record becomes the first outlet (Vijay Nagar); the second (Palasia, pure veg) is added next to it.
 * Pictures are stored for real (WebP, public), so every app and panel gets a full link.
 */
const PHONE = '6268204871';
const DATA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'seedData/amanKurilDhaba');
const ALL_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const CATEGORIES = [
    { name: 'Tandoori Starters', image: 'cat-tandoor', scope: 'Both' },
    { name: 'Veg Main Course', image: 'cat-veg', scope: 'Veg' },
    { name: 'Non-Veg Main Course', image: 'cat-nonveg', scope: 'Non-Veg' },
    { name: 'Dum Biryani & Rice', image: 'cat-biryani', scope: 'Both' },
    { name: 'Breads', image: 'cat-breads', scope: 'Veg' },
    { name: 'Desserts', image: 'cat-desserts', scope: 'Veg' },
    { name: 'Lassi, Chai & Coolers', image: 'cat-drinks', scope: 'Veg' },
];

// [name, price, imageKey, description]; sizes: [[label, price]...]
const ADDONS = [
    ['Boondi Raita', 40, 'raita', 'Chilled whisked curd with crisp boondi and roasted cumin.'],
    ['Roasted Papad', 20, 'papad', 'Two crisp roasted papads.'],
    ['Laccha Pyaaz', 25, 'green-salad-1', 'Sliced onion rings with lemon and chaat masala.'],
    ['Kachumber Salad', 40, 'green-salad-2', 'Chopped onion, tomato and green chilli with lemon.'],
    ['Mint Chutney', 15, 'mint-chutney', 'Fresh pudina and coriander chutney.'],
    ['Extra Butter', 20, 'butter', 'A generous slab of white butter.'],
];

// cat index, name, price, veg, image, description, { sizes, addons, prep, pack, rec }
const x = (cat, name, price, veg, image, description, o = {}) => ({ cat, name, price, veg, image, description, ...o });
const DISHES = [
    x(0, 'Paneer Tikka', 260, true, 'paneer-tikka', 'Soft paneer cubes with capsicum and onion, marinated in hung curd and spices, finished in the tandoor.', { addons: ['Mint Chutney', 'Laccha Pyaaz'], prep: '15-20 mins', pack: 15, rec: true }),
    x(0, 'Hara Bhara Kabab', 220, true, 'hara-bhara-kabab', 'Spinach, green peas and potato patties shallow-fried until crisp, served with mint chutney.', { addons: ['Mint Chutney'], prep: '15-20 mins', pack: 15 }),
    x(0, 'Chicken Tikka', 300, false, 'chicken-tikka', 'Boneless chicken marinated overnight in yoghurt, ginger-garlic and kashmiri chilli, grilled in the tandoor.', { sizes: [['Half (4 pcs)', 190], ['Full (8 pcs)', 340]], addons: ['Mint Chutney', 'Laccha Pyaaz'], prep: '20-25 mins', pack: 20, rec: true }),
    x(0, 'Tandoori Chicken', 280, false, 'tandoori-chicken', 'Chicken on the bone with the classic red tandoori marinade, smoky from the clay oven.', { sizes: [['Half', 260], ['Full', 480]], addons: ['Mint Chutney', 'Laccha Pyaaz'], prep: '25-30 mins', pack: 20 }),
    x(0, 'Tandoori Fish Fry', 320, false, 'fish-fry', 'Fish fillets coated in ajwain-spiced gram flour batter and fried golden, with lemon and onion.', { addons: ['Mint Chutney', 'Laccha Pyaaz'], prep: '20-25 mins', pack: 20 }),

    x(1, 'Dal Makhani', 230, true, 'dal-makhani', 'Whole black lentils and rajma simmered overnight on slow fire, finished with butter and cream.', { addons: ['Extra Butter', 'Roasted Papad'], prep: '15-20 mins', pack: 20, rec: true }),
    x(1, 'Paneer Butter Masala', 270, true, 'paneer-butter-masala', 'Paneer in a silky tomato-cashew gravy with butter and a touch of kasuri methi.', { addons: ['Extra Butter'], prep: '15-20 mins', pack: 20, rec: true }),
    x(1, 'Palak Paneer', 250, true, 'palak-paneer', 'Fresh spinach puree cooked with garlic and cumin, with soft paneer cubes.', { prep: '15-20 mins', pack: 20 }),
    x(1, 'Kadai Paneer', 270, true, 'kadai-paneer', 'Paneer tossed with capsicum and onion in a freshly ground kadai masala.', { prep: '15-20 mins', pack: 20 }),
    x(1, 'Chole Masala', 190, true, 'chole', 'Chickpeas cooked slowly with tea, onion and whole spices, the Indori way.', { addons: ['Laccha Pyaaz'], prep: '10-15 mins', pack: 15 }),
    x(1, 'Dal Tadka', 170, true, 'dal-tadka', 'Yellow arhar dal tempered with ghee, garlic, cumin and dry red chilli.', { addons: ['Roasted Papad'], prep: '10-15 mins', pack: 15 }),

    x(2, 'Butter Chicken', 340, false, 'butter-chicken', 'Tandoori chicken pieces in a rich tomato-butter gravy, mildly sweet and creamy.', { sizes: [['Half', 280], ['Full', 480]], addons: ['Extra Butter'], prep: '20-25 mins', pack: 25, rec: true }),
    x(2, 'Chicken Curry', 280, false, 'chicken-curry', 'Home-style chicken curry, onion-tomato masala with whole spices on the bone.', { sizes: [['Half', 240], ['Full', 420]], prep: '20-25 mins', pack: 25 }),
    x(2, 'Mutton Rogan Josh', 440, false, 'rogan-josh', 'Tender mutton cooked in a deep red kashmiri chilli and fennel gravy.', { prep: '30-35 mins', pack: 25 }),
    x(2, 'Egg Curry', 190, false, 'egg-curry', 'Boiled eggs in a spiced onion-tomato gravy.', { prep: '15-20 mins', pack: 20 }),

    x(3, 'Chicken Dum Biryani', 260, false, 'chicken-biryani', 'Long-grain basmati and marinated chicken sealed and cooked on dum, served with raita.', { sizes: [['Half', 220], ['Full', 380]], addons: ['Boondi Raita', 'Roasted Papad', 'Kachumber Salad'], prep: '25-30 mins', pack: 25, rec: true }),
    x(3, 'Mutton Dum Biryani', 360, false, 'mutton-biryani', 'Tender mutton layered with aged basmati, saffron and fried onion, cooked on dum.', { sizes: [['Half', 320], ['Full', 580]], addons: ['Boondi Raita', 'Roasted Papad', 'Kachumber Salad'], prep: '30-35 mins', pack: 25, rec: true }),
    x(3, 'Veg Dum Biryani', 210, true, 'veg-biryani', 'Seasonal vegetables and paneer with basmati, cooked on dum with whole spices.', { sizes: [['Half', 150], ['Full', 260]], addons: ['Boondi Raita', 'Roasted Papad', 'Kachumber Salad'], prep: '25-30 mins', pack: 25 }),
    x(3, 'Egg Biryani', 200, false, 'egg-biryani', 'Spiced boiled eggs layered with basmati and cooked on dum.', { addons: ['Boondi Raita', 'Kachumber Salad'], prep: '20-25 mins', pack: 20 }),
    x(3, 'Jeera Rice', 130, true, 'jeera-rice', 'Steamed basmati tempered with ghee and cumin.', { prep: '10-15 mins', pack: 10 }),

    x(4, 'Butter Naan', 45, true, 'butter-naan', 'Soft leavened bread baked in the tandoor and brushed with butter.', { addons: ['Extra Butter'], prep: '10-15 mins', pack: 5 }),
    x(4, 'Garlic Naan', 55, true, 'garlic-naan', 'Tandoori naan topped with chopped garlic and coriander.', { addons: ['Extra Butter'], prep: '10-15 mins', pack: 5 }),
    x(4, 'Tandoori Roti', 20, true, 'tandoori-roti', 'Whole-wheat roti baked on the tandoor wall.', { prep: '10-15 mins', pack: 3 }),
    x(4, 'Laccha Paratha', 45, true, 'laccha-paratha', 'Flaky layered whole-wheat paratha, crisp outside and soft inside.', { addons: ['Extra Butter'], prep: '10-15 mins', pack: 5 }),

    x(5, 'Gulab Jamun (2 pcs)', 70, true, 'gulab-jamun', 'Warm khoya dumplings soaked in cardamom sugar syrup.', { prep: '5-10 mins', pack: 10 }),
    x(5, 'Gajar Halwa', 110, true, 'gajar-halwa', 'Grated winter carrots cooked in milk and ghee, topped with cashew and khoya.', { prep: '5-10 mins', pack: 10 }),
    x(5, 'Rasmalai (2 pcs)', 120, true, 'rasmalai', 'Soft chhena discs in chilled saffron-cardamom milk with pistachio.', { prep: '5-10 mins', pack: 10 }),

    x(6, 'Sweet Lassi', 70, true, 'sweet-lassi', 'Thick chilled sweet lassi topped with malai.', { prep: '5-10 mins', pack: 5 }),
    x(6, 'Masala Chai', 30, true, 'masala-chai', 'Strong ginger and cardamom tea boiled with milk.', { prep: '5-10 mins', pack: 5 }),
    x(6, 'Fresh Lime Soda', 60, true, 'fresh-lime-soda', 'Fresh lime with chilled soda, sweet or salted.', { prep: '5-10 mins', pack: 5 }),
];

const OUTLETS = [
    {
        outletName: 'Vijay Nagar', addressLine1: 'Plot 56, Scheme 74, Near C21 Mall', area: 'Vijay Nagar', landmark: 'Opposite Satya Sai Square', pincode: '452010', latitude: 22.7533, longitude: 75.8937,
        isVeg: false, openingTime: '11:00', closingTime: '23:30', openDays: ALL_DAYS, deliveryRadiusKm: 7, estimatedDeliveryTimeMinutes: 35,
        cuisines: ['North Indian', 'Biryani', 'Mughlai', 'Tandoor'], photos: ['outlet-1-1', 'chicken-biryani', 'butter-chicken', 'cat-tandoor'], online: true, vegOnly: false,
    },
    {
        outletName: 'Palasia', addressLine1: '12, Palasia Square, AB Road', area: 'Palasia', landmark: 'Near Gurunanak Chauraha', pincode: '452001', latitude: 22.7244, longitude: 75.8839,
        isVeg: true, openingTime: '09:00', closingTime: '22:30', openDays: ALL_DAYS, deliveryRadiusKm: 5, estimatedDeliveryTimeMinutes: 30,
        cuisines: ['North Indian', 'Veg Biryani', 'Tandoor', 'Desserts'], photos: ['outlet-2-1', 'paneer-butter-masala', 'cat-veg', 'cat-breads'], online: true, vegOnly: true,
    },
];

const stored = new Map();
const store = async (key) => {
    if (!key) return '';
    if (!stored.has(key)) stored.set(key, (await fileStorage.put({ buffer: await fs.readFile(path.join(DATA, 'images', `${key}.webp`)), folder: 'restaurant/menu', visibility: 'public' })).url);
    return stored.get(key);
};

const run = async () => {
    if (config.nodeEnv === 'production') throw new Error('seedAmanKurilDhaba is for development only and refuses to run in production');
    const remove = process.argv.includes('--remove');
    await connectMongo();
    await FoodRestaurant.init();

    const owner = await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE, deletedAt: null }).sort({ createdAt: 1 }).lean();
    if (!owner) throw new Error(`No restaurant has the owner phone ${PHONE}.`);
    const brand = await FoodBrand.findById(owner.brandId).lean();
    if (!brand) throw new Error('The owner has no brand record.');
    const outletsNow = await FoodRestaurant.find({ ownerPhoneLast10: PHONE, deletedAt: null }).select('_id outletName').lean();

    if (remove) {
        const ids = outletsNow.map((o) => o._id);
        const d = await FoodItem.deleteMany({ restaurantId: { $in: ids } });
        const a = await FoodAddon.deleteMany({ restaurantId: { $in: ids } });
        let c = 0;
        for (const cat of CATEGORIES) {
            const row = await FoodCategory.findOne({ name: cat.name, restaurantId: { $exists: false } }).lean();
            if (row && !(await FoodItem.exists({ categoryId: row._id }))) { await FoodCategory.deleteOne({ _id: row._id }); c += 1; }
        }
        console.log(`Removed ${d.deletedCount} dish(es), ${a.deletedCount} add-on(s), ${c} categor(ies).`);
        return;
    }

    // categories (shared, approved)
    const cats = [];
    for (const [i, c] of CATEGORIES.entries()) {
        const image = await store(c.image);
        let row = await FoodCategory.findOne({ name: c.name, restaurantId: { $exists: false }, parentId: { $exists: false } });
        if (row) await FoodCategory.updateOne({ _id: row._id }, { $set: { image } });
        else row = await FoodCategory.create({ name: c.name, image, foodTypeScope: c.scope, isActive: true, sortOrder: 100 + i, approvalStatus: 'approved', isApproved: true, approvedAt: new Date() });
        cats.push(row);
    }

    const zones = await FoodZone.find({ isActive: true }).lean();
    const targets = [];
    for (const [i, o] of OUTLETS.entries()) {
        const zoneId = detectZoneId(zones, [o.longitude, o.latitude]);
        if (!zoneId) throw new Error(`No active zone covers ${o.outletName}.`);
        const photos = await Promise.all(o.photos.map(store));
        const { online, vegOnly, photos: _p, ...form } = o;
        const full = { ...form, ownerName: owner.ownerName, ownerEmail: owner.ownerEmail || undefined, ownerPhone: owner.ownerPhone, contactNumber: owner.ownerPhone, city: 'Indore', state: 'Madhya Pradesh', mainImage: photos[0], images: photos.slice(1) };
        let row = i === 0 ? owner : await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE, deletedAt: null, outletName: o.outletName }).lean();
        const doc = buildOutletDocument({ form: full, brand, sibling: owner, zoneId, outletCode: row?.outletCode || await nextOutletCode() });
        if (row) {
            const { restaurantName, brandId, ...rest } = doc;
            await FoodRestaurant.updateOne({ _id: row._id }, { $set: { ...rest, isAcceptingOrders: online, status: 'approved' } });
        } else {
            row = (await FoodRestaurant.create({ ...doc, status: 'approved', isAcceptingOrders: online, rating: 0, totalRatings: 0 })).toObject();
        }
        targets.push({ id: row._id, name: o.outletName, vegOnly });
    }

    // add-ons and dishes, per outlet
    let newDishes = 0; let newAddons = 0;
    for (const t of targets) {
        const addonId = new Map();
        for (const [name, price, imageKey, description] of ADDONS) {
            const image = await store(imageKey);
            const payload = { name, price, description, image, images: [image] };
            let a = await FoodAddon.findOne({ restaurantId: t.id, 'draft.name': name, isDeleted: { $ne: true } });
            if (a) await FoodAddon.updateOne({ _id: a._id }, { $set: { draft: payload, published: payload } });
            else { a = await FoodAddon.create({ restaurantId: t.id, draft: payload, published: payload, approvalStatus: 'approved', approvedAt: new Date() }); newAddons += 1; }
            addonId.set(name, a._id);
        }
        for (const dish of DISHES.filter((d) => !t.vegOnly || d.veg)) {
            const cat = cats[dish.cat];
            const image = await store(dish.image);
            const sizes = dish.sizes?.map(([name, price]) => ({ name, price, basePrice: price }));
            const price = sizes ? Math.min(...sizes.map((s) => s.price)) : dish.price;
            const fields = {
                categoryId: cat._id, categoryName: cat.name, description: dish.description, price, basePrice: price, discountPercent: 0,
                foodType: dish.veg ? 'Veg' : 'Non-Veg', image, variantsEnabled: Boolean(sizes), variants: sizes || [],
                addonIds: (dish.addons || []).map((n) => addonId.get(n)).filter(Boolean), preparationTime: dish.prep || '15-20 mins',
                isRecommended: Boolean(dish.rec), minOrderQuantity: 1, maxOrderQuantity: 0, isActive: true, isAvailable: true,
                packagingCharge: { isEnabled: Boolean(dish.pack), amount: dish.pack || 0, unitsPerCharge: 1 },
                approvalStatus: 'approved', approvedAt: new Date(),
            };
            const existing = await FoodItem.findOne({ restaurantId: t.id, name: dish.name });
            if (existing) await FoodItem.updateOne({ _id: existing._id }, { $set: fields });
            else { await FoodItem.create({ restaurantId: t.id, name: dish.name, ...fields }); newDishes += 1; }
        }
    }
    console.log(`Categories: ${cats.length}. Dishes added: ${newDishes}. Add-ons added: ${newAddons}.`);
    for (const t of targets) console.log(`  ${t.name}: ${await FoodItem.countDocuments({ restaurantId: t.id })} dishes, ${await FoodAddon.countDocuments({ restaurantId: t.id, isDeleted: { $ne: true } })} add-ons`);
};

run()
    .catch((err) => { console.error(err.message); process.exitCode = 1; })
    .finally(() => disconnectMongo());
