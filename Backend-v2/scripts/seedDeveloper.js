import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { AdminAccount } from '../src/core/identity/admin.model.js';
import { hashPassword, passwordProblem } from '../src/core/identity/password.js';

/**
 * Creates a developer panel account, or gives an existing admin account developer access and the new password.
 *
 *   npm run seed:developer -- <email> <password>
 *
 * A new account is a sub-admin with no permissions: it opens the developer panel and nothing in the admin panel.
 * An existing account keeps its level and permissions. Runs against the database in .env.
 */
const run = async () => {
    const [rawEmail, password] = process.argv.slice(2);
    const email = String(rawEmail || '').trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(email) || !password) throw new Error('Usage: npm run seed:developer -- <email> <password>');
    const problem = passwordProblem(password);
    if (problem) throw new Error(problem);
    await connectMongo();
    await AdminAccount.init();
    const now = new Date();
    const r = await AdminAccount.updateOne(
        { email },
        {
            $set: { isDeveloper: true, isActive: true, passwordHash: await hashPassword(password), failedLogins: 0, lockedUntil: null, passwordChangedAt: now, sessionsValidFrom: now },
            $setOnInsert: { email, name: 'Developer', role: 'Developer', adminLevel: 'subadmin', permissions: [] },
        },
        { upsert: true },
    );
    console.log(`${email}: developer account ${r.upsertedCount ? 'created' : 'updated'}`);
};

run()
    .catch((err) => { console.error(err.message); process.exitCode = 1; })
    .finally(() => disconnectMongo());
