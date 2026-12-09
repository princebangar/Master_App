import fs from 'node:fs/promises';
import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { PlatformProfile } from '../src/core/settings/platformProfile.model.js';
import { fileStorage } from '../src/core/files/storage.js';

/**
 * Dev-only: stores three pictures and sets them as the partner app's login, verify and "Join as a partner" images
 * (the same fields as Master settings > Partner app).
 *   node scripts/seedPartnerAppImages.js <login.jpg> <verify.jpg> <welcome.jpg>
 */
const run = async () => {
    if (config.nodeEnv === 'production') throw new Error('This script is for development only and refuses to run in production');
    const [login, verify, welcome] = process.argv.slice(2);
    if (!login || !verify || !welcome) throw new Error('Usage: node scripts/seedPartnerAppImages.js <login> <verify> <welcome>');
    await connectMongo();
    const put = async (file) => (await fileStorage.put({ buffer: await fs.readFile(file), folder: 'platform/partner-app', visibility: 'public' })).url;
    const set = { 'partnerApp.loginImageUrl': await put(login), 'partnerApp.verifyImageUrl': await put(verify), 'partnerApp.welcomeImageUrl': await put(welcome) };
    await PlatformProfile.findOneAndUpdate({ _id: 'platform' }, { $set: set }, { upsert: true, setDefaultsOnInsert: true });
    console.log(set);
    await disconnectMongo();
};

run().catch((err) => { console.error(err.message); process.exit(1); });
