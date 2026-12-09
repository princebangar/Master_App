import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { PlatformProfile } from '../src/core/settings/platformProfile.model.js';

/**
 * Dev-only: sets the partner app's accent and header colours (Master settings > Partner app).
 *   node scripts/seedPartnerAppColors.js [primary] [headerFrom] [headerTo]
 * Defaults to a light warm orange.
 */
const run = async () => {
    if (config.nodeEnv === 'production') throw new Error('This script is for development only and refuses to run in production');
    const [primary = '#FF8A3D', from = '#FFA35E', to = '#FF8A3D'] = process.argv.slice(2);
    const hex = /^#[0-9a-fA-F]{6}$/;
    if (![primary, from, to].every((c) => hex.test(c))) throw new Error('Colours must be #RRGGBB');
    await connectMongo();
    const set = { 'partnerApp.primaryColor': primary, 'partnerApp.headerColorFrom': from, 'partnerApp.headerColorTo': to };
    await PlatformProfile.findOneAndUpdate({ _id: 'platform' }, { $set: set }, { upsert: true, setDefaultsOnInsert: true });
    console.log(set);
    await disconnectMongo();
};

run().catch((err) => { console.error(err.message); process.exit(1); });
