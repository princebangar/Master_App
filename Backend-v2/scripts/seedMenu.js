import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodCategory } from '../src/verticals/food/domains/menu/category.model.js';
import { FoodItem } from '../src/verticals/food/domains/menu/food.model.js';
import { FoodAddon } from '../src/verticals/food/domains/menu/addon.model.js';

/**
 * Dev-only: a menu for the ten seeded restaurants, so Categories, Foods, Food Approval, Add-ons and Packaging have real rows.
 *   npm run seed:menu            add it (safe to run again: anything that exists is left alone)
 *   npm run seed:menu -- --remove  take exactly this seeded menu out again
 *
 * Four shared categories; every restaurant gets two dishes in each (eight), a few add-ons, and a packaging charge on the
 * takeaway-style dishes. A few items are left PENDING (two dishes, one add-on, one restaurant-made category) so the approval
 * screens have something to decide. Dishes with sizes (Half/Full, Regular/Large) show how variants look.
 *
 * Packaging charges are set per dish. They are billed only when Packaging Charges is switched to "Restaurant" mode, which this
 * script leaves alone: it changes what customers pay, so it stays the admin's call.
 */
const CATEGORIES = [
    { name: 'Starters & Snacks', image: '/food/chicken_65_crispy.png' },
    { name: 'Main Course', image: '/food/paneer_tikka_masala.png' },
    { name: 'Rice, Breads & Combos', image: '/food/chicken_biryani_deluxe.png' },
    { name: 'Desserts & Beverages', image: '/food/food2.jpeg' },
];
const RESTAURANT_MADE_CATEGORY = { name: "Chef's Specials", image: '/food/food1.jpeg' };

