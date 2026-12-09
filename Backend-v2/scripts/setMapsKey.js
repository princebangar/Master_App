/**
 * Dev helper: set (or clear) the Google Maps key of the delivery app in Master settings, same as the admin panel field.
 *   node scripts/setMapsKey.js AIza...        set it
 *   node scripts/setMapsKey.js --clear        remove it (the app falls back to the free OpenStreetMap map)
 */
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { PlatformProfile } from '../src/core/settings/platformProfile.model.js';

const arg = String(process.argv[2] || '').trim();
const clear = arg === '--clear';
if (!clear && !/^[A-Za-z0-9_-]{20,80}$/.test(arg)) { console.error('Give the key (letters, digits, - and _), or --clear.'); process.exit(1); }

await connectMongo();
try {
    await PlatformProfile.updateOne({ _id: 'platform' }, { $set: { 'deliveryApp.mapsApiKey': clear ? '' : arg } }, { upsert: true });
    const d = await PlatformProfile.findById('platform').select('deliveryApp.mapsApiKey').lean();
    const v = d?.deliveryApp?.mapsApiKey || '';
    console.log(v ? `Maps key saved (${v.slice(0, 6)}…${v.slice(-4)}).` : 'Maps key cleared.');
} finally {
    await disconnectMongo();
}
