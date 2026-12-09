import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { AdminAccount } from '../src/core/identity/admin.model.js';
import { hashPassword } from '../src/core/identity/password.js';

/**
 * Dev-only: creates (or resets) one dummy platform super admin so the panel can be signed into.
 *   npm run seed:admin
 * Safe to run again: it updates the same account by email and resets its password and lock.
 */
export const DUMMY_ADMIN = {
    name: 'Dummy Admin',
    email: 'admin@superapp.dev',
    password: 'Admin@12345',
};

const run = async () => {
    if (config.nodeEnv === 'production') {
        throw new Error('seed:admin is for development only and refuses to run in production');
    }
    await connectMongo();
    await AdminAccount.init();
    const passwordHash = await hashPassword(DUMMY_ADMIN.password);
    await AdminAccount.updateOne(
        { email: DUMMY_ADMIN.email },
        {
            $set: {
                name: DUMMY_ADMIN.name,
                role: 'Superadmin',
                adminLevel: 'platform_superadmin',
                isActive: true,
                passwordHash,
                failedLogins: 0,
                lockedUntil: null,
                passwordChangedAt: new Date(),
            },
            $setOnInsert: { email: DUMMY_ADMIN.email },
        },
        { upsert: true },
    );
    console.log(`Admin ready: ${DUMMY_ADMIN.email} / ${DUMMY_ADMIN.password}`);
};

run()
    .catch((err) => { console.error(err.message); process.exitCode = 1; })
    .finally(() => disconnectMongo());
