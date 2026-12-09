/**
 * Dev-only: plain ride-type names and a proper picture for each, so the passenger app shows a real vehicle image.
 *   node scripts/seedTaxiVehicleImages.js
 * Renames the seeded "Mini" to "Cab Economy" and "Sedan" to "Cab Premium" (what every ride-hailing app calls them), then
 * stores one illustration per ride type as WebP (transparent) and sets it as the vehicle type's image and map icon.
 * Safe to run again. An admin can replace any picture from the panel.
 */
import sharp from 'sharp';
import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { TaxiVehicle } from '../src/verticals/taxi/domains/catalog/models/vehicle.models.js';
import { fileStorage } from '../src/core/files/storage.js';
import { TAXI_VEHICLE_ART } from './data/taxiVehicleArt.js';

if (config.nodeEnv === 'production') { console.error('Dev only: refused in production.'); process.exit(1); }

const RENAME = { Mini: 'Cab Economy', Sedan: 'Cab Premium' };
const ART = { Bike: 'bike', Auto: 'auto', 'Cab Economy': 'hatch', 'Cab Premium': 'sedan' };

await connectMongo();
try {
    for (const [from, to] of Object.entries(RENAME)) {
        const r = await TaxiVehicle.updateMany({ name: from, transport_type: 'taxi' }, { $set: { name: to } });
        if (r.modifiedCount) console.log(`renamed ${from} -> ${to} (${r.modifiedCount})`);
    }
    for (const [name, key] of Object.entries(ART)) {
        const rows = await TaxiVehicle.find({ name, transport_type: 'taxi' }).select('_id').lean();
        if (!rows.length) continue;
        const png = await sharp(Buffer.from(TAXI_VEHICLE_ART[key])).png().toBuffer();
        const { url } = await fileStorage.put({ buffer: png, folder: 'taxi/vehicles', visibility: 'public', hd: true });
        await TaxiVehicle.updateMany({ _id: { $in: rows.map((r) => r._id) } }, { $set: { image: url, map_icon: url } });
        console.log(`${name}: image set on ${rows.length}`);
    }
} finally {
    await disconnectMongo();
}
