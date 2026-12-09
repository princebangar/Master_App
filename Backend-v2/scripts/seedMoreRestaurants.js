import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodRestaurantCommission } from '../src/verticals/food/domains/admin/restaurantCommission.model.js';
import { FoodZone } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { FoodCategory } from '../src/verticals/food/domains/menu/category.model.js';
import { FoodItem } from '../src/verticals/food/domains/menu/food.model.js';
import { FoodAddon } from '../src/verticals/food/domains/menu/addon.model.js';
import { AdminAccount } from '../src/core/identity/admin.model.js';
import { hashPassword } from '../src/core/identity/password.js';
import { zoneContains } from '../src/core/zones/geo.js';
import { fileStorage } from '../src/core/files/storage.js';

/**
 * Dev-only: nineteen more APPROVED restaurants in Indore, each with a full menu (8 dishes in the 4 shared categories, add-ons, a few sizes),
 * real discounts, stored WebP photos, and an offer line on some, so the Food home has a lot to show: many cuisines, near and far, one that is
 * closed right now and one that has paused orders. They sit beside the first ten (seedRestaurants.js) and never touch them.
 *   node scripts/seedMoreRestaurants.js            add them (safe to run again: a restaurant that exists is left alone)
 *   node scripts/seedMoreRestaurants.js --remove   take exactly these nineteen (and their menus) out again
 *
 * Names, owners, phones, PAN, FSSAI and bank details are made up. Areas and map positions are real places in Indore.
 * Every restaurant signs in to the web portal with owner@<name>.seed.superapp.dev and the password below.
 */
const PORTAL_PASSWORD = 'Restaurant@123';
const ALL_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const PHOTOS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../Frontend/public/food');
// food1.jpeg and food2.jpeg are advertising billboards, not dishes, so they are never used.
const COVERS = {
    indian: ['paneer_tikka_masala.png', 'masala_kulcha.png', 'veg_biryani_aromatic.png'],
    biryani: ['chicken_biryani_deluxe.png', 'mutton_biryani_royal.png', 'wings_biryani_1.png'],
    snack: ['chicken_65_crispy.png', 'chicken_snack_chilly_1.png', 'masala_kulcha.png'],
    chinese: ['chicken_fried_rice.png', 'mushroom_manchurian.png', 'chicken_65_crispy.png'],
    sea: ['fish_curry_kerala.png', 'prawns_biryani_spicy.png', 'chicken_biryani_sp_1.png'],
    sweet: ['masala_kulcha.png', 'veg_biryani_aromatic.png', 'paneer_tikka_masala.png'],
};

// r(name, owner, area, address, landmark, pin, lat, lng, cuisines, pureVeg, open, close, minutes, rating, ratings, cover, extra)
const r = (restaurantName, ownerName, area, addressLine1, landmark, pincode, lat, lng, cuisines, pureVeg, open, close, minutes, rating, ratings, cover, extra = {}) => ({
    restaurantName, ownerName, area, addressLine1, landmark, pincode, lat, lng, cuisines, pureVeg, open, close, minutes, rating, ratings, cover, ...extra,
});
// d(category 0-3, name, price (MRP), veg, description, { sizes: [[name, price]...], addons: [names] })
const d = (cat, name, price, veg, description, o = {}) => ({ cat, name, price, veg, description, ...o });

