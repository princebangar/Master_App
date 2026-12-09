/**
 * Dev-only: a full grocery catalogue for the demo QC seller, so the customer app has something to browse.
 *   node scripts/seedQcGrocery.js [sellerPhone=6666666666]           add (run seedQcSeller.js first if the seller does not exist)
 *   node scripts/seedQcGrocery.js [sellerPhone] --remove              remove exactly what this script made
 * Safe to run again: a product that already exists (same store + name) is left alone. Pictures are generated tiles, stored as WebP.
 * Stock is tracked on every product, so the stock screens and "only N left" states have real values; a few are out of stock / low.
 */
import sharp from 'sharp';
import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { QCSeller } from '../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { QCCategory } from '../src/verticals/quickCommerce/domains/menu/category.model.js';
import { QCItem } from '../src/verticals/quickCommerce/domains/menu/food.model.js';
import { fileStorage } from '../src/core/files/storage.js';

if (config.nodeEnv === 'production') { console.error('Dev only: refused in production.'); process.exit(1); }
const phone = String(process.argv.slice(2).find((a) => /^\d{10}$/.test(a)) || '6666666666');
const remove = process.argv.includes('--remove');
const TAG = 'seedQcGrocery';

// [category, tile colour, [name, brand, unit, mrp, price, veg?]...]
const CATALOGUE = [
    ['Fruits & Vegetables', '#2e9e5b', [
        ['Onion', 'Fresh', '1 kg', 45, 38], ['Potato', 'Fresh', '1 kg', 40, 32], ['Tomato', 'Fresh', '500 g', 35, 28], ['Green Chilli', 'Fresh', '100 g', 20, 15],
        ['Coriander Leaves', 'Fresh', '100 g', 15, 12], ['Banana (Robusta)', 'Fresh', '6 pcs', 50, 42], ['Apple (Shimla)', 'Fresh', '4 pcs', 160, 139], ['Lemon', 'Fresh', '4 pcs', 25, 20],
        ['Cauliflower', 'Fresh', '1 pc', 40, 32], ['Spinach (Palak)', 'Fresh', '250 g', 25, 20],
    ]],
    ['Dairy, Bread & Eggs', '#3b82c4', [
        ['Amul Taaza Milk', 'Amul', '500 ml', 29, 28], ['Amul Gold Milk', 'Amul', '1 L', 68, 66], ['Amul Butter', 'Amul', '100 g', 58, 56], ['Mother Dairy Curd', 'Mother Dairy', '400 g', 40, 38],
        ['Paneer', 'Amul', '200 g', 95, 88], ['Brown Bread', 'Harvest Gold', '400 g', 50, 45], ['White Sandwich Bread', 'Britannia', '400 g', 45, 40], ['Farm Eggs', 'Fresh', '6 pcs', 60, 54],
        ['Cheese Slices', 'Amul', '10 slices', 140, 128], ['Lassi Sweet', 'Amul', '200 ml', 25, 25],
    ]],
    ['Atta, Rice & Dal', '#c28a2c', [
        ['Aashirvaad Atta', 'Aashirvaad', '5 kg', 290, 262], ['Basmati Rice', 'India Gate', '1 kg', 160, 142], ['Sona Masoori Rice', 'Fortune', '5 kg', 380, 340], ['Toor Dal', 'Tata Sampann', '1 kg', 190, 172],
        ['Moong Dal', 'Tata Sampann', '500 g', 95, 86], ['Chana Dal', 'Tata Sampann', '500 g', 80, 72], ['Besan', 'Tata Sampann', '500 g', 70, 62], ['Poha', 'Tata Sampann', '500 g', 55, 48],
    ]],
    ['Oil, Ghee & Masala', '#d9661f', [
        ['Fortune Sunflower Oil', 'Fortune', '1 L', 165, 148], ['Saffola Gold Oil', 'Saffola', '1 L', 215, 196], ['Amul Ghee', 'Amul', '500 ml', 330, 310], ['Tata Salt', 'Tata', '1 kg', 28, 26],
        ['Turmeric Powder', 'Everest', '100 g', 38, 34], ['Red Chilli Powder', 'Everest', '100 g', 55, 49], ['Garam Masala', 'Everest', '50 g', 62, 56], ['Jeera (Cumin)', 'Catch', '100 g', 70, 62],
        ['Sugar', 'Madhur', '1 kg', 54, 48],
    ]],
    ['Snacks & Biscuits', '#e0a800', [
        ['Lays Classic Salted', 'Lays', '52 g', 20, 20], ['Kurkure Masala Munch', 'Kurkure', '90 g', 20, 20], ['Parle-G', 'Parle', '250 g', 25, 24], ['Good Day Cashew', 'Britannia', '200 g', 40, 36],
        ['Oreo', 'Cadbury', '120 g', 40, 38], ['Bhujia Sev', 'Haldiram', '200 g', 55, 50], ['Maggi Noodles', 'Nestle', '4 pack', 56, 52], ['Salted Peanuts', 'Haldiram', '200 g', 60, 54],
    ]],
    ['Beverages', '#8e44ad', [
        ['Coca-Cola', 'Coca-Cola', '750 ml', 40, 38], ['Pepsi', 'Pepsi', '750 ml', 40, 38], ['Frooti Mango', 'Parle Agro', '600 ml', 40, 38], ['Real Orange Juice', 'Real', '1 L', 125, 112],
        ['Tata Tea Gold', 'Tata', '250 g', 150, 136], ['Nescafe Classic', 'Nescafe', '50 g', 190, 172], ['Bisleri Water', 'Bisleri', '1 L', 20, 20], ['Red Bull', 'Red Bull', '250 ml', 125, 125],
    ]],
    ['Personal Care', '#d6457a', [
        ['Dove Soap', 'Dove', '3 x 100 g', 165, 148], ['Colgate Toothpaste', 'Colgate', '200 g', 120, 108], ['Clinic Plus Shampoo', 'Clinic Plus', '340 ml', 215, 192], ['Dettol Handwash', 'Dettol', '200 ml', 99, 89],
        ['Nivea Body Lotion', 'Nivea', '200 ml', 260, 232], ['Gillette Razor', 'Gillette', '1 pc', 60, 55], ['Whisper Pads', 'Whisper', '15 pads', 130, 118],
    ]],
    ['Cleaning & Household', '#16a085', [
        ['Surf Excel Detergent', 'Surf Excel', '1 kg', 135, 122], ['Vim Dishwash Gel', 'Vim', '500 ml', 105, 94], ['Harpic Toilet Cleaner', 'Harpic', '500 ml', 105, 96], ['Lizol Floor Cleaner', 'Lizol', '975 ml', 220, 198],
        ['Good Knight Refill', 'Good Knight', '45 ml', 82, 76], ['Garbage Bags', 'Ezee', '30 bags', 99, 85], ['Scotch-Brite Scrub', 'Scotch-Brite', '3 pcs', 60, 54],
    ]],
    ['Baby & Pet Care', '#5dade2', [
        ['Pampers Diapers M', 'Pampers', '20 pcs', 399, 359], ['Cerelac Wheat Apple', 'Nestle', '300 g', 255, 238], ['Johnson Baby Powder', 'Johnson', '200 g', 180, 164], ['Pedigree Chicken & Veg', 'Pedigree', '1.2 kg', 380, 345],
    ]],
    ['Sweets & Chocolates', '#a0522d', [
        ['Dairy Milk', 'Cadbury', '50 g', 50, 50], ['KitKat', 'Nestle', '4 fingers', 30, 30], ['Ferrero Rocher', 'Ferrero', '3 pcs', 90, 84], ['Soan Papdi', 'Haldiram', '250 g', 120, 108],
        ['Gulab Jamun Tin', 'Haldiram', '1 kg', 250, 225],
    ]],
];

