import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { AdminAccount } from '../src/core/identity/admin.model.js';

/**
 * Marks an existing admin account as the platform's developer (the only one who sees Master > Feature flags), or takes it away.
 * There is no API for this on purpose: only someone with server access can run it.
 *
 *   npm run admin:developer -- devadmin@gmail.com          give
 *   npm run admin:developer -- devadmin@gmail.com --off    take away
 *
 * Changes only `isDeveloper`; the password, level and sessions are left as they are. Runs against the database in .env.
 */
const run = async () => {
    const args = process.argv.slice(2);
    const email = String(args.find((a) => !a.startsWith('--')) || '').trim().toLowerCase();
    const on = !args.includes('--off');
    if (!email) throw new Error('Usage: node scripts/setDeveloperAdmin.js <admin email> [--off]');
    await connectMongo();
    const r = await AdminAccount.updateOne({ email }, { $set: { isDeveloper: on } });
    if (!r.matchedCount) throw new Error(`No admin account with email ${email}`);
    console.log(`${email}: isDeveloper = ${on}`);
};

run()
    .catch((err) => { console.error(err.message); process.exitCode = 1; })
    .finally(() => disconnectMongo());
