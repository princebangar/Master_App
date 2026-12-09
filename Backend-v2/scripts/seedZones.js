import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { FoodZone } from '../src/verticals/food/domains/admin/pricingConfig.models.js';

/**
 * Dev-only: seeds 10 city delivery zones so restaurants can be created and zone detection can be tried.
 *   npm run seed:zones
 * Safe to run again: each zone is matched by name and updated in place, so nothing is duplicated.
 * The shapes are rough, hand-sized outlines around each city centre (not survey boundaries): eight cities as an
 * irregular 8-point polygon, two as circles. None overlap.
 */
const CITIES = [
    { name: 'Indore', state: 'Madhya Pradesh', lat: 22.7196, lng: 75.8577, km: 14 },
    { name: 'Bhopal', state: 'Madhya Pradesh', lat: 23.2599, lng: 77.4126, km: 13 },
    { name: 'Mumbai', state: 'Maharashtra', lat: 19.076, lng: 72.8777, km: 16 },
    { name: 'Pune', state: 'Maharashtra', lat: 18.5204, lng: 73.8567, km: 14 },
    { name: 'Delhi', state: 'Delhi', lat: 28.6139, lng: 77.209, km: 18 },
    { name: 'Bengaluru', state: 'Karnataka', lat: 12.9716, lng: 77.5946, km: 15 },
    { name: 'Hyderabad', state: 'Telangana', lat: 17.385, lng: 78.4867, km: 15 },
    { name: 'Ahmedabad', state: 'Gujarat', lat: 23.0225, lng: 72.5714, km: 13 },
    // Circles
    { name: 'Jaipur', state: 'Rajasthan', lat: 26.9124, lng: 75.7873, circleKm: 12 },
    { name: 'Chennai', state: 'Tamil Nadu', lat: 13.0827, lng: 80.2707, circleKm: 12 },
];

// Radius factor per compass step: breaks the symmetry so the outline looks like a drawn area, and stays radial
// (every point is at its own angle) so the edges can never cross.
const FACTORS = [1, 0.85, 1.1, 0.9, 1, 0.8, 1.05, 0.9];
const round6 = (n) => Math.round(n * 1e6) / 1e6;

const polygonAround = ({ lat, lng, km }) => FACTORS.map((f, i) => {
    const angle = (i * 2 * Math.PI) / FACTORS.length;
    const r = km * f;
    return {
        latitude: round6(lat + (r * Math.sin(angle)) / 111),
        longitude: round6(lng + (r * Math.cos(angle)) / (111 * Math.cos((lat * Math.PI) / 180))),
    };
});

const toZone = (c) => {
    const base = { name: c.name, zoneName: c.name, country: 'India', serviceLocation: `${c.name}, ${c.state}`, unit: 'kilometer', isActive: true };
    if (c.circleKm) {
        return { ...base, boundary_mode: 'circle', circle_center: { lat: c.lat, lng: c.lng }, circle_radius_meters: c.circleKm * 1000, coordinates: [] };
    }
    return { ...base, boundary_mode: 'polygon', coordinates: polygonAround(c) };
};

const run = async () => {
    if (config.nodeEnv === 'production') {
        throw new Error('seed:zones is for development only and refuses to run in production');
    }
    await connectMongo();
    await FoodZone.init();
    let created = 0;
    for (const c of CITIES) {
        const res = await FoodZone.updateOne({ name: c.name }, { $set: toZone(c) }, { upsert: true });
        if (res.upsertedCount) created += 1;
    }
    console.log(`Zones ready: ${created} created, ${CITIES.length - created} updated (${CITIES.length} total).`);
};

run()
    .catch((err) => { console.error(err.message); process.exitCode = 1; })
    .finally(() => disconnectMongo());
