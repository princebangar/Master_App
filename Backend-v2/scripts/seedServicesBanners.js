/**
 * Dev-only: seeds or links the Services tab banners (collection showcase_items, section "banner", module "services")
 * to matching services so tapping any banner on Home opens that service's details/booking screen.
 *
 *   node scripts/seedServicesBanners.js [folder]
 */
import 'dotenv/config';
import path from 'node:path';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { ShowcaseItem } from '../src/core/content/cms.models.js';
import { SVService } from '../src/verticals/serviceProvider/domains/catalog/catalog.models.js';
import { fileStorage } from '../src/core/files/storage.js';

const W = 840;
const H = 436;
const CAMPAIGNS = [
    { file: 'ac-install.png', targetService: 'AC Service (Split)', badge: 'HOME SERVICES', title: 'Experts at your door', label: 'Trained professionals for every job at home.', ctaText: 'Book AC service', textPosition: 'center-left', overlay: 'gradient', accentColor: '#7C3AED' },
    { file: 'clean-kitchen.png', targetService: 'Kitchen Deep Cleaning', badge: 'CLEANING', title: 'A sparkling clean home', label: 'Kitchen, bathroom and full home cleaning.', ctaText: 'Book now', textPosition: 'bottom-left', overlay: 'gradient', accentColor: '#0EA5E9' },
    { file: 'plumb-tap.png', targetService: 'Tap / Mixer Repair', badge: 'REPAIRS', title: 'Fixed in no time', label: 'Plumbing and electrical repairs, done right.', ctaText: 'Explore', textPosition: 'top-left', overlay: 'dark', accentColor: '#F59E0B' },
    { file: 'ac-gas.png', targetService: 'AC Gas Refill', badge: 'AC CARE', title: 'Keep your cool', label: 'AC service, gas refill and installation.', ctaText: 'Book AC refill', textPosition: 'center-left', overlay: 'gradient', accentColor: '#16A34A' },
];

const dir = process.argv[2] || '';
const norm = (s) => String(s).trim().toLowerCase().replace(/\s+/g, ' ');

await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
try {
    let order = 1;
    for (const c of CAMPAIGNS) {
        const svc = await SVService.findOne({ nameNormalized: norm(c.targetService), deletedAt: null }).lean();
        const linkProps = svc ? { serviceId: svc._id, ctaLink: `/services/${svc._id}` } : { ctaLink: 'app:services' };
        if (dir) {
            await ShowcaseItem.deleteMany({ section: 'banner', module: 'services', title: c.title });
            const img = await sharp(path.join(dir, c.file)).resize(W * 2, H * 2, { fit: 'cover', position: sharp.strategy.attention }).webp({ quality: 82 }).toBuffer();
            const { url } = await fileStorage.put({ buffer: img, folder: 'showcase', visibility: 'public', allow: ['image/webp', 'image/png', 'image/jpeg'] });
            const made = await ShowcaseItem.create({
                section: 'banner', module: 'services', isActive: true, order: order++, imageUrl: url,
                title: c.title, label: c.label, badge: c.badge, ctaText: c.ctaText,
                textPosition: c.textPosition, overlay: c.overlay, accentColor: c.accentColor, textColor: '#FFFFFF', showCountdown: false, zoneId: null,
                ...linkProps,
            });
            console.log(`added ${made._id}  "${c.title}" -> ${c.targetService} (${linkProps.ctaLink})`);
        } else {
            const res = await ShowcaseItem.updateMany(
                { section: 'banner', module: 'services', title: c.title },
                { $set: { ...linkProps, ctaText: c.ctaText, order: order++ } },
            );
            console.log(`linked "${c.title}" (${res.modifiedCount} updated) -> ${linkProps.ctaLink}`);
        }
    }
} finally {
    await mongoose.disconnect();
}
