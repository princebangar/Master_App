/**
 * Dev-only: puts pictures on the home-services catalogue (sv_services, and sv_categories from their first service).
 *
 *   node scripts/seedServiceImages.js <folder>
 *
 * The folder holds one picture per service, named by the keys below (ac-service.png, ac-gas.jpg ...; png/jpg/webp). A service whose file
 * is missing is skipped, so it can be run again as more pictures arrive. Each picture is cropped to a square (the app shows square tiles)
 * and stored as WebP. Run scripts/seedServices.js first.
 */
import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { SVCategory, SVService } from '../src/verticals/serviceProvider/domains/catalog/catalog.models.js';
import { fileStorage } from '../src/core/files/storage.js';

// file key -> service name (as seeded by seedServices.js)
const KEYS = {
    'ac-service': 'AC Service (Split)',
    'ac-gas': 'AC Gas Refill',
    'ac-install': 'AC Installation',
    'clean-home': 'Full Home Cleaning',
    'clean-kitchen': 'Kitchen Deep Cleaning',
    'clean-bath': 'Bathroom Cleaning',
    'plumb-tap': 'Tap / Mixer Repair',
    'plumb-drain': 'Drain Blockage Clearing',
    'plumb-tank': 'Water Tank Cleaning',
    'elec-fan': 'Fan Repair / Installation',
    'elec-switch': 'Switch & Socket Repair',
    'elec-wiring': 'Wiring Fault Check',
    'app-washer': 'Washing Machine Repair',
    'app-fridge': 'Refrigerator Repair',
    'app-micro': 'Microwave Repair',
    'salon-hair': 'Haircut (Men)',
    'salon-facial': 'Facial & Cleanup',
    'salon-mani': 'Manicure & Pedicure',
};
const norm = (s) => String(s).trim().toLowerCase().replace(/\s+/g, ' ');

const dir = process.argv[2];
if (!dir) { console.error('Usage: node scripts/seedServiceImages.js <folder>'); process.exit(1); }
const files = await fs.readdir(dir);

await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
try {
    let done = 0;
    for (const [key, name] of Object.entries(KEYS)) {
        const file = files.find((f) => path.parse(f).name === key);
        if (!file) { console.log(`skip   ${key} (no file)`); continue; }
        const svc = await SVService.findOne({ nameNormalized: norm(name), deletedAt: null });
        if (!svc) { console.log(`MISSING service "${name}" (run seedServices.js first)`); continue; }
        const buffer = await sharp(path.join(dir, file)).rotate().resize(1000, 1000, { fit: 'cover', position: 'attention' }).webp({ quality: 82 }).toBuffer();
        const { url } = await fileStorage.put({ buffer, folder: 'sv/services', visibility: 'public', allow: ['image/webp'] });
        svc.image = url;
        await svc.save();
        done += 1;
        console.log(`ok     ${key} -> ${name}  ${url}`);
    }
    // a category borrows the picture of its first service that has one
    for (const cat of await SVCategory.find({ deletedAt: null })) {
        const first = await SVService.findOne({ categoryId: cat._id, deletedAt: null, image: { $ne: '' } }).sort({ sortOrder: 1 }).lean();
        if (first && cat.image !== first.image) { cat.image = first.image; await cat.save(); console.log(`category ${cat.name} <- ${first.name}`); }
    }
    console.log(`done: ${done} service pictures set`);
} finally {
    await mongoose.disconnect();
}