export const MORE = [
    {
        ...r('Malharganj Poha Jalebi Point', 'Dinesh Soni', 'Malharganj', '31, Malharganj Main Road', 'Near Malharganj Chauraha', '452002', 22.7248, 75.8606, ['Poha', 'Breakfast', 'Sweets'], true, '06:30', '22:30', 20, 4.5, 3120, 'sweet', { offer: '20% OFF up to ₹60' }),
        addons: [['Extra Sev', 10], ['Extra Jalebi (2 pcs)', 30]],
        dishes: [
            d(0, 'Indori Poha', 40, true, 'Steamed flattened rice with peanuts, sev and a squeeze of lemon.', { addons: ['Extra Sev'] }),
            d(0, 'Samosa Kachori Plate', 60, true, 'One samosa and one kachori with two chutneys.'),
            d(1, 'Dal Pakwan', 90, true, 'Crisp pakwan with chana dal, chutney and onion.'),
            d(1, 'Aloo Puri Sabzi', 80, true, 'Four puris with spiced potato sabzi.'),
            d(2, 'Kachori Sabzi Combo', 110, true, 'Two kachoris, aloo sabzi and chutney.'),
            d(2, 'Poha Jalebi Combo', 85, true, 'A plate of poha with hot jalebi on the side.', { addons: ['Extra Jalebi (2 pcs)'] }),
            d(3, 'Hot Jalebi (250 g)', 70, true, 'Freshly fried saffron jalebis.', { addons: ['Extra Jalebi (2 pcs)'] }),
            d(3, 'Masala Chai', 20, true, 'Strong ginger-cardamom tea in a kulhad.'),
        ],
    },
    {
        ...r('Navlakha Cafe & Sandwich Co.', 'Ishita Rao', 'Navlakha', '12, Navlakha Square', 'Near Navlakha Bus Stand', '452001', 22.7102, 75.8787, ['Cafe', 'Sandwiches', 'Beverages'], false, '09:00', '23:30', 25, 4.3, 980, 'snack', { offer: 'Free delivery' }),
        addons: [['Extra Cheese Slice', 20], ['Peri Peri Mayo', 15]],
        dishes: [
            d(0, 'Loaded Fries', 130, true, 'Fries with cheese sauce, jalapenos and peri peri seasoning.', { addons: ['Peri Peri Mayo'] }),
            d(0, 'Chicken Popcorn', 170, false, 'Crispy bite-size chicken with a garlic dip.'),
            d(1, 'Grilled Veg Sandwich', 120, true, 'Veggies, cheese and green chutney in toasted multigrain bread.', { addons: ['Extra Cheese Slice'] }),
            d(1, 'Chicken Club Sandwich', 190, false, 'Triple-decker with grilled chicken, egg, lettuce and mayo.', { addons: ['Extra Cheese Slice'] }),
            d(2, 'Sandwich & Fries Combo', 210, true, 'Grilled veg sandwich, fries and a soft drink.'),
            d(2, 'Pesto Panini', 180, true, 'Pressed panini with basil pesto, mozzarella and tomato.'),
            d(3, 'Cold Coffee', 120, true, 'Thick cold coffee with a scoop of vanilla.', { sizes: [['Regular', 120], ['Large', 170]] }),
            d(3, 'Brownie with Ice Cream', 140, true, 'Warm walnut brownie with vanilla ice cream.'),
        ],
    },
    {
        ...r('LIG Roll Express', 'Ankit Dubey', 'LIG Colony', '77, LIG Main Road', 'Near LIG Square', '452008', 22.7385, 75.887, ['Rolls', 'Fast Food', 'Wraps'], false, '11:00', '23:59', 25, 4.1, 1450, 'snack'),
        addons: [['Extra Egg', 15], ['Extra Cheese', 20]],
        dishes: [
            d(0, 'Veg Spring Roll (4 pcs)', 90, true, 'Crisp rolls filled with cabbage and noodles.'),
            d(0, 'Chicken Lollipop (4 pcs)', 180, false, 'Fried chicken lollipops with schezwan dip.'),
            d(1, 'Paneer Tikka Roll', 110, true, 'Tandoori paneer, onion and mint chutney in a rumali roll.', { addons: ['Extra Cheese'] }),
            d(1, 'Egg Chicken Roll', 130, false, 'Egg-wrapped roll with chicken tikka and onion.', { addons: ['Extra Egg'] }),
            d(2, 'Roll Combo (2 rolls + drink)', 220, true, 'Any two veg rolls and a cold drink.'),
            d(2, 'Chicken Kathi Roll Combo', 250, false, 'Two chicken rolls and fries.'),
            d(3, 'Masala Soda', 40, true, 'Fizzy lemon soda with chaat masala.'),
            d(3, 'Choco Shake', 110, true, 'Chocolate milkshake with ice cream.'),
        ],
    },
    {
        ...r('Annapurna Punjabi Dhaba', 'Harpreet Singh', 'Annapurna', '5, Annapurna Main Road', 'Opposite Annapurna Mandir', '452009', 22.6935, 75.835, ['Punjabi', 'North Indian', 'Tandoor'], false, '11:00', '23:30', 35, 4.4, 2640, 'indian', { offer: '₹100 OFF above ₹499' }),
        addons: [['Extra Butter', 20], ['Laccha Pyaz', 15]],
        dishes: [
            d(0, 'Amritsari Fish Fry', 280, false, 'Gram-flour fried fish with ajwain and chutney.'),
            d(0, 'Paneer Tikka', 230, true, 'Tandoor-grilled paneer with peppers.', { addons: ['Laccha Pyaz'] }),
            d(1, 'Dal Makhani', 210, true, 'Slow-cooked black lentils with butter and cream.', { addons: ['Extra Butter'] }),
            d(1, 'Butter Chicken', 310, false, 'Tandoori chicken in a creamy tomato gravy.', { addons: ['Extra Butter'] }),
            d(2, 'Chicken Biryani', 260, false, 'Dum biryani with tender chicken and raita.', { sizes: [['Half', 260], ['Full', 450]] }),
            d(2, 'Butter Naan (2 pcs)', 70, true, 'Soft tandoori naan brushed with butter.', { addons: ['Extra Butter'] }),
            d(3, 'Lassi (Sweet)', 70, true, 'Thick Punjabi lassi with malai.'),
            d(3, 'Gajar Halwa', 110, true, 'Warm carrot halwa with khoya and nuts.'),
        ],
    },
    {
        ...r('Udupi Tiffin House', 'Ramesh Shetty', 'Race Course Road', '19, Race Course Road', 'Near Gandhi Hall', '452003', 22.721, 75.88, ['South Indian', 'Dosa', 'Tiffin'], true, '07:00', '22:30', 25, 4.6, 2210, 'indian'),
        addons: [['Extra Sambar', 15], ['Ghee Roast Upgrade', 25]],
        dishes: [
            d(0, 'Idli Vada Combo', 80, true, 'Two idlis and a medu vada with sambar and chutneys.', { addons: ['Extra Sambar'] }),
            d(0, 'Rava Idli', 70, true, 'Soft semolina idlis with coconut chutney.'),
            d(1, 'Mysore Masala Dosa', 130, true, 'Red-chutney dosa with spiced potato.', { addons: ['Ghee Roast Upgrade'] }),
            d(1, 'Podi Uttapam', 110, true, 'Thick uttapam coated in gunpowder spice.'),
            d(2, 'Lemon Rice & Curd Rice Combo', 120, true, 'Tangy lemon rice and cool curd rice with pickle.'),
            d(2, 'Mini Tiffin', 160, true, 'Idli, vada, dosa piece, upma and kesari bath.'),
            d(3, 'Filter Coffee', 45, true, 'South Indian filter coffee in a steel tumbler.'),
            d(3, 'Kesari Bath', 60, true, 'Semolina sweet with saffron and ghee.'),
        ],
    },
    {
        ...r('Sapna Sangeeta Shawarma Station', 'Zaid Ansari', 'Sapna Sangeeta', '44, Sapna Sangeeta Road', 'Near Sapna Sangeeta Square', '452001', 22.7123, 75.8735, ['Shawarma', 'Lebanese', 'Rolls'], false, '12:00', '01:00', 25, 4.2, 1710, 'snack', { offer: '15% OFF' }),
        addons: [['Extra Garlic Sauce', 10], ['Extra Chicken', 50]],
        dishes: [
            d(0, 'Hummus & Pita', 140, true, 'Creamy hummus with warm pita and olive oil.'),
            d(0, 'Falafel (6 pcs)', 130, true, 'Crisp chickpea falafel with tahini dip.'),
            d(1, 'Chicken Shawarma', 120, false, 'Grilled chicken, pickles and garlic sauce in a pita roll.', { addons: ['Extra Garlic Sauce', 'Extra Chicken'] }),
            d(1, 'Paneer Shawarma', 110, true, 'Spiced paneer with veggies and garlic sauce.', { addons: ['Extra Garlic Sauce'] }),
            d(2, 'Shawarma Platter', 260, false, 'Chicken shawarma strips, rice, salad and hummus.'),
            d(2, 'Veg Falafel Wrap Combo', 190, true, 'Falafel wrap, fries and a drink.'),
            d(3, 'Mint Lemonade', 70, true, 'Fresh mint and lemon cooler.'),
            d(3, 'Baklava (2 pcs)', 120, true, 'Layered pastry with pistachio and honey.'),
        ],
    },
    {
        ...r('Bengali Square Biryani Bazaar', 'Salman Khan', 'Bengali Square', '8, Bengali Square Main Road', 'Near Bengali Chauraha', '452016', 22.7457, 75.9086, ['Biryani', 'Hyderabadi', 'Mughlai'], false, '11:00', '23:30', 35, 4.3, 3050, 'biryani', { offer: 'Free dessert above ₹399' }),
        addons: [['Extra Raita', 25], ['Boiled Egg', 20]],
        dishes: [
            d(0, 'Chicken 65', 220, false, 'Spicy fried chicken with curry leaves.'),
            d(0, 'Paneer 65', 200, true, 'Crisp paneer in a spicy South Indian coating.'),
            d(1, 'Mutton Keema', 330, false, 'Minced mutton cooked with whole spices.'),
            d(1, 'Mirchi ka Salan', 150, true, 'Green chillies in a peanut-sesame gravy.'),
            d(2, 'Hyderabadi Chicken Dum Biryani', 250, false, 'Layered basmati with marinated chicken, sealed on dum.', { sizes: [['Half', 250], ['Full', 440]], addons: ['Extra Raita', 'Boiled Egg'] }),
            d(2, 'Veg Dum Biryani', 210, true, 'Seasonal vegetables and saffron rice on dum.', { addons: ['Extra Raita'] }),
            d(3, 'Double ka Meetha', 90, true, 'Hyderabadi bread pudding with rabdi.'),
            d(3, 'Rooh Afza Falooda', 120, true, 'Rose milk, vermicelli and ice cream.'),
        ],
    },
    {
        ...r('Coastal Catch Seafood Kitchen', 'Joseph D’Souza', 'Mahalakshmi Nagar', '63, Mahalakshmi Nagar Main Road', 'Near Scheme 94 Gate', '452010', 22.744, 75.897, ['Seafood', 'Coastal', 'Kerala'], false, '12:00', '23:00', 40, 4.4, 640, 'sea'),
        addons: [['Extra Appam', 25], ['Lemon Rice', 60]],
        dishes: [
            d(0, 'Prawns Koliwada', 320, false, 'Spiced fried prawns with lime.'),
            d(0, 'Fish Fingers', 260, false, 'Crumb-fried fish strips with tartare dip.'),
            d(1, 'Kerala Fish Curry', 340, false, 'Kokum and coconut fish curry.', { addons: ['Extra Appam'] }),
            d(1, 'Goan Prawn Curry', 380, false, 'Prawns in a tangy coconut gravy.', { addons: ['Extra Appam'] }),
            d(2, 'Prawns Biryani', 360, false, 'Fragrant rice layered with spiced prawns.', { sizes: [['Half', 360], ['Full', 640]] }),
            d(2, 'Appam & Stew (veg)', 210, true, 'Lacy appams with a coconut vegetable stew.'),
            d(3, 'Tender Coconut Payasam', 120, true, 'Chilled coconut milk payasam.'),
            d(3, 'Sol Kadhi', 70, true, 'Pink kokum and coconut digestive.'),
        ],
    },
    {
        ...r('Old Palasia Healthy Bowl', 'Nisha Kapoor', 'Old Palasia', '2, Old Palasia Main Road', 'Near Chhappan Dukan', '452018', 22.726, 75.88, ['Healthy', 'Salads', 'Bowls'], true, '08:00', '22:00', 25, 4.5, 870, 'indian', { offer: '10% OFF' }),
        addons: [['Extra Paneer', 50], ['Hummus Dip', 30]],
        dishes: [
            d(0, 'Sprouts Chaat Cup', 110, true, 'Sprouts, pomegranate, cucumber and lemon.'),
            d(0, 'Quinoa Tikki (4 pcs)', 150, true, 'Pan-seared quinoa and veggie tikkis.', { addons: ['Hummus Dip'] }),
            d(1, 'Mediterranean Bowl', 240, true, 'Quinoa, falafel, hummus, olives and greens.', { addons: ['Hummus Dip', 'Extra Paneer'] }),
            d(1, 'Paneer Power Bowl', 230, true, 'Grilled paneer, brown rice and roasted veggies.', { addons: ['Extra Paneer'] }),
            d(2, 'Millet Khichdi Combo', 190, true, 'Millet khichdi with kadhi and salad.'),
            d(2, 'Greek Salad Wrap Combo', 210, true, 'Greek salad wrap with a fresh juice.'),
            d(3, 'Green Detox Smoothie', 150, true, 'Spinach, apple, cucumber and lime.'),
            d(3, 'Date & Nut Energy Balls (4)', 130, true, 'No-sugar date and almond balls.'),
        ],
    },
    {
        ...r('Indrapuri Ice Cream & Shakes', 'Gaurav Saxena', 'Indrapuri', '15, Indrapuri Colony', 'Near Indrapuri Garden', '452001', 22.7345, 75.8695, ['Desserts', 'Ice Cream', 'Shakes'], true, '12:00', '23:59', 20, 4.6, 1920, 'sweet', { offer: 'Buy 1 Get 1 on shakes' }),
        addons: [['Extra Scoop', 40], ['Choco Chips', 15]],
        dishes: [
            d(0, 'Waffle with Nutella', 150, true, 'Hot waffle with Nutella and banana.', { addons: ['Choco Chips'] }),
            d(0, 'Dessert Nachos', 140, true, 'Cinnamon chips with chocolate and ice cream.'),
            d(1, 'Brownie Sundae', 170, true, 'Brownie, two scoops, hot fudge and nuts.', { addons: ['Extra Scoop'] }),
            d(1, 'Hot Chocolate Fudge', 160, true, 'Vanilla ice cream under a hot fudge pour.'),
            d(2, 'Family Ice Cream Tub (500 ml)', 260, true, 'Choose-your-flavour family tub.'),
            d(2, 'Kulfi Falooda Combo', 190, true, 'Matka kulfi with falooda and rabdi.'),
            d(3, 'Oreo Thick Shake', 150, true, 'Oreo milkshake with whipped cream.', { sizes: [['Regular', 150], ['Large', 210]] }),
            d(3, 'Mango Mastani', 160, true, 'Mango shake with ice cream and dry fruits.'),
        ],
    },
    {
        ...r('Khajrana Tandoori Nights', 'Imtiyaz Ali', 'Khajrana', '28, Khajrana Main Road', 'Near Khajrana Ganesh Mandir', '452016', 22.7295, 75.905, ['Tandoor', 'Kebabs', 'Mughlai'], false, '17:00', '01:00', 35, 4.3, 1330, 'biryani', { offer: '₹75 OFF above ₹399' }),
        addons: [['Mint Chutney', 10], ['Onion Rings', 20]],
        dishes: [
            d(0, 'Murgh Malai Tikka', 290, false, 'Creamy cashew-marinated chicken from the tandoor.', { addons: ['Mint Chutney'] }),
            d(0, 'Soya Chaap Tikka', 190, true, 'Smoky chaap with tandoori spices.', { addons: ['Mint Chutney', 'Onion Rings'] }),
            d(1, 'Chicken Handi', 320, false, 'Clay-pot chicken with onion-tomato masala.'),
            d(1, 'Dal Tadka', 170, true, 'Yellow dal with garlic tadka.'),
            d(2, 'Tandoori Platter (Non-veg)', 520, false, 'Chicken tikka, seekh kebab, wings and naan.'),
            d(2, 'Roomali & Raita Combo', 120, true, 'Four roomali rotis with raita.'),
            d(3, 'Firni', 80, true, 'Chilled ground-rice pudding.'),
            d(3, 'Jaljeera', 50, true, 'Cumin-mint cooler.'),
        ],
    },
    {
        ...r('Sudama Nagar Gujarati Rasoi', 'Hetal Patel', 'Sudama Nagar', '90, Sudama Nagar Main Road', 'Near Sudama Nagar Chauraha', '452009', 22.6992, 75.8422, ['Gujarati', 'Thali', 'Farsan'], true, '10:30', '22:00', 30, 4.5, 1180, 'indian'),
        addons: [['Extra Roti', 8], ['Extra Chaas', 20]],
        dishes: [
            d(0, 'Khaman Dhokla', 70, true, 'Soft steamed gram-flour cake with chutney.'),
            d(0, 'Fafda Jalebi', 80, true, 'Crisp fafda with papaya chutney and jalebi.'),
            d(1, 'Undhiyu', 190, true, 'Winter vegetables slow-cooked with green masala.'),
            d(1, 'Sev Tameta Nu Shaak', 150, true, 'Tangy tomato curry topped with sev.'),
            d(2, 'Gujarati Thali', 250, true, 'Three sabzis, dal, kadhi, rice, rotis and a sweet.', { addons: ['Extra Roti', 'Extra Chaas'] }),
            d(2, 'Thepla & Chundo Combo', 120, true, 'Six methi theplas with sweet chundo and curd.'),
            d(3, 'Shrikhand', 80, true, 'Saffron-cardamom hung curd dessert.'),
            d(3, 'Masala Chaas', 35, true, 'Spiced buttermilk.', { addons: ['Extra Chaas'] }),
        ],
    },
    {
        ...r('Bapat Square Chowmein Corner', 'Pawan Chourasia', 'Bapat Square', '3, Bapat Square', 'Near Bapat Chauraha', '452005', 22.7014, 75.8648, ['Chinese', 'Street Food', 'Noodles'], false, '12:00', '23:00', 25, 4.0, 760, 'chinese'),
        addons: [['Extra Schezwan Sauce', 15], ['Egg Topping', 20]],
        dishes: [
            d(0, 'Crispy Chilli Baby Corn', 140, true, 'Fried baby corn in a chilli-soy glaze.'),
            d(0, 'Chicken Lollipop (4 pcs)', 190, false, 'Fried chicken lollipops with schezwan dip.'),
            d(1, 'Veg Chowmein', 100, true, 'Street-style noodles with crunchy vegetables.', { sizes: [['Half', 100], ['Full', 160]], addons: ['Extra Schezwan Sauce'] }),
            d(1, 'Egg Chowmein', 120, false, 'Wok noodles with scrambled egg.', { addons: ['Egg Topping'] }),
            d(2, 'Schezwan Fried Rice', 140, true, 'Spicy schezwan rice with spring onion.'),
            d(2, 'Chicken Manchurian Combo', 220, false, 'Chicken manchurian with fried rice.'),
            d(3, 'Honey Chilli Potato', 130, true, 'Crisp potato in honey chilli glaze.'),
            d(3, 'Lemon Iced Tea', 70, true, 'Chilled lemon iced tea.'),
        ],
    },
    {
        ...r('Juni Indore Bakery & Cakes', 'Farida Bohra', 'Juni Indore', '21, Juni Indore Road', 'Near Juni Indore Chowk', '452002', 22.7183, 75.8541, ['Bakery', 'Cakes', 'Pastries'], true, '09:00', '22:30', 30, 4.4, 1010, 'sweet', { offer: '10% OFF on cakes' }),
        addons: [['Message on Cake', 0], ['Extra Candles', 10]],
        dishes: [
            d(0, 'Veg Puff (2 pcs)', 50, true, 'Flaky puffs with spiced vegetable filling.'),
            d(0, 'Garlic Cheese Bun', 70, true, 'Soft bun with garlic butter and cheese.'),
            d(1, 'Chocolate Truffle Cake (500 g)', 520, true, 'Rich chocolate truffle cake.', { addons: ['Message on Cake', 'Extra Candles'] }),
            d(1, 'Black Forest Pastry', 90, true, 'Cherry and whipped cream pastry.'),
            d(2, 'Tea-Time Box (6 items)', 260, true, 'Cookies, a puff, a bun and a pastry for tea.'),
            d(2, 'Fruit Cake Slice Pack (4)', 160, true, 'Rum-free fruit and nut cake slices.'),
            d(3, 'Red Velvet Cupcake', 80, true, 'Cream-cheese frosted cupcake.'),
            d(3, 'Hot Chocolate', 110, true, 'Thick hot chocolate with marshmallows.'),
        ],
    },
    {
        ...r('Nipania Pasta Street', 'Aarav Joshi', 'Nipania', '52, Nipania Main Road', 'Near Nipania Square', '452010', 22.757, 75.9, ['Pasta', 'Italian', 'Continental'], false, '12:00', '23:30', 35, 4.2, 690, 'chinese', { offer: '20% OFF up to ₹100' }),
        addons: [['Extra Cheese', 40], ['Garlic Bread (2)', 50]],
        dishes: [
            d(0, 'Bruschetta (4 pcs)', 150, true, 'Toasted bread with tomato, basil and olive oil.'),
            d(0, 'Chicken Wings (6 pcs)', 230, false, 'BBQ wings with ranch dip.'),
            d(1, 'Penne Arrabbiata', 220, true, 'Penne in a spicy tomato sauce.', { addons: ['Extra Cheese', 'Garlic Bread (2)'] }),
            d(1, 'Creamy Chicken Alfredo', 290, false, 'Fettuccine in white sauce with grilled chicken.', { addons: ['Extra Cheese'] }),
            d(2, 'Baked Veg Lasagna', 280, true, 'Layers of pasta, vegetables and cheese.'),
            d(2, 'Pasta & Garlic Bread Combo', 300, true, 'Any veg pasta with garlic bread and a drink.'),
            d(3, 'Tiramisu Cup', 160, true, 'Coffee-soaked sponge with mascarpone.'),
            d(3, 'Iced Peach Tea', 110, true, 'Chilled peach tea.'),
        ],
    },
    {
        ...r('Regal Fresh Juice & Chaat Bar', 'Sunil Jaiswal', 'Regal Square', '4, Regal Square', 'Near Regal Square Chauraha', '452001', 22.7225, 75.8731, ['Juices', 'Beverages', 'Chaat'], true, '08:00', '23:00', 20, 4.1, 560, 'sweet'),
        addons: [['Extra Ice', 0], ['Add Honey', 10]],
        dishes: [
            d(0, 'Aloo Tikki Chaat', 70, true, 'Crisp tikki with chole, curd and chutneys.'),
            d(0, 'Papdi Chaat', 60, true, 'Papdi, potato, curd and tamarind chutney.'),
            d(1, 'Pav Bhaji', 120, true, 'Buttery bhaji with two toasted pavs.'),
            d(1, 'Veg Grilled Sandwich', 90, true, 'Masala sandwich grilled with cheese.'),
            d(2, 'Chaat Trio Platter', 160, true, 'Tikki, papdi and dahi puri together.'),
            d(2, 'Juice & Sandwich Combo', 150, true, 'A grilled sandwich and a fresh juice.'),
            d(3, 'Fresh Orange Juice', 80, true, 'Cold-pressed orange juice.', { addons: ['Extra Ice', 'Add Honey'] }),
            d(3, 'Watermelon Cooler', 70, true, 'Watermelon, mint and lime.', { addons: ['Extra Ice'] }),
        ],
    },
    {
        ...r('Sarwate Paratha Gali', 'Vikram Rathore', 'Sarwate', '14, Sarwate Bus Stand Road', 'Opposite Sarwate Bus Stand', '452001', 22.7175, 75.8697, ['Parathas', 'Breakfast', 'North Indian'], true, '07:00', '23:00', 25, 4.4, 1470, 'indian'),
        addons: [['Extra Butter', 20], ['Extra Curd', 20]],
        dishes: [
            d(0, 'Mix Veg Raita', 60, true, 'Chilled curd with cucumber and boondi.'),
            d(0, 'Paneer Pakora (6 pcs)', 120, true, 'Gram-flour paneer fritters with chutney.'),
            d(1, 'Aloo Paratha (2 pcs)', 100, true, 'Stuffed parathas with butter and curd.', { addons: ['Extra Butter', 'Extra Curd'] }),
            d(1, 'Paneer Paratha (2 pcs)', 130, true, 'Spiced paneer-stuffed parathas.', { addons: ['Extra Butter'] }),
            d(2, 'Paratha Thali', 180, true, 'Two parathas, sabzi, dal, curd and pickle.'),
            d(2, 'Chole Kulche Combo', 140, true, 'Two kulche with chole and onion salad.'),
            d(3, 'Sweet Lassi', 60, true, 'Thick sweet lassi with malai.'),
            d(3, 'Gulab Jamun (2 pcs)', 60, true, 'Warm jamuns in cardamom syrup.'),
        ],
    },
    {
        ...r('Scheme 78 Thai Wok', 'Mei Lin', 'Scheme No. 78', '36, Scheme 78, Vijay Nagar', 'Near Scheme 78 Square', '452010', 22.7502, 75.9052, ['Thai', 'Asian', 'Noodles'], false, '12:00', '23:00', 35, 4.3, 520, 'chinese', { offer: 'Free soup above ₹349' }),
        addons: [['Extra Peanuts', 15], ['Chilli Oil', 15]],
        dishes: [
            d(0, 'Veg Spring Rolls (4 pcs)', 150, true, 'Crispy rolls with sweet chilli sauce.'),
            d(0, 'Chicken Satay (4 skewers)', 230, false, 'Grilled chicken skewers with peanut sauce.', { addons: ['Extra Peanuts'] }),
            d(1, 'Thai Green Curry (veg)', 240, true, 'Coconut green curry with vegetables.'),
            d(1, 'Thai Red Curry (chicken)', 290, false, 'Red curry with chicken and basil.'),
            d(2, 'Pad Thai Noodles', 250, true, 'Rice noodles with tamarind, peanuts and tofu.', { addons: ['Extra Peanuts', 'Chilli Oil'] }),
            d(2, 'Thai Fried Rice Combo', 260, false, 'Basil chicken fried rice with a drink.'),
            d(3, 'Mango Sticky Rice', 170, true, 'Sweet sticky rice with mango and coconut cream.'),
            d(3, 'Thai Iced Tea', 120, true, 'Spiced orange tea with milk.'),
        ],
    },
    {
        ...r('Chhoti Gwaltoli Late Night Kitchen', 'Rahul Tiwari', 'Chhoti Gwaltoli', '6, Chhoti Gwaltoli', 'Near Chhoti Gwaltoli Chauraha', '452001', 22.7138, 75.8665, ['North Indian', 'Rolls', 'Snacks'], false, '19:00', '02:00', 30, 4.2, 840, 'snack', { acceptingOrders: false }),
        addons: [['Extra Cheese', 20], ['Extra Gravy', 40]],
        dishes: [
            d(0, 'Chilli Paneer Dry', 190, true, 'Crispy paneer with peppers in soy chilli glaze.'),
            d(0, 'Chicken Tikka (6 pcs)', 240, false, 'Tandoori chicken tikka.'),
            d(1, 'Paneer Butter Masala', 230, true, 'Paneer in a creamy tomato gravy.', { addons: ['Extra Gravy'] }),
            d(1, 'Chicken Curry', 260, false, 'Home-style chicken curry.', { addons: ['Extra Gravy'] }),
            d(2, 'Jeera Rice & Dal Combo', 150, true, 'Jeera rice with dal tadka.'),
            d(2, 'Egg Roll Combo', 170, false, 'Two egg rolls and a cold drink.'),
            d(3, 'Rabdi Kulhad', 90, true, 'Thick rabdi in a clay kulhad.'),
            d(3, 'Cold Coffee', 100, true, 'Chilled coffee with ice cream.'),
        ],
    },
];

