import fs from 'node:fs/promises';
import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { PlatformProfile } from '../src/core/settings/platformProfile.model.js';
import { fileStorage } from '../src/core/files/storage.js';

/**
 * Dev-only: sets the customer app's log in / sign up look (the same fields as Master settings > Customer app > Log in and sign up screens)
 * and, when the admin has not written them yet, short Terms and Privacy pages so the checkbox links open something.
 *   node scripts/seedCustomerAuth.js <login.jpg> [signup.jpg] [verify.jpg] [#primary] [#buttonFrom] [#buttonTo]
 */
const run = async () => {
    if (config.nodeEnv === 'production') throw new Error('This script is for development only and refuses to run in production');
    const [login, signup, verify, primary = '#E53935', from = '#F05545', to = '#C62828'] = process.argv.slice(2);
    if (!login) throw new Error('Usage: node scripts/seedCustomerAuth.js <login> [signup] [verify] [primary] [buttonFrom] [buttonTo]');
    await connectMongo();
    const put = async (file) => (await fileStorage.put({ buffer: await fs.readFile(file), folder: 'platform/customer-app', visibility: 'public', hd: true })).url;
    const set = { 'customerApp.loginImageUrl': await put(login), 'customerApp.authPrimaryColor': primary, 'customerApp.authButtonFrom': from, 'customerApp.authButtonTo': to };
    if (signup && !signup.startsWith('#')) set['customerApp.signupImageUrl'] = await put(signup);
    if (verify && !verify.startsWith('#')) set['customerApp.verifyImageUrl'] = await put(verify);
    const cur = (await PlatformProfile.findById('platform').select('legal.terms legal.privacy').lean())?.legal || {};
    if (!String(cur.terms || '').replace(/<[^>]*>/g, '').trim()) set['legal.terms'] = '<h3>Terms &amp; Conditions</h3><p>By using this app you agree to order only for lawful use, to give correct delivery details, and to pay for what you order.</p><p>Prices, offers and delivery times are shown at the time of ordering and may change. Orders can be cancelled before the restaurant or store accepts them.</p><p>We may suspend an account that is used to abuse offers or harass delivery partners.</p>';
    if (!String(cur.privacy || '').replace(/<[^>]*>/g, '').trim()) set['legal.privacy'] = '<h3>Privacy Policy</h3><p>We collect your name, phone number and delivery addresses to take and deliver your orders. Your location is used only to show nearby restaurants and to route your delivery.</p><p>We do not sell your personal data. You can ask us to delete your account and data at any time.</p>';
    await PlatformProfile.findOneAndUpdate({ _id: 'platform' }, { $set: set }, { upsert: true, setDefaultsOnInsert: true });
    console.log(Object.keys(set));
    await disconnectMongo();
};

run().catch((err) => { console.error(err.message); process.exit(1); });
