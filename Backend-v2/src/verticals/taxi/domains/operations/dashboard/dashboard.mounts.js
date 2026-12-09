import { createDashboardService } from './dashboard.service.js';
import { createDashboardRouter } from './dashboard.routes.js';
import { createReports } from './reports.service.js';
import { createReportsRouter } from './reports.routes.js';

/**
 * Taxi dashboard and reports (Slice 5A): `/admin/dashboard/*` and `/admin/reports/*`. Reads the ride, driver, passenger and finance
 * data; owns no money and no model. See dashboard.service.js for what every number means and reports.service.js for the reports.
 *
 *   createDashboard({ engine, realtime, money, now?, reportCap? }) -> { mounts({ auth, limiters }), jobs, stop, service, reports }
 *
 * `/v1/taxi/admin/dashboard/admin-earnings` belongs to the finance slice and is mounted ahead of this router (more specific path).
 */
export const createDashboard = ({ money, now = Date.now, reportCap } = {}) => {
    const service = createDashboardService({ money, now });
    const reports = createReports({ now, ...(reportCap ? { cap: reportCap } : {}) });
    return {
        service, reports, jobs: [], stop: () => {},
        mounts: ({ auth }) => [
            { path: '/v1/taxi/admin/dashboard', handlers: [createDashboardRouter({ auth, service, now })] },
            { path: '/v1/taxi/admin/reports', handlers: [createReportsRouter({ auth, reports })] },
        ],
    };
};