const CATEGORIES = ['Starters & Snacks', 'Main Course', 'Rice, Breads & Combos', 'Desserts & Beverages'];
const CATEGORY_IMAGES = ['/food/chicken_65_crispy.png', '/food/paneer_tikka_masala.png', '/food/chicken_biryani_deluxe.png', '/food/masala_kulcha.png'];

// first keyword that matches a dish name wins; the rest rotate through GENERAL
const DISH_PIC = [
    [/biryani|rice|pulao|khichdi/i, 'chicken_biryani_deluxe.png'],
    [/fish|prawn|crab|seafood|koliwada/i, 'fish_curry_kerala.png'],
    [/paneer|tikka|masala|curry|dal|handi|makhani|sabzi|shaak|undhiyu/i, 'paneer_tikka_masala.png'],
    [/noodle|chowmein|manchurian|chilli|chilly|pad thai|wok/i, 'mushroom_manchurian.png'],
    [/fried rice/i, 'chicken_fried_rice.png'],
    [/65|wings|lollipop|kebab|popcorn|fingers|satay|nugget|fry|fries|pakora/i, 'chicken_65_crispy.png'],
    [/naan|roti|kulche|kulcha|paratha|bun|bread|puff|thepla/i, 'masala_kulcha.png'],
];
const GENERAL = ['chicken_biryani_sp_1.png', 'kamju_biryani_1.png', 'rambo_biryani_1.png', 'natu_kodi_biryani_1.png', 'wings_biryani_1.png', 'mutton_biryani_royal.png', 'prawns_biryani_spicy.png', 'chicken_snack_chilly_1.png', 'veg_biryani_aromatic.png'];

