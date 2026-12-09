/**
 * Seeds the Food home banners (collection showcase_items, section "banner"): a few finished campaigns with their words, position, wash and
 * button, so the home strip looks right straight away and the admin has real examples to copy.
 *
 *   node scripts/seedHomeBanners.js           (re-runnable: it replaces its own banners and the old "TEST ..." ones, nothing else)
 *
 * Zone-wise: the restaurant campaigns are tied to the Indore zone (their restaurants are there), the two app campaigns are for every zone.
 * Copy makes no price or discount promise it cannot keep. The Biryani Fest carries an end date so the "ends in" chip shows; once it
 * has passed the banner stops appearing by itself: re-run the script (or edit its dates in the admin) to bring it back.
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { ShowcaseItem } from '../src/core/content/cms.models.js';
import { FoodZone } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { fileStorage } from '../src/core/files/storage.js';

const PHOTOS = 'uploads/public/menu/photos/';
const W = 840;
const H = 436; // the strip is about 1.9 : 1 (the app shows it at 52% of its width)

const CAMPAIGNS = [
    {
        key: 'biryani', photo: '4bae4d5239e09370aa3ead34d3719fbe.webp', focus: 'right', restaurant: 'Bengali Square Biryani Bazaar', zone: 'Indore',
        badge: 'BIRYANI FEST', title: 'Dum biryani, delivered hot', label: 'Layered slow, served fast from Bengali Square.', ctaText: 'Order now',
        textPosition: 'center-left', overlay: 'gradient', accentColor: '#E23744', showCountdown: true, endsInHours: 60,
    },
    {
        key: 'tandoor', photo: '247a11e987d99a0ba84b272f693a16fb.webp', focus: 'attention', restaurant: 'Khajrana Tandoori Nights', zone: 'Indore',
        badge: 'TANDOORI NIGHTS', title: 'Smoky kebabs, tonight', label: 'Fresh off the tandoor at Khajrana.', ctaText: 'Order now',
        textPosition: 'bottom-left', overlay: 'gradient', accentColor: '#FF6B00',
    },
    {
        key: 'late', photo: '8379732f336dd40c87f4d0de27aab79e.webp', focus: 'attention', restaurant: 'Chhoti Gwaltoli Late Night Kitchen', zone: 'Indore',
        badge: 'LATE NIGHT', title: 'Midnight cravings, sorted', label: 'Chhoti Gwaltoli Late Night Kitchen is open when you are.', ctaText: 'Order now',
        textPosition: 'top-left', overlay: 'dark', accentColor: '#7C4DFF',
    },
    {
        key: 'store99', photo: '2b7ef3e4eaabc2617be7c5225de9cc64.webp', focus: 'attention', link: 'app:store99',
        badge: '99 STORE', title: 'Great food at ₹99', label: 'Special-price dishes from restaurants near you.', ctaText: 'Explore',
        textPosition: 'center-left', overlay: 'gradient', accentColor: '#0E9F6E',
    },
    {
        key: 'refer', photo: '06301138fa7dc165d76e060a839c19a7.webp', focus: 'attention', link: 'app:refer',
        badge: 'REFER & EARN', title: 'Share the food love', label: 'Invite your friends with your own code.', ctaText: 'Invite now',
        textPosition: 'bottom-right', overlay: 'gradient', accentColor: '#F59E0B',
    },
];

await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
try {
    const zones = await FoodZone.find({ isActive: true }).select('name').lean();
    const zoneId = (name) => zones.find((z) => z.name === name)?._id || null;

    // start clean: this script's own banners, and the throwaway "TEST ..." ones from the first trial
    const mine = CAMPAIGNS.map((c) => c.title);
    const gone = await ShowcaseItem.deleteMany({ section: 'banner', $or: [{ title: { $in: mine } }, { title: /^TEST / }] });
    console.log(`removed ${gone.deletedCount} earlier banners`);

    let order = 1;
    for (const c of CAMPAIGNS) {
        const img = await sharp(PHOTOS + c.photo).resize(W, H, { fit: 'cover', position: c.focus === 'right' ? 'right' : sharp.strategy.attention }).webp({ quality: 80 }).toBuffer();
        const { url } = await fileStorage.put({ buffer: img, folder: 'showcase', visibility: 'public', allow: ['image/webp', 'image/png', 'image/jpeg'] });
        const row = {
            section: 'banner', module: 'food', isActive: true, order: order++, imageUrl: url,
            title: c.title, label: c.label, badge: c.badge, ctaText: c.ctaText, ctaLink: c.link || '',
            textPosition: c.textPosition, overlay: c.overlay, accentColor: c.accentColor, textColor: '#FFFFFF', showCountdown: !!c.showCountdown,
            zoneId: c.zone ? zoneId(c.zone) : null,
        };
        if (c.endsInHours) row.endDate = new Date(Date.now() + c.endsInHours * 3600e3);
        if (c.restaurant) {
            const r = await FoodRestaurant.findOne({ restaurantName: c.restaurant, status: 'approved' }).select('_id').lean();
            if (!r) { console.log(`skipped "${c.title}": restaurant "${c.restaurant}" not found`); continue; }
            row.linkedRestaurantIds = [r._id];
        }
        const made = await ShowcaseItem.create(row);
        console.log(`added ${made._id}  ${c.zone || 'all zones'}  "${c.title}"`);
    }
} finally {
    await mongoose.disconnect();
}
