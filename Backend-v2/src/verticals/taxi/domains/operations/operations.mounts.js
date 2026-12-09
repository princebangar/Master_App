import { createDashboard } from './dashboard/dashboard.mounts.js';
import { createSafety } from './safety/safety.mounts.js';
import { createPromos } from './promos/promos.mounts.js';

/**
 * Taxi operations (Slice 5): dashboard + reports, safety + support + chat, promos + referrals + notifications. Built ONCE
 * (`createTaxiOperations`) next to the engine, realtime and money layers it reads. Each part returns `{ mounts(ctx), jobs, stop }`.
 */
export const createTaxiOperations = ({ engine, realtime, money } = {}) => {
    const dashboard = createDashboard({ engine, realtime, money });
    const safety = createSafety({ engine, realtime, money });
    const promos = createPromos({ engine, realtime, money });
    const parts = [dashboard, safety, promos];
    return {
        dashboard, safety, promos,
        jobs: parts.flatMap((p) => p.jobs || []),
        mounts: (ctx) => parts.flatMap((p) => p.mounts(ctx)),
        stop: () => parts.forEach((p) => p.stop?.()),
    };
};
