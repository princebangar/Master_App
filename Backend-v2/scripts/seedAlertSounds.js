import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { PlatformProfile } from '../src/core/settings/platformProfile.model.js';
import { fileStorage } from '../src/core/files/storage.js';

/**
 * Dev-only: stores one ring and sets it as every alert sound (the same fields as Master settings > Partner app / Delivery app > Alert sounds):
 * the new-order ring of the restaurant / store app and the ride-request ring of the taxi driver app, and the delivery-request ring of the delivery app.
 *   node scripts/seedAlertSounds.js [ring.mp3]      (default: the taxi driver app's built-in ride-request-alert.mp3)
 */
const run = async () => {
    if (config.nodeEnv === 'production') throw new Error('This script is for development only and refuses to run in production');
    const here = path.dirname(fileURLToPath(import.meta.url));
    const file = process.argv[2] || path.resolve(here, '../../Frontend/src/modules/Taxi/assets/sounds/ride-request-alert.mp3');
    await connectMongo();
    const { url } = await fileStorage.put({ buffer: await fs.readFile(file), folder: 'platform/sounds', visibility: 'public', allow: ['audio/mpeg', 'audio/wav', 'audio/ogg'] });
    const set = { 'partnerApp.orderSoundUrl': url, 'partnerApp.rideSoundUrl': url, 'deliveryApp.requestSoundUrl': url };
    await PlatformProfile.findOneAndUpdate({ _id: 'platform' }, { $set: set }, { upsert: true, setDefaultsOnInsert: true });
    console.log(set);
    await disconnectMongo();
};

run().catch((err) => { console.error(err.message); process.exit(1); });