// d(category index, name, price, veg, description, { sizes: [[name, price]...], image, pack: [amount, perUnits], addons: [names], pending })
const d = (cat, name, price, veg, description, o = {}) => ({ cat, name, price, veg, description, ...o });
const MENUS = {
    '9770010001': {
        dishes: [
            d(0, 'Raj Kachori', 90, true, 'Crisp kachori stuffed with sprouts, curd, sweet and green chutney, topped with sev.', { pack: [10, 1], addons: ['Extra Sev'] }),
            d(0, 'Dahi Vada', 70, true, 'Soft lentil vadas in whipped curd with tamarind chutney and roasted cumin.', { pack: [10, 1] }),
            d(1, 'Pav Bhaji', 130, true, 'Butter-rich mashed vegetable bhaji with two toasted pavs, onion and lemon.', { pack: [15, 1], addons: ['Extra Butter'] }),
            d(1, 'Chole Bhature', 120, true, 'Spicy chickpea curry with two fluffy bhature, pickled onion and green chilli.', { pack: [15, 1] }),
            d(2, 'Chaat Combo Platter', 220, true, 'Raj kachori, dahi vada and papdi chaat on one plate, made to share.', { image: '/food/food1.jpeg', pack: [20, 1] }),
            d(2, 'Aloo Paratha Combo', 110, true, 'Two stuffed aloo parathas with curd, butter and pickle.', { pack: [15, 1], addons: ['Extra Butter'] }),
            d(3, 'Jalebi with Rabdi', 90, true, 'Hot crisp jalebis served with chilled thick rabdi.', { pack: [10, 1], addons: ['Extra Rabdi'] }),
            d(3, 'Kulhad Lassi', 60, true, 'Thick sweet lassi in a clay kulhad, topped with malai.', { pack: [5, 1] }),
            d(0, 'Tikki Chaat', 85, true, 'Crisp aloo tikki with chole, curd and chutneys.', { pending: true, pack: [10, 1] }),
        ],
        addons: [['Extra Butter', 20, ''], ['Extra Sev', 10, ''], ['Extra Rabdi', 30, ''], ['Pudina Chutney Cup', 10, 'pending']],
    },
    '9770010002': {
        dishes: [
            d(0, 'Chicken 65', 220, false, 'Spicy deep-fried chicken bites tossed with curry leaves and green chilli.', { image: '/food/chicken_65_crispy.png', pack: [15, 1] }),
            d(0, 'Seekh Kebab', 260, false, 'Minced mutton skewers grilled in the tandoor, served with mint chutney.', { pack: [15, 1] }),
            d(1, 'Butter Chicken', 320, false, 'Tandoori chicken in a creamy tomato-butter gravy.', { pack: [20, 1], addons: ['Extra Gravy'] }),
            d(1, 'Dal Makhani', 220, true, 'Black lentils slow-cooked overnight with butter and cream.', { pack: [20, 1], addons: ['Extra Gravy'] }),
            d(2, 'Chicken Dum Biryani', 240, false, 'Long-grain basmati layered with marinated chicken and sealed on dum.', { sizes: [['Half', 240], ['Full', 420]], image: '/food/chicken_biryani_deluxe.png', pack: [25, 1], addons: ['Extra Raita', 'Boiled Egg'] }),
            d(2, 'Veg Biryani', 220, true, 'Seasonal vegetables and saffron rice cooked on dum.', { image: '/food/veg_biryani_aromatic.png', pack: [25, 1], addons: ['Extra Raita'] }),
            d(3, 'Phirni', 80, true, 'Ground-rice pudding set in a clay bowl with pistachios.', { pack: [10, 1] }),
            d(3, 'Sweet Lassi', 70, true, 'Chilled sweet curd lassi.', { pack: [5, 1] }),
        ],
        addons: [['Extra Raita', 25, ''], ['Boiled Egg', 20, ''], ['Extra Gravy', 40, '']],
    },
    '9770010003': {
        dishes: [
            d(0, 'Sabudana Vada', 80, true, 'Crisp sago and peanut vadas with green chutney.', { pack: [10, 1] }),
            d(0, 'Mawa Kachori', 60, true, 'Flaky kachori filled with sweet mawa and dry fruits.', { pack: [10, 1] }),
            d(1, 'Dal Bafla Thali', 220, true, 'Baked wheat bafla with ghee, panchmel dal, kadhi and garlic chutney.', { image: '/food/food2.jpeg', pack: [25, 1], addons: ['Extra Ghee'] }),
            d(1, 'Gatte ki Sabzi', 190, true, 'Gram flour dumplings in a tangy yoghurt gravy.', { pack: [20, 1] }),
            d(2, 'Dal Baati Churma Combo', 260, true, 'Baati, dal, churma, garlic chutney and papad in one meal.', { pack: [25, 1], addons: ['Extra Ghee', 'Extra Churma'] }),
            d(2, 'Missi Roti (2 pcs)', 50, true, 'Gram-flour rotis cooked on a tawa with ghee.', { pack: [5, 2] }),
            d(3, 'Moong Dal Halwa', 110, true, 'Slow-roasted moong dal halwa with pure ghee and cashews.', { pack: [10, 1] }),
            d(3, 'Masala Chaas', 40, true, 'Spiced buttermilk with roasted cumin and mint.', { pack: [5, 1] }),
        ],
        addons: [['Extra Ghee', 30, ''], ['Extra Churma', 40, ''], ['Green Chutney', 10, '']],
    },
    '9770010004': {
        dishes: [
            d(0, 'Garlic Bread with Cheese', 130, true, 'Toasted baguette with garlic butter and melted mozzarella.', { pack: [10, 1], addons: ['Extra Cheese'] }),
            d(0, 'Peri Peri Chicken Wings', 240, false, 'Six wings tossed in peri peri sauce.', { pack: [15, 1] }),
            d(1, 'Alfredo Pasta', 280, true, 'Penne in a creamy white sauce with garlic and herbs.', { pack: [20, 1], addons: ['Extra Cheese'] }),
            d(1, 'Chicken Lasagna', 320, false, 'Baked layers of pasta, chicken ragu and cheese.', { pack: [25, 1] }),
            d(2, 'Margherita Pizza', 199, true, 'Classic tomato, mozzarella and basil on a hand-tossed base.', { sizes: [['Regular', 199], ['Medium', 349], ['Large', 499]], image: '/food/masala_kulcha.png', pack: [20, 1], addons: ['Extra Cheese', 'Jalapenos', 'Oregano Dip'] }),
            d(2, 'Chicken Sausage Pizza', 269, false, 'Chicken sausage, onion and capsicum with mozzarella.', { sizes: [['Regular', 269], ['Medium', 429], ['Large', 579]], pack: [20, 1], addons: ['Extra Cheese', 'Jalapenos'] }),
            d(3, 'Choco Lava Cake', 110, true, 'Warm chocolate cake with a molten centre.', { pack: [10, 1] }),
            d(3, 'Cold Coffee', 130, true, 'Thick cold coffee with ice cream.', { pack: [5, 1] }),
        ],
        addons: [['Extra Cheese', 40, ''], ['Jalapenos', 25, ''], ['Oregano Dip', 20, '']],
    },
    '9770010005': {
        dishes: [
            d(0, 'Veg Steamed Momos (6 pcs)', 80, true, 'Cabbage, carrot and paneer momos with red chutney.', { pack: [10, 1], addons: ['Schezwan Chutney'] }),
            d(0, 'Chicken Fried Momos (6 pcs)', 130, false, 'Crisp-fried chicken momos with schezwan dip.', { pack: [10, 1], addons: ['Schezwan Chutney', 'Extra Mayo'] }),
            d(1, 'Chicken Thukpa', 160, false, 'Tibetan noodle soup with chicken, vegetables and herbs.', { pack: [15, 1] }),
            d(1, 'Chilli Paneer Gravy', 190, true, 'Paneer cubes in a spicy soy-garlic gravy.', { image: '/food/mushroom_manchurian.png', pack: [20, 1] }),
            d(2, 'Veg Hakka Noodles', 140, true, 'Wok-tossed noodles with crunchy vegetables.', { pack: [20, 1] }),
            d(2, 'Chicken Fried Rice', 170, false, 'Egg-and-chicken fried rice with spring onion.', { image: '/food/chicken_fried_rice.png', pack: [20, 1] }),
            d(3, 'Darjeeling Iced Tea', 90, true, 'Chilled Darjeeling tea with lemon and mint.', { pack: [5, 1] }),
            d(3, 'Mango Shake', 110, true, 'Alphonso mango blended with milk.', { pack: [5, 1] }),
        ],
        addons: [['Schezwan Chutney', 15, ''], ['Extra Mayo', 15, ''], ['Extra 2 Momos', 40, '']],
    },
    '9770010006': {
        dishes: [
            d(0, 'Paneer Tikka', 220, true, 'Tandoor-grilled paneer with bell peppers and mint chutney.', { image: '/food/paneer_tikka_masala.png', pack: [15, 1] }),
            d(0, 'Hara Bhara Kebab', 180, true, 'Spinach, peas and potato kebabs, shallow fried.', { pack: [15, 1] }),
            d(1, 'Shahi Paneer', 240, true, 'Paneer in a rich cashew-tomato gravy.', { pack: [20, 1], addons: ['Extra Paneer'] }),
            d(1, 'Kadhai Veg', 200, true, 'Mixed vegetables in a spicy kadhai masala.', { pack: [20, 1] }),
            d(2, 'Special Thali', 260, true, 'Two sabzis, dal, rice, four rotis, salad, papad and a sweet.', { image: '/food/food2.jpeg', pack: [30, 1], addons: ['Extra Roti', 'Extra Papad'] }),
            d(2, 'Naan & Roti Basket (4 pcs)', 110, true, 'Two butter naan and two tandoori rotis.', { pack: [5, 2], addons: ['Extra Roti'] }),
            d(3, 'Gulab Jamun (2 pcs)', 70, true, 'Warm khoya gulab jamuns in cardamom syrup.', { pack: [10, 1] }),
            d(3, 'Sweet Lassi', 60, true, 'Chilled sweet lassi.', { pack: [5, 1] }),
        ],
        addons: [['Extra Roti', 12, ''], ['Extra Papad', 10, ''], ['Extra Paneer', 50, '']],
    },
    '9770010007': {
        dishes: [
            d(0, 'Medu Vada (2 pcs)', 70, true, 'Crisp urad dal vadas with sambar and chutney.', { pack: [10, 1], addons: ['Extra Sambar', 'Coconut Chutney'] }),
            d(0, 'Mini Idli Sambar', 90, true, 'Bite-size idlis soaked in hot sambar and ghee.', { pack: [10, 1] }),
            d(1, 'Masala Dosa', 120, true, 'Crisp rice dosa with spiced potato masala, sambar and chutneys.', { image: '/food/food1.jpeg', pack: [15, 1], addons: ['Extra Sambar', 'Ghee Podi'] }),
            d(1, 'Onion Uttapam', 110, true, 'Thick rice pancake topped with onion and tomato.', { pack: [15, 1], addons: ['Coconut Chutney'] }),
            d(2, 'Curd Rice', 100, true, 'Soft rice with yoghurt, mustard and curry leaves.', { pack: [15, 1] }),
            d(2, 'Bisi Bele Bath', 130, true, 'Karnataka-style spicy lentil rice with vegetables.', { pack: [15, 1] }),
            d(3, 'Filter Coffee', 50, true, 'South Indian filter coffee in a steel tumbler.', { pack: [5, 1] }),
            d(3, 'Rava Kesari', 70, true, 'Semolina sweet with saffron and cashews.', { pack: [10, 1] }),
        ],
        addons: [['Extra Sambar', 15, ''], ['Coconut Chutney', 10, ''], ['Ghee Podi', 20, '']],
    },
    '9770010008': {
        dishes: [
            d(0, 'Veg Spring Rolls (4 pcs)', 120, true, 'Crisp rolls filled with cabbage and noodles.', { pack: [10, 1] }),
            d(0, 'Chilli Chicken Dry', 230, false, 'Crispy chicken tossed with peppers in a soy-chilli glaze.', { image: '/food/chicken_snack_chilly_1.png', pack: [15, 1] }),
            d(1, 'Veg Manchurian Gravy', 190, true, 'Vegetable dumplings in a garlicky soy gravy.', { image: '/food/mushroom_manchurian.png', pack: [20, 1], addons: ['Extra Gravy'] }),
            d(1, 'Chicken Schezwan Gravy', 250, false, 'Chicken in a fiery schezwan sauce.', { pack: [20, 1], addons: ['Extra Schezwan Sauce', 'Extra Gravy'] }),
            d(2, 'Chicken Fried Rice', 150, false, 'Wok-fried rice with chicken, egg and spring onion.', { sizes: [['Half', 150], ['Full', 240]], image: '/food/chicken_fried_rice.png', pack: [20, 1], addons: ['Extra Schezwan Sauce'] }),
            d(2, 'Veg Hakka Noodles', 160, true, 'Wok-tossed noodles with crunchy vegetables.', { pack: [20, 1], addons: ['Chilli Garlic Oil'] }),
            d(3, 'Honey Noodles with Ice Cream', 130, true, 'Crisp honey-glazed noodles with a scoop of vanilla.', { pack: [10, 1] }),
            d(3, 'Lemon Iced Tea', 80, true, 'Chilled black tea with lemon.', { pack: [5, 1] }),
        ],
        addons: [['Extra Schezwan Sauce', 20, ''], ['Chilli Garlic Oil', 15, ''], ['Extra Gravy', 40, '']],
    },
    '9770010009': {
        dishes: [
            d(0, 'French Fries', 90, true, 'Crisp salted fries.', { pack: [10, 1], addons: ['Peri Peri Dip'] }),
            d(0, 'Chicken Nuggets (6 pcs)', 150, false, 'Golden crumbed chicken nuggets with dip.', { pack: [10, 1], addons: ['Peri Peri Dip'] }),
            d(1, 'Classic Veg Burger', 110, true, 'Crisp veg patty, lettuce, tomato and house sauce.', { pack: [10, 1], addons: ['Extra Cheese Slice'] }),
            d(1, 'Chicken Zinger Burger', 170, false, 'Spicy fried chicken fillet, slaw and mayo in a toasted bun.', { image: '/food/chicken_snack_chilly_1.png', pack: [10, 1], addons: ['Extra Cheese Slice', 'Extra Patty'] }),
            d(2, 'Veg Burger Combo', 190, true, 'Classic veg burger, fries and a soft drink.', { pack: [20, 1] }),
            d(2, 'Chicken Burger Combo', 260, false, 'Zinger burger, fries and a soft drink.', { pack: [20, 1] }),
            d(3, 'Oreo Shake', 140, true, 'Thick Oreo milkshake with whipped cream.', { pack: [5, 1] }),
            d(3, 'Fresh Lime Soda', 60, true, 'Sweet or salted fresh lime soda.', { pack: [5, 1] }),
            d(1, 'Loaded Nachos', 150, true, 'Corn chips with cheese sauce, salsa and jalapenos.', { pending: true, pack: [10, 1] }),
        ],
        addons: [['Extra Cheese Slice', 20, ''], ['Extra Patty', 60, ''], ['Peri Peri Dip', 25, '']],
    },
    '9770010010': {
        dishes: [
            d(0, 'Chicken Tikka', 280, false, 'Boneless chicken marinated in yoghurt and spices, grilled in the tandoor.', { pack: [15, 1], addons: ['Mint Chutney', 'Onion Salad'] }),
            d(0, 'Paneer Tikka', 240, true, 'Smoky tandoori paneer with peppers and onion.', { image: '/food/paneer_tikka_masala.png', pack: [15, 1], addons: ['Mint Chutney'] }),
            d(1, 'Mutton Rogan Josh', 380, false, 'Kashmiri-style mutton in a rich red gravy.', { pack: [25, 1] }),
            d(1, 'Chicken Handi', 320, false, 'Chicken cooked in a clay handi with onion-tomato masala.', { pack: [25, 1] }),
            d(2, 'Mutton Biryani', 350, false, 'Tender mutton and aged basmati cooked on dum.', { sizes: [['Half', 350], ['Full', 620]], image: '/food/mutton_biryani_royal.png', pack: [25, 1], addons: ['Onion Salad'] }),
            d(2, 'Roomali Roti (2 pcs)', 40, true, 'Paper-thin handkerchief rotis.', { pack: [5, 2], addons: ['Extra Roomali'] }),
            d(3, 'Shahi Tukda', 110, true, 'Fried bread soaked in saffron rabdi with nuts.', { pack: [10, 1] }),
            d(3, 'Sweet Lassi', 70, true, 'Chilled sweet lassi.', { pack: [5, 1] }),
        ],
        addons: [['Mint Chutney', 10, ''], ['Onion Salad', 20, ''], ['Extra Roomali', 15, '']],
    },
};

