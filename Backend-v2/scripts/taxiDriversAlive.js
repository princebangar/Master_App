/**
 * Dev-only: makes the seeded Taxi drivers look like they are driving around, so the passenger app has cars to draw.
 *   node scripts/taxiDriversAlive.js            keep going until stopped (Ctrl+C)
 *   node scripts/taxiDriversAlive.js --once     one refresh, then exit
 * A real driver app sends its position every few seconds; the server ignores a driver whose last position is more than two
 * minutes old, so seeded drivers (last seen when they were seeded) never appear. This refreshes `lastLocationAt` and moves each
 * online, free taxi driver a few metres around where it started. It only touches online drivers that are not on a ride.
 */
import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { TaxiDriver } from '../src/verticals/taxi/domains/people/drivers/driver.model.js';

if (config.nodeEnv === 'production') { console.error('Dev only: refused in production.'); process.exit(1); }

const once = process.argv.includes('--once');
const EVERY_MS = 20_000;
const base = new Map();

await connectMongo();
const tick = async () => {
    const drivers = await TaxiDriver.find({ isOnline: true, isOnRide: { $ne: true }, approve: true, deletedAt: null, serviceCapabilities: 'taxi' }).select('_id location').lean();
    const t = Date.now() / 1000;
    for (const [i, d] of drivers.entries()) {
        const id = String(d._id);
        if (!base.has(id)) base.set(id, d.location?.coordinates);
        const c = base.get(id);
        if (!Array.isArray(c) || c.length < 2) continue;
        const wobble = 0.0008; // about 90 m
        const lng = c[0] + Math.sin(t / 40 + i) * wobble;
        const lat = c[1] + Math.cos(t / 50 + i * 2) * wobble;
        await TaxiDriver.updateOne({ _id: d._id }, { $set: { 'location.coordinates': [lng, lat], lastLocationAt: new Date() } });
    }
    console.log(`${new Date().toISOString()} refreshed ${drivers.length} driver(s)`);
};
await tick();
if (once) { await disconnectMongo(); process.exit(0); }
setInterval(() => tick().catch((e) => console.error(e.message)), EVERY_MS);
process.on('SIGINT', async () => { await disconnectMongo(); process.exit(0); });