/** A flat product tile: coloured card with the brand and product name, stored as WebP like every other upload. */
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const wrap = (name, max = 14) => { const out = []; let cur = ''; for (const w of name.split(' ')) { if ((cur + ' ' + w).trim().length > max && cur) { out.push(cur); cur = w; } else cur = (cur + ' ' + w).trim(); } if (cur) out.push(cur); return out.slice(0, 3); };
async function tile(name, brand, unit, colour) {
    const lines = wrap(name);
    const text = lines.map((l, i) => `<text x="300" y="${300 + (i - (lines.length - 1) / 2) * 56}" font-size="46" font-weight="700" text-anchor="middle" fill="#1f2937" font-family="Arial, Helvetica, sans-serif">${esc(l)}</text>`).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1200" viewBox="0 0 600 600"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${colour}" stop-opacity="0.28"/><stop offset="1" stop-color="${colour}" stop-opacity="0.08"/></linearGradient></defs>
<rect width="600" height="600" fill="#ffffff"/><rect width="600" height="600" fill="url(#g)"/><circle cx="300" cy="300" r="210" fill="#ffffff" fill-opacity="0.85"/><circle cx="300" cy="300" r="210" fill="none" stroke="${colour}" stroke-width="6"/>
<text x="300" y="150" font-size="30" font-weight="700" text-anchor="middle" fill="${colour}" font-family="Arial, Helvetica, sans-serif" letter-spacing="2">${esc(brand.toUpperCase())}</text>${text}
<text x="300" y="470" font-size="32" text-anchor="middle" fill="#4b5563" font-family="Arial, Helvetica, sans-serif">${esc(unit)}</text></svg>`;
    const png = await sharp(Buffer.from(svg)).png().toBuffer();
    return (await fileStorage.put({ buffer: png, folder: 'qc/products', visibility: 'public', hd: true })).url;
}

await connectMongo();
try {
    const store = await QCSeller.findOne({ ownerPhoneLast10: phone, deletedAt: null }).select('_id restaurantName').lean();
    if (!store) { console.error(`No QC seller on ${phone}. Run: node scripts/seedQcSeller.js ${phone}`); process.exitCode = 1; }
    else if (remove) {
        const a = await QCItem.deleteMany({ restaurantId: store._id, sku: new RegExp(`^${TAG}-`) });
        const b = await QCCategory.deleteMany({ restaurantId: { $exists: false }, type: TAG });
        console.log(`Removed ${a.deletedCount} products and ${b.deletedCount} categories.`);
    } else {
        let cats = 0, items = 0, skipped = 0, sort = 0;
        for (const [catName, colour, products] of CATALOGUE) {
            let cat = await QCCategory.findOne({ name: catName, type: TAG });
            if (!cat) { cat = await QCCategory.create({ name: catName, type: TAG, image: await tile(catName, 'Category', '', colour), foodTypeScope: 'Both', sortOrder: sort, approvalStatus: 'approved', isApproved: true, isActive: true }); cats += 1; }
            sort += 1;
            let n = 0;
            for (const [name, brand, unit, mrp, price] of products) {
                n += 1;
                if (await QCItem.exists({ restaurantId: store._id, name })) { skipped += 1; continue; }
                // A spread of stock states: most plenty, a few low, one out per category group.
                const stock = n % 9 === 0 ? 0 : n % 5 === 0 ? 3 : 20 + ((n * 7) % 60);
                await QCItem.create({
                    restaurantId: store._id, categoryId: cat._id, categoryName: catName, name, brand, unitLabel: unit,
                    description: `${brand} ${name}, ${unit}.`, price, basePrice: mrp, discountPercent: mrp > price ? Math.round((1 - price / mrp) * 100) : 0,
                    image: await tile(name, brand, unit, colour), foodType: 'Veg', isActive: true, isAvailable: stock > 0, approvalStatus: 'approved', approvedAt: new Date(),
                    isRecommended: n % 4 === 0, stockQty: stock, lowStockThreshold: 5, sku: `${TAG}-${String(items + skipped + 1).padStart(3, '0')}`, maxOrderQuantity: 10,
                });
                items += 1;
            }
        }
        console.log(`Store "${store.restaurantName}": added ${cats} categories and ${items} products (${skipped} already existed).`);
    }
} finally {
    await disconnectMongo();
}
