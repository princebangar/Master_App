/**
 * Dev-only: puts one real picture on each of the extra home-services categories (Carpentry ... Solar) and on the services inside it.
 *
 *   node scripts/seedCategoryImages.js <folder>
 *
 * The folder holds <key>.png|jpg|webp named by the keys below. A missing file is skipped, so it can be re-run. Pictures are cropped
 * square and stored as WebP. `app-fridge` is the one service-level key (Refrigerator Repair). Run scripts/seedServices.js first.
 */
import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { SVCategory, SVService } from '../src/verticals/serviceProvider/domains/catalog/catalog.models.js';
import { fileStorage } from '../src/core/files/storage.js';

// file key -> category name (its services share the picture)
const CATEGORY_KEYS = {
    carpentry: 'Carpentry',
    painting: 'Painting',
    'pest-control': 'Pest Control',
    'sofa-carpet': 'Sofa & Carpet Cleaning',
    'ro-purifier': 'RO & Water Purifier',
    'cctv-security': 'CCTV & Security',
    'ro-chimney': 'RO & Chimney Care',
    'geyser-heater': 'Geyser & Heater',
    'inverter-ups': 'Inverter & UPS',
    'tv-mounting': 'TV & Mounting',
    'furniture-assembly': 'Furniture Assembly',
    'glass-aluminum': 'Glass & Aluminum',
    waterproofing: 'Waterproofing',
    'mattress-cleaning': 'Mattress Cleaning',
    'car-wash': 'Car Wash at Home',
    'bike-service': 'Bike Service at Home',
    'packers-helpers': 'Packers & Helpers',
    'gardening-lawn': 'Gardening & Lawn',
    'laundry-ironing': 'Laundry & Ironing',
    'computer-wifi': 'Computer & Wi-Fi',
    'massage-spa': 'Massage & Spa',
    'pet-grooming': 'Pet Grooming',
    tailoring: 'Tailoring at Home',
    'solar-rainwater': 'Solar & Rainwater',
};
const SERVICE_KEYS = { 'app-fridge': 'Refrigerator Repair' };
const norm = (s) => String(s).trim().toLowerCase().replace(/\s+/g, ' ');

const dir = process.argv[2];
if (!dir) { console.error('Usage: node scripts/seedCategoryImages.js <folder>'); process.exit(1); }
const files = await fs.readdir(dir);
const store = async (file) => {
    const buffer = await sharp(path.join(dir, file)).rotate().resize(1000, 1000, { fit: 'cover', position: 'attention' }).webp({ quality: 82 }).toBuffer();
    return (await fileStorage.put({ buffer, folder: 'sv/services', visibility: 'public', allow: ['image/webp'] })).url;
};

await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
try {
    let done = 0;
    for (const [key, name] of Object.entries(CATEGORY_KEYS)) {
        const file = files.find((f) => path.parse(f).name === key);
        if (!file) { console.log(`skip   ${key} (no file)`); continue; }
        const cat = await SVCategory.findOne({ nameNormalized: norm(name), deletedAt: null });
        if (!cat) { console.log(`MISSING category "${name}"`); continue; }
        const url = await store(file);
        cat.image = url;
        await cat.save();
        const r = await SVService.updateMany({ categoryId: cat._id, deletedAt: null }, { $set: { image: url } });
        done += 1;
        console.log(`ok     ${key} -> ${name} (+${r.modifiedCount} services)  ${url}`);
    }
    for (const [key, name] of Object.entries(SERVICE_KEYS)) {
        const file = files.find((f) => path.parse(f).name === key);
        if (!file) { console.log(`skip   ${key} (no file)`); continue; }
        const svc = await SVService.findOne({ nameNormalized: norm(name), deletedAt: null });
        if (!svc) { console.log(`MISSING service "${name}"`); continue; }
        svc.image = await store(file);
        await svc.save();
        done += 1;
        console.log(`ok     ${key} -> ${name}  ${svc.image}`);
    }
    console.log(`done: ${done} pictures set`);
} finally {
    await mongoose.disconnect();
}
