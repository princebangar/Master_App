/**
 * Seeds the Dailyneeds (grocery) home banners: collection showcase_items, section "banner", module "quick_commerce".
 * Quick Commerce has one store and no zones, so these are for every customer, and a banner opens an app screen, not a restaurant.
 *
 *   node scripts/seedGroceryBanners.js      (re-runnable: it replaces only its own banners)
 *
 * No price or discount is promised in the words, and nothing here ends by itself.
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { ShowcaseItem } from '../src/core/content/cms.models.js';
import { fileStorage } from '../src/core/files/storage.js';

const PHOTOS = 'uploads/public/qc/products/';
const W = 840;
const H = 436;

const CAMPAIGNS = [
    {
        photo: '377abb964eeeb0e01e45de8e9267fc65.webp', position: 'attention',
        badge: 'FRESH PICKS', title: 'Fresh from the market', label: 'Fruits and vegetables, delivered to your door.', ctaText: 'Shop now', link: 'app:grocery',
        textPosition: 'center-left', overlay: 'gradient', accentColor: '#15803D',
    },
    {
        photo: '0f85df9c166991a102360524f1689509.webp', position: 'attention',
        badge: 'SNACK TIME', title: 'Treats for every craving', label: 'Chocolates, biscuits and sweets in one place.', ctaText: 'Explore', link: 'app:grocery',
        textPosition: 'bottom-left', overlay: 'gradient', accentColor: '#E11D48',
    },
    {
        photo: '0ffbea4539a94741af494a8457b101ff.webp', position: 'attention',
        badge: 'HOME ESSENTIALS', title: 'Stock up the kitchen', label: 'Staples, dairy and drinks, all in one order.', ctaText: 'Shop now', link: 'app:grocery',
        textPosition: 'top-right', overlay: 'dark', accentColor: '#F59E0B',
    },
];

await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
try {
    const gone = await ShowcaseItem.deleteMany({ section: 'banner', module: 'quick_commerce', title: { $in: CAMPAIGNS.map((c) => c.title) } });
    console.log(`removed ${gone.deletedCount} earlier grocery banners`);
    let order = 1;
    for (const c of CAMPAIGNS) {
        const img = await sharp(PHOTOS + c.photo).resize(W, H, { fit: 'cover', position: sharp.strategy.attention }).webp({ quality: 80 }).toBuffer();
        const { url } = await fileStorage.put({ buffer: img, folder: 'showcase', visibility: 'public', allow: ['image/webp', 'image/png', 'image/jpeg'] });
        const made = await ShowcaseItem.create({
            section: 'banner', module: 'quick_commerce', isActive: true, order: order++, imageUrl: url,
            title: c.title, label: c.label, badge: c.badge, ctaText: c.ctaText, ctaLink: c.link,
            textPosition: c.textPosition, overlay: c.overlay, accentColor: c.accentColor, textColor: '#FFFFFF', showCountdown: false, zoneId: null,
        });
        console.log(`added ${made._id}  "${c.title}"`);
    }
} finally {
    await mongoose.disconnect();
}