const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const phoneOf = (i) => `97700100${String(11 + i).padStart(2, '0')}`; // 9770010011 ... 9770010028
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const panOf = (i) => `${LETTERS[(i * 3) % 24]}${LETTERS[(i * 5 + 1) % 24]}${LETTERS[(i * 7 + 2) % 24]}PZ${String(4100 + i * 37).padStart(4, '0')}${LETTERS[(i * 11 + 3) % 24]}`;
const PERCENTS = [5, 8, 10, 12, 15, 18, 20];

const run = async () => {
    if (config.nodeEnv === 'production') throw new Error('seedMoreRestaurants is for development only and refuses to run in production');
    const remove = process.argv.includes('--remove');
    await connectMongo();
    const phones = MORE.map((_, i) => phoneOf(i));

    if (remove) {
        const rows = await FoodRestaurant.find({ ownerPhone: { $in: phones }, deletedAt: null }).select('_id').lean();
        const ids = rows.map((x) => x._id);
        const items = await FoodItem.deleteMany({ restaurantId: { $in: ids } });
        const addons = await FoodAddon.deleteMany({ restaurantId: { $in: ids } });
        await FoodRestaurantCommission.deleteMany({ restaurantId: { $in: ids } });
        const gone = await FoodRestaurant.deleteMany({ _id: { $in: ids } });
        console.log(`Removed ${gone.deletedCount} restaurant(s), ${items.deletedCount} dish(es), ${addons.deletedCount} add-on(s).`);
        return;
    }

    const zone = (await FoodZone.find({ isActive: true, $or: [{ name: /indore/i }, { zoneName: /indore/i }] }).lean())[0];
    if (!zone) throw new Error('There is no active "Indore" zone. Create it in Zone Setup first, then run this again.');
    const admin = await AdminAccount.findOne({ email: 'admin@superapp.dev' }).select('_id').lean();
    const passwordHash = await hashPassword(PORTAL_PASSWORD);

    const stored = new Map();
    const store = async (file, folder) => {
        const key = `${folder}:${file}`;
        if (!stored.has(key)) stored.set(key, (await fileStorage.put({ buffer: await fs.readFile(path.join(PHOTOS, file)), folder, visibility: 'public' })).url);
        return stored.get(key);
    };
    let spare = 0;
    const dishFile = (name) => DISH_PIC.find(([re]) => re.test(name))?.[1] || GENERAL[spare++ % GENERAL.length];

    // the four shared categories (the first seed made them; make them here if this runs on its own)
    const cats = [];
    for (const [i, name] of CATEGORIES.entries()) {
        let cat = await FoodCategory.findOne({ name, restaurantId: { $exists: false }, parentId: { $exists: false } });
        if (!cat) cat = await FoodCategory.create({ name, image: CATEGORY_IMAGES[i], foodTypeScope: 'Both', isActive: true, sortOrder: i + 1, approvalStatus: 'approved', isApproved: true, approvedAt: new Date() });
        cats.push(cat);
    }

    await FoodRestaurant.init();
    let added = 0; let skipped = 0; let dishes = 0; let addonsMade = 0; let outside = 0;
    for (const [i, x] of MORE.entries()) {
        const phone = phoneOf(i);
        if (await FoodRestaurant.exists({ ownerPhone: phone, deletedAt: null })) { skipped += 1; continue; }
        const inside = zoneContains(zone, x.lat, x.lng);
        if (!inside) { outside += 1; console.warn(`  ! ${x.restaurantName}: its position is outside the Indore zone, so it is saved without a zone (customers will not see it).`); }
        const [cover, ...gallery] = await Promise.all(COVERS[x.cover].map((f) => store(f, 'restaurant/photos')));
        const now = new Date();
        const full = `${x.addressLine1}, ${x.area}, Indore, Madhya Pradesh ${x.pincode}`;
        const rest = await FoodRestaurant.create({
            restaurantName: x.restaurantName, ownerName: x.ownerName, ownerEmail: `owner@${slug(x.restaurantName)}.seed.superapp.dev`,
            ownerPhone: phone, primaryContactNumber: phone, pureVegRestaurant: x.pureVeg,
            addressLine1: x.addressLine1, area: x.area, city: 'Indore', state: 'Madhya Pradesh', pincode: x.pincode, landmark: x.landmark,
            location: { type: 'Point', coordinates: [x.lng, x.lat], latitude: x.lat, longitude: x.lng, formattedAddress: full, addressLine1: x.addressLine1, area: x.area, city: 'Indore', state: 'Madhya Pradesh', pincode: x.pincode, landmark: x.landmark },
            ...(inside ? { zoneId: zone._id } : {}),
            cuisines: x.cuisines, openingTime: x.open, closingTime: x.close, openDays: ALL_DAYS,
            estimatedDeliveryTime: `${x.minutes}-${x.minutes + 10} mins`, estimatedDeliveryTimeMinutes: x.minutes,
            panNumber: panOf(i), nameOnPan: x.ownerName, gstRegistered: true, gstNumber: `23${panOf(i)}1Z5`, gstLegalName: x.restaurantName, gstAddress: `${x.addressLine1}, Indore`,
            fssaiNumber: `21523010000${String(111 + i).padStart(3, '0')}`, fssaiExpiry: new Date('2027-11-30'),
            accountNumber: `50${String(1000000000 + i * 7919).padStart(10, '0')}`, ifscCode: 'HDFC0001234', accountHolderName: x.ownerName, accountType: 'savings',
            profileImage: cover, coverImage: cover, galleryImages: gallery, menuImages: [cover],
            rating: x.rating, totalRatings: x.ratings, ...(x.offer ? { offer: x.offer } : {}),
            isAcceptingOrders: x.acceptingOrders !== false,
            status: 'approved', approvedAt: now, commissionPercent: 15, portalPassword: passwordHash, portalPasswordSetAt: now,
        });
        await FoodRestaurantCommission.create({ restaurantId: rest._id, defaultCommission: { type: 'percentage', value: 15 }, notes: 'Seeded', createdBy: admin?._id || null });

        const addonId = new Map();
        for (const [name, price] of x.addons) {
            const payload = { name, price, description: '', image: '' };
            const a = await FoodAddon.create({ restaurantId: rest._id, draft: payload, published: payload, approvalStatus: 'approved', approvedAt: now });
            addonId.set(name, a._id); addonsMade += 1;
        }
        for (const [n, dish] of x.dishes.entries()) {
            const pct = PERCENTS[(i * 3 + n) % PERCENTS.length];
            const k = 1 - pct / 100;
            const sizes = dish.sizes?.map(([name, base]) => ({ name, basePrice: base, price: Math.round(base * k) }));
            const base = sizes ? Math.min(...sizes.map((s) => s.basePrice)) : dish.price;
            const cat = cats[dish.cat];
            await FoodItem.create({
                restaurantId: rest._id, categoryId: cat._id, categoryName: cat.name, name: dish.name, description: dish.description,
                price: sizes ? Math.min(...sizes.map((s) => s.price)) : Math.round(base * k), basePrice: base, discountPercent: pct,
                foodType: dish.veg ? 'Veg' : 'Non-Veg', image: await store(dishFile(dish.name), 'menu/photos'),
                variantsEnabled: Boolean(sizes), variants: sizes || [],
                addonIds: (dish.addons || []).map((a) => addonId.get(a)).filter(Boolean),
                preparationTime: dish.cat === 3 ? '5-10 mins' : dish.cat === 0 ? '10-15 mins' : '20-25 mins',
                isRecommended: dish.cat === 2, minOrderQuantity: 1, maxOrderQuantity: 0,
                packagingCharge: { isEnabled: true, amount: dish.cat === 3 ? 5 : dish.cat === 2 ? 20 : 10, unitsPerCharge: 1 },
                approvalStatus: 'approved', approvedAt: now,
            });
            dishes += 1;
        }
        added += 1;
        console.log(`  + ${x.restaurantName} (${x.area})`);
    }
    console.log(`Restaurants: ${added} added, ${skipped} already there${outside ? `, ${outside} outside the zone` : ''}. Dishes: ${dishes}. Add-ons: ${addonsMade}.`);
    console.log(`Portal login for any of them: owner@<name>.seed.superapp.dev / ${PORTAL_PASSWORD}`);
};

run()
    .catch((err) => { console.error(err.message); process.exitCode = 1; })
    .finally(() => disconnectMongo());
