// Dev only: the real API on a throwaway in-memory MongoDB replica set (never the shared Atlas DB), with admin + taxi seed data.
//   node scripts/devInMemory.mjs   starts on PORT (default 5055; 5000 may be your own backend), fixed OTP 1234 (6-digit flows get 123456),
//                                  mock payment gateway, no auth throttles. Everything is lost when the process stops.
// Phones reach it with: adb reverse tcp:5000 tcp:5055 (the local test builds use localhost:5000).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    instanceOpts: [{ launchTimeout: 90_000 }],
});
const uri = replSet.getUri();
fs.writeFileSync(path.join(root, '.devmem-uri'), uri);

Object.assign(process.env, {
    NODE_ENV: 'development', MONGODB_URI: uri, MONGODB_DB_NAME: 'devmem', REDIS_ENABLED: 'false', OTP_FIXED_CODE: '1234',
    MOCK_PAYMENT_GATEWAY: process.env.DEV_REAL_RAZORPAY ? 'false' : 'true', DISABLE_AUTH_LIMITS: 'true', RATE_LIMIT_ENABLED: 'false',
    MONGODB_CONNECT_TIMEOUT_MS: '60000', MONGODB_SERVER_SELECTION_TIMEOUT_MS: '60000',
});
process.env.PORT ||= '5055';
process.on('uncaughtException', (e) => console.error('[devInMemory] uncaught', e?.message));
process.on('SIGINT', async () => { await replSet.stop(); process.exit(0); });

// The server first; the seeds run as separate processes once it is up (seeding before the server was up kept timing out).
await import('../apps/api/server.js');
const seed = (script) => new Promise((resolve) => spawn(process.execPath, [script], { cwd: root, env: process.env, stdio: 'inherit' }).on('exit', resolve));
setTimeout(async () => {
    for (const s of ['scripts/seedAdmin.js', 'scripts/seedTaxi.js', 'scripts/seedTaxiRentalOutstation.js', 'scripts/seedTaxiVehicleImages.js', 'scripts/seedAlertSounds.js']) {
        for (let i = 0; i < 3 && (await seed(s)) !== 0; i += 1);
    }
    console.log('[devInMemory] seeded: admin + taxi + ride-type pictures + alert rings');
}, 8000);
