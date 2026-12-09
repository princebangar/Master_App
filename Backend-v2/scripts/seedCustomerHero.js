import fs from 'node:fs/promises';
import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { PlatformProfile } from '../src/core/settings/platformProfile.model.js';
import { fileStorage } from '../src/core/files/storage.js';

/**
 * Dev-only: stores three pictures (in high definition) and sets them as the customer app's Food, Rides and Dailyneeds
 * home pictures (the same fields as Master settings > Customer app).
 *   node scripts/seedCustomerHero.js <food.jpg> <rides.jpg> <dailyneeds.jpg>
 */
const run = async () => {
    if (config.nodeEnv === 'production') throw new Error('This script is for development only and refuses to run in production');
    const [food, rides, daily] = process.argv.slice(2);
    if (!food || !rides || !daily) throw new Error('Usage: node scripts/seedCustomerHero.js <food> <rides> <dailyneeds>');
    await connectMongo();
    const put = async (file) => (await fileStorage.put({ buffer: await fs.readFile(file), folder: 'platform/customer-app', visibility: 'public', hd: true })).url;
    const set = { 'customerApp.foodHeroUrl': await put(food), 'customerApp.ridesHeroUrl': await put(rides), 'customerApp.dailyneedsHeroUrl': await put(daily) };
    await PlatformProfile.findOneAndUpdate({ _id: 'platform' }, { $set: set }, { upsert: true, setDefaultsOnInsert: true });
    console.log(set);
    await disconnectMongo();
};

run().catch((err) => { console.error(err.message); process.exit(1); });
