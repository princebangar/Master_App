/**
 * Seeds the Rides tab banners (collection showcase_items, section "banner", module "taxi"): four finished banners, each opening one of the
 * Rides tab's services, so the strip under the four service tiles slides straight away and the admin has real examples to copy.
 *
 *   node scripts/seedRidesBanners.js        (re-runnable: it replaces its own banners, nothing else)
 *
 * The pictures are drawn by scripts/seedData/rides-banners/make.py (no words on them: the app lays the words over the picture, so the
 * admin can change them). Outstation and Rental are not built yet, so no banner promises them; the Outstation one says it is coming.
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import sharp from 'sharp';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ShowcaseItem } from '../src/core/content/cms.models.js';
import { fileStorage } from '../src/core/files/storage.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'seedData', 'rides-banners');

const BANNERS = [
    { file: 'ride.png', title: 'Ride smart, travel more', label: 'City rides to long trips.', ctaText: 'Book a ride', link: 'app:rides', accent: '#14213D' },
    { file: 'bike.png', title: 'Bike taxi in minutes', label: 'Quick and affordable.', ctaText: 'Book now', link: 'app:bike', accent: '#E8590C' },
    { file: 'parcel.png', title: 'Send a parcel', label: 'Delivered across the city.', ctaText: 'Send now', link: 'app:parcel', accent: '#1D4ED8' },
    { file: 'outstation.png', title: 'Outstation trips', label: 'Coming soon.', ctaText: 'Know more', link: 'app:outstation', accent: '#168C5A' },
];

await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
try {
    const gone = await ShowcaseItem.deleteMany({ section: 'banner', module: 'taxi', title: { $in: BANNERS.map((b) => b.title) } });
    console.log(`removed ${gone.deletedCount} earlier Rides banners`);
    let order = 1;
    for (const b of BANNERS) {
        const buffer = await sharp(path.join(DIR, b.file)).webp({ quality: 82 }).toBuffer();
        const { url } = await fileStorage.put({ buffer, folder: 'showcase', visibility: 'public', allow: ['image/webp', 'image/png', 'image/jpeg'] });
        const made = await ShowcaseItem.create({
            section: 'banner', module: 'taxi', isActive: true, order: order++, imageUrl: url,
            title: b.title, label: b.label, badge: '', ctaText: b.ctaText, ctaLink: b.link,
            textPosition: 'center-left', overlay: 'none', accentColor: b.accent, textColor: '#14213D', showCountdown: false, zoneId: null,
        });
        console.log(`added ${made._id}  "${b.title}"  opens ${b.link}`);
    }
} finally {
    await mongoose.disconnect();
}