const round2 = (n) => Math.round(n * 100) / 100;

const run = async () => {
    if (config.nodeEnv === 'production') throw new Error('seed:menu is for development only and refuses to run in production');
    const remove = process.argv.includes('--remove');
    await connectMongo();

    const phones = Object.keys(MENUS);
    const restaurants = await FoodRestaurant.find({ ownerPhone: { $in: phones }, deletedAt: null }).select('_id ownerPhone restaurantName').lean();
    if (!restaurants.length) throw new Error('The seeded restaurants are not there. Run "npm run seed:restaurants" first.');
    const ids = restaurants.map((x) => x._id);

    if (remove) {
        const dishes = await FoodItem.deleteMany({ restaurantId: { $in: ids } });
        const addons = await FoodAddon.deleteMany({ restaurantId: { $in: ids } });
        const own = await FoodCategory.deleteMany({ createdByRestaurantId: { $in: ids } });
        let cats = 0;
        for (const c of CATEGORIES) {
            const cat = await FoodCategory.findOne({ name: c.name, restaurantId: { $exists: false } }).lean();
            if (cat && !(await FoodItem.exists({ categoryId: cat._id })) && !(await FoodCategory.exists({ parentId: cat._id }))) { await FoodCategory.deleteOne({ _id: cat._id }); cats += 1; }
        }
        console.log(`Removed ${dishes.deletedCount} dish(es), ${addons.deletedCount} add-on(s), ${cats + own.deletedCount} categor(ies).`);
        return;
    }

    // categories
    const catIds = [];
    let newCats = 0;
    for (const [i, c] of CATEGORIES.entries()) {
        let cat = await FoodCategory.findOne({ name: c.name, restaurantId: { $exists: false }, parentId: { $exists: false } });
        if (!cat) { cat = await FoodCategory.create({ ...c, foodTypeScope: 'Both', isActive: true, sortOrder: i + 1, approvalStatus: 'approved', isApproved: true, approvedAt: new Date() }); newCats += 1; }
        catIds.push(cat);
    }
    const byPhone = new Map(restaurants.map((r) => [r.ownerPhone, r]));
    if (!(await FoodCategory.exists({ name: RESTAURANT_MADE_CATEGORY.name, createdByRestaurantId: byPhone.get('9770010003')?._id }))) {
        const maker = byPhone.get('9770010003');
        if (maker) { await FoodCategory.create({ ...RESTAURANT_MADE_CATEGORY, foodTypeScope: 'Veg', restaurantId: maker._id, createdByRestaurantId: maker._id, approvalStatus: 'pending', isApproved: false, requestedAt: new Date() }); newCats += 1; }
    }

    let newDishes = 0; let newAddons = 0; let skipped = 0;
    for (const [phone, menu] of Object.entries(MENUS)) {
        const rest = byPhone.get(phone);
        if (!rest) continue;
        // add-ons first, so dishes can point at them
        const addonId = new Map();
        for (const [name, price, state] of menu.addons) {
            let a = await FoodAddon.findOne({ restaurantId: rest._id, 'draft.name': name, isDeleted: { $ne: true } });
            if (!a) {
                const payload = { name, price, description: '', image: '' };
                a = await FoodAddon.create(state === 'pending'
                    ? { restaurantId: rest._id, draft: payload, approvalStatus: 'pending', requestedAt: new Date() }
                    : { restaurantId: rest._id, draft: payload, published: payload, approvalStatus: 'approved', approvedAt: new Date() });
                newAddons += 1;
            }
            addonId.set(name, a._id);
        }
        for (const x of menu.dishes) {
            if (await FoodItem.exists({ restaurantId: rest._id, name: x.name })) { skipped += 1; continue; }
            const cat = catIds[x.cat];
            const sizes = x.sizes?.map(([name, price]) => ({ name, price, basePrice: price }));
            await FoodItem.create({
                restaurantId: rest._id, categoryId: cat._id, categoryName: cat.name, name: x.name, description: x.description,
                price: sizes ? Math.min(...sizes.map((s) => s.price)) : x.price, basePrice: sizes ? Math.min(...sizes.map((s) => s.price)) : x.price,
                discountPercent: 0, foodType: x.veg ? 'Veg' : 'Non-Veg', image: x.image || '',
                variantsEnabled: Boolean(sizes), variants: sizes || [],
                addonIds: (x.addons || []).map((n) => addonId.get(n)).filter(Boolean),
                preparationTime: x.cat === 3 ? '5-10 mins' : x.cat === 0 ? '10-15 mins' : '20-25 mins',
                isRecommended: x.cat === 2 && !x.pending, minOrderQuantity: 1, maxOrderQuantity: 0,
                packagingCharge: { isEnabled: Boolean(x.pack), amount: x.pack?.[0] || 0, unitsPerCharge: x.pack?.[1] || 1 },
                approvalStatus: x.pending ? 'pending' : 'approved', ...(x.pending ? { requestedAt: new Date() } : { approvedAt: new Date() }),
            });
            newDishes += 1;
        }
    }
    const totalDishes = await FoodItem.countDocuments({ restaurantId: { $in: ids } });
    const pendingDishes = await FoodItem.countDocuments({ restaurantId: { $in: ids }, approvalStatus: 'pending' });
    const pendingAddons = await FoodAddon.countDocuments({ restaurantId: { $in: ids }, approvalStatus: 'pending', isDeleted: { $ne: true } });
    console.log(`Categories: ${newCats} added. Dishes: ${newDishes} added, ${skipped} already there. Add-ons: ${newAddons} added.`);
    console.log(`In the database now (these ten restaurants): ${totalDishes} dishes (${pendingDishes} pending approval), ${await FoodAddon.countDocuments({ restaurantId: { $in: ids }, isDeleted: { $ne: true } })} add-ons (${pendingAddons} pending).`);
    console.log(`Average dish price: Rs ${round2((await FoodItem.aggregate([{ $match: { restaurantId: { $in: ids } } }, { $group: { _id: null, a: { $avg: '$price' } } }]))[0]?.a || 0)}.`);
};

run()
    .catch((err) => { console.error(err.message); process.exitCode = 1; })
    .finally(() => disconnectMongo());
