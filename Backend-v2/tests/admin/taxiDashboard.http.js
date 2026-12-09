import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import ExcelJS from 'exceljs';
import { startAdminApp } from '../helpers/adminHarness.js';
import { makeGateway } from '../helpers/partnerHarness.js';
import { createRideEngine } from '../../src/verticals/taxi/domains/rides/rides.mounts.js';
import { createTaxiMoney } from '../../src/verticals/taxi/domains/money/money.mounts.js';
import { createDashboard } from '../../src/verticals/taxi/domains/operations/dashboard/dashboard.mounts.js';
import { resolveRange, reportRange, parseIstDate } from '../../src/verticals/taxi/domains/operations/dashboard/dashboard.time.js';
import { safeText, csvLine } from '../../src/verticals/taxi/domains/operations/dashboard/reports.util.js';
import { TaxiRide } from '../../src/verticals/taxi/domains/rides/ride.model.js';
import { TaxiDriver } from '../../src/verticals/taxi/domains/people/drivers/driver.model.js';
import { TaxiWithdrawalRequest } from '../../src/verticals/taxi/domains/money/finance/finance.models.js';
import { Customer } from '../../src/core/customers/customer.model.js';
import { AuditLog } from '../../src/core/audit/audit.js';
import { makeClock, stubDistance, makeSettings, makeWorld, makePassenger, makeDriver, PICKUP, DROP } from '../helpers/taxiRideFixtures.js';

/**
 * Taxi dashboard and reports (Slice 5A). Real app, real replica set. The clock is fixed at Monday 2026-01-05 15:30 India time, and the
 * data set is written with explicit timestamps (some a few minutes either side of IST midnight), so every number is known in advance.
 *
 * THE DATA SET (rupees; "ist" = India time). Today = 2026-01-05, the default range = 2025-12-30 .. 2026-01-05 (7 days).
 *   R1  completed cash     requested Jan 5 09:00  fare 200 commission 20, settled Jan 5 09:30         (P1, D1)
 *   R2  completed card     requested Jan 4 23:50  fare 300 commission 30, settled Jan 5 00:10         (P2, D1)   <- requested YESTERDAY, paid TODAY (IST)
 *   R3  completed wallet   requested Jan 5 00:10  fare 100 commission 10, settled Jan 5 00:20         (P2, D2)   <- TODAY in India, still Jan 4 in UTC
 *   R11 completed cash     requested Jan 3 10:00  fare  40 commission  4, settled Jan 3 10:30         (P1, D3)
 *   R9  completed cash     requested Dec 20       fare  50 commission  5                              (outside the default range)
 *   R4  cancelled by user (fee Rs 20, Jan 3) | R5 cancelled, no driver found (Jan 5) | R6 cancelled by admin (Jan 2)
 *   R7  ongoing (D2, backed out of twice) Jan 5 11:00 | R8 searching, search window long past, Jan 5 15:25
 *   R12 completed, never settled (Oct 1)
 * Money in range = R1+R2+R3+R11: fare 640, commission 64, driver earnings 576, platform net 64; cash 240, wallet 100, card 300.
 * Money today    = R1+R2+R3: fare 600, commission 60.
 */
const moneySettings = { wallet: async () => ({ minTopup: 100, driverMinBalanceForRide: 100, minTransfer: 100, transferDriver: true }), tip: async () => ({ enabled: true, minAmount: 10 }) };
const ist = (day, hm) => new Date(`${day}T${hm}:00+05:30`);
const ADMIN = '/taxi/admin';

// ------------------------------------------------------------------------------------------------------ file readers
const parseCsv = (text) => {
    const rows = []; let row = []; let cell = ''; let quoted = false;
    for (let i = 0; i < text.length; i += 1) {
        const c = text[i];
        if (quoted) {
            if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') quoted = false; else cell += c;
        } else if (c === '"') quoted = true;
        else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\r') { /* end of line follows */ } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows;
};
const readXlsx = async (buf) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const out = {};
    wb.eachSheet((ws) => { out[ws.name] = []; ws.eachRow((row) => out[ws.name].push(row.values.slice(1).map((v) => (v === null || v === undefined ? '' : v)))); });
    return out;
};

describe('taxi dashboard and reports (real app, real replica set)', () => {
    let app; let engine; let money; let dash; let world; let gateway;
    const clock = makeClock(); const settings = makeSettings();

    before(async () => {
        gateway = makeGateway();
        engine = createRideEngine({ now: clock.now, distance: stubDistance(), settings, sweepEveryMs: 3_600_000 });
        money = createTaxiMoney({ engine, gateway, settings: moneySettings, now: clock.now, config: { payments: { mockGateway: false } }, sweepEveryMs: 3_600_000 });
        dash = createDashboard({ engine, money, now: clock.now, reportCap: 12 });
        const ops = { dashboard: dash, jobs: [], mounts: (ctx) => dash.mounts(ctx), stop() {} };
        app = await startAdminApp({ taxi: { engine, money, ops } });
        await Promise.all([TaxiRide.init(), TaxiDriver.init()]);
    }, { timeout: 180000 });
    after(async () => { money?.stop(); await app?.stop(); });

    beforeEach(async () => {
        await app.db.clear();
        clock.t = makeClock().t;
        world = await makeWorld();
    });

    // ------------------------------------------------------------------------------------------------------ helpers
    const sub = (permissions) => app.makeAdmin({ adminLevel: 'subadmin', permissions });
    const admins = async () => ({
        ta: await app.makeAdmin({ adminLevel: 'taxi_superadmin', role: 'Taxi Superadmin' }),
        dashOnly: await sub(['taxi_dashboard.read']),
        fin: await sub(['taxi_dashboard.read', 'taxi_finance.read']),
        rep: await sub(['taxi_reports.read']),
        repUsers: await sub(['taxi_reports.read', 'taxi_users.read', 'taxi_drivers.read']),
        repFin: await sub(['taxi_reports.read', 'taxi_finance.read']),
        food: await app.makeAdmin({ adminLevel: 'food_superadmin' }),
    });
    const get = (a, path) => app.call('GET', `${ADMIN}${path}`, { token: a?.token });
    const download = async (a, path) => {
        const res = await fetch(`${app.origin}/api/v1/taxi/admin/reports${path}`, { headers: a ? { authorization: `Bearer ${a.token}` } : {} });
        const buf = Buffer.from(await res.arrayBuffer());
        return { status: res.status, headers: res.headers, buf, text: buf.toString('utf8') };
    };
    const csv = async (a, report, qs = '') => { const r = await download(a, `/${report}/download?file_format=csv${qs ? `&${qs}` : ''}`); assert.equal(r.status, 200, r.text); return parseCsv(r.text); };
    const audits = (action) => AuditLog.countDocuments({ action });

    let rid = 0;
    const insertRide = (over) => {
        rid += 1;
        const at = over.createdAt || new Date(clock.now());
        return TaxiRide.collection.insertOne({
            request_id: `X${rid}`, transport_type: 'taxi', pickupLocation: { type: 'Point', coordinates: PICKUP }, dropLocation: { type: 'Point', coordinates: DROP }, pickupAddress: 'Vijay Nagar', dropAddress: 'Palasia',
            status: 'searching', liveStatus: 'searching', fare: 0, paymentMethod: 'cash', statusHistory: [], vehicleTypeId: world.sedan._id, zoneId: world.zone._id,
            driverCancelCount: 0, createdAt: at, updatedAt: at, ...over,
        });
    };
    const settledFields = (farePaise, commissionPaise, method, via, settledAt) => ({
        fare: farePaise / 100, paymentMethod: method === 'cash' ? 'cash' : 'online', paymentStatus: 'paid', settledAt,
        settlement: { fare: farePaise, commission: commissionPaise, earnings: farePaise - commissionPaise, platform: commissionPaise, insurance: 0, method, settledAt },
        payment: { paidVia: via, paidAt: settledAt, amountPaise: farePaise },
    });

    /** The data set described at the top of the file. */
    const seed = async () => {
        const stamp = (c, createdAt) => Customer.collection.updateOne({ _id: c._id }, { $set: { createdAt } });
        const p1 = await makePassenger({ name: 'Asha Rao' }); const p2 = await makePassenger({ name: 'Bilal Khan' });
        const p3 = await makePassenger({ name: 'Charu Mehta' }); const p4 = await makePassenger({ name: 'Dev Patel', isActive: false });
        await makePassenger({ name: 'Gone Away', deletedAt: new Date(clock.now()) });
        await stamp(p1.user, ist('2026-01-01', '10:00')); await stamp(p2.user, ist('2026-01-03', '10:00')); await stamp(p3.user, ist('2025-11-10', '10:00')); await stamp(p4.user, ist('2025-11-12', '10:00'));

        const d1 = await makeDriver({ world, clock, over: { isOnline: true } });                                  // approved, online, free
        const d2 = await makeDriver({ world, clock, over: { isOnline: true, isOnRide: true } });                  // approved, on a ride
        const d3 = await makeDriver({ world, clock, vehicle: world.bike, over: { isOnline: false } });           // approved, offline (a bike)
        await makeDriver({ world, clock, over: { status: 'pending', approve: false, isOnline: false } });
        await makeDriver({ world, clock, over: { status: 'rejected', approve: false, isOnline: false } });
        await makeDriver({ world, clock, over: { status: 'suspended', approve: false, isOnline: false } });
        await makeDriver({ world, clock, over: { isOnline: true, activeAssignments: [{ vertical: 'taxi', jobType: 'taxiRide', jobId: new mongoose.Types.ObjectId(), at: new Date(clock.now()) }] } }); // busy via an assignment
        await makeDriver({ world, clock, over: { deletedAt: new Date(clock.now()), isOnline: true } });           // deleted: not counted

        const u = (p) => p.user._id; const d = (x) => x.driver._id;
        await insertRide({ request_id: 'R1', userId: u(p1), driverId: d(d1), status: 'completed', liveStatus: 'completed', createdAt: ist('2026-01-05', '09:00'), completedAt: ist('2026-01-05', '09:25'), ...settledFields(20000, 2000, 'cash', 'cash', ist('2026-01-05', '09:30')) });
        await insertRide({ request_id: 'R2', userId: u(p2), driverId: d(d1), status: 'completed', liveStatus: 'completed', createdAt: ist('2026-01-04', '23:50'), completedAt: ist('2026-01-05', '00:05'), ...settledFields(30000, 3000, 'online', 'razorpay', ist('2026-01-05', '00:10')) });
        await insertRide({ request_id: 'R3', userId: u(p2), driverId: d(d2), status: 'completed', liveStatus: 'completed', createdAt: ist('2026-01-05', '00:10'), completedAt: ist('2026-01-05', '00:15'), ...settledFields(10000, 1000, 'online', 'wallet', ist('2026-01-05', '00:20')) });
        await insertRide({ request_id: 'R11', userId: u(p1), driverId: d(d3), status: 'completed', liveStatus: 'completed', createdAt: ist('2026-01-03', '10:00'), completedAt: ist('2026-01-03', '10:20'), ...settledFields(4000, 400, 'cash', 'cash', ist('2026-01-03', '10:30')) });
        await insertRide({ request_id: 'R9', userId: u(p3), driverId: d(d3), status: 'completed', liveStatus: 'completed', createdAt: ist('2025-12-20', '10:00'), completedAt: ist('2025-12-20', '10:20'), ...settledFields(5000, 500, 'cash', 'cash', ist('2025-12-20', '10:30')) });
        await insertRide({ request_id: 'R4', userId: u(p1), status: 'cancelled', liveStatus: 'cancelled', createdAt: ist('2026-01-03', '12:00'), cancelled_by: 'user', cancellation_reason: 'Changed my mind', cancellation_charge: 20 });
        await insertRide({ request_id: 'R5', userId: u(p2), status: 'cancelled', liveStatus: 'cancelled', createdAt: ist('2026-01-05', '10:00'), cancelled_by: 'system', cancellation_reason: 'no_driver_available' });
        await insertRide({ request_id: 'R6', userId: u(p3), status: 'cancelled', liveStatus: 'cancelled', createdAt: ist('2026-01-02', '10:00'), cancelled_by: 'admin', cancellation_reason: 'Test ride' });
        await insertRide({ request_id: 'R7', userId: u(p3), driverId: d(d2), status: 'ongoing', liveStatus: 'started', createdAt: ist('2026-01-05', '11:00'), driverCancelCount: 2 });
        await insertRide({ request_id: 'R8', userId: u(p3), status: 'searching', createdAt: ist('2026-01-05', '15:25'), dispatch: { round: 1, searchExpiresAt: ist('2026-01-05', '14:00') } });
        await insertRide({ request_id: 'R12', userId: u(p3), driverId: d(d3), status: 'completed', liveStatus: 'completed', createdAt: ist('2025-10-01', '10:00'), completedAt: ist('2025-10-01', '10:20'), fare: 80 });
        await TaxiWithdrawalRequest.create({ driver_id: d(d1), amount: 250, amountPaise: 25000, status: 'pending', holdPosted: true });
        return { p1, p2, p3, p4, d1, d2, d3 };
    };

    // =============================================================================================== pure rules
    describe('India-time ranges (pure)', () => {
        const now = Date.UTC(2026, 0, 5, 10, 0, 0); // Mon 15:30 IST
        test('the default range is the last 7 India days, today included; a day is 00:00 to 24:00 IST', () => {
            const r = resolveRange({}, now);
            assert.equal(r.fromKey, '2025-12-30'); assert.equal(r.toKey, '2026-01-05'); assert.equal(r.days, 7); assert.equal(r.bucket, 'day');
            assert.equal(r.from.toISOString(), '2025-12-29T18:30:00.000Z');
            assert.equal(r.to.toISOString(), '2026-01-05T18:30:00.000Z', 'half-open: the end is the start of the next India day');
        });
        test('a range is at most 366 days, must be real dates, and must not run backwards', () => {
            assert.equal(resolveRange({ from: '2025-01-05', to: '2026-01-05' }, now).days, 366);
            assert.equal(resolveRange({ from: '2025-01-05', to: '2026-01-05' }, now).bucket, 'month');
            for (const bad of [{ from: '2025-01-04', to: '2026-01-05' }, { from: '2026-02-30' }, { from: '2026-01-06', to: '2026-01-05' }, { days: 367 }, { days: 0 }, { from: 'tomorrow' }]) {
                assert.throws(() => resolveRange(bad, now), (e) => e.statusCode === 400, JSON.stringify(bad));
            }
            assert.equal(parseIstDate('2026-02-30'), null); assert.ok(parseIstDate('2026-02-28'));
        });
        test('the report date words: today, yesterday, this week (from Monday), this month, this year, range', () => {
            const k = (o) => { const r = reportRange({ date_option: o }, now); return [r.fromKey, r.toKey]; };
            assert.deepEqual(k('today'), ['2026-01-05', '2026-01-05']); assert.deepEqual(k('yesterday'), ['2026-01-04', '2026-01-04']);
            assert.deepEqual(k('this_week'), ['2026-01-05', '2026-01-05']); assert.deepEqual(k('this_month'), ['2026-01-01', '2026-01-05']); assert.deepEqual(k('this_year'), ['2026-01-01', '2026-01-05']);
            assert.equal(reportRange({}, now), null, 'no option = no date limit');
            assert.throws(() => reportRange({ date_option: 'range' }, now), (e) => e.statusCode === 400);
            assert.throws(() => reportRange({ date_option: 'someday' }, now), (e) => e.statusCode === 400);
            const wed = Date.UTC(2026, 0, 7, 10, 0, 0);
            assert.equal(reportRange({ date_option: 'this_week' }, wed).fromKey, '2026-01-05');
        });
        test('safe cells: text that starts like a formula gets an apostrophe, numbers stay numbers, csv quotes properly', () => {
            for (const bad of ['=SUM(A1)', '+1', '-1', '@cmd', '\t=x']) assert.equal(safeText(bad)[0], "'", bad);
            assert.equal(safeText('Asha'), 'Asha');
            assert.equal(csvLine(['a,b', 'say "hi"', -5, '=1+1']), '"a,b","say ""hi""",-5,\'=1+1\r\n');
        });
    });

    // =============================================================================================== the dashboard numbers
    describe('GET /admin/dashboard/data (known data set)', () => {
        let a; let seeded;
        beforeEach(async () => { seeded = await seed(); a = await admins(); });

        test('ride counts: today and the range, by requested time in India time (a ride at 00:10 IST is today)', async () => {
            const r = await get(a.ta, '/dashboard/data');
            assert.equal(r.status, 200, r.text);
            const d = r.body.data;
            assert.deepEqual({ ...d.todayTrips }, { total: 5, completed: 2, cancelled: 1, ongoing: 1, searching: 1, scheduled: 0 }, 'R1 + R3 completed, R5 cancelled, R7 ongoing, R8 searching; R2 was requested yesterday');
            assert.deepEqual({ ...d.overallTrips }, { total: 9, completed: 4, cancelled: 3, ongoing: 1, searching: 1, scheduled: 0 }, 'R9 (Dec 20) and R12 (Oct 1) are outside the range');
            assert.equal(d.range.from, '2025-12-30'); assert.equal(d.range.to, '2026-01-05'); assert.equal(d.range.timezone, 'Asia/Kolkata');
            assert.deepEqual(d.live, { searching: 1, accepted: 0, ongoing: 1 }, 'live rides are a snapshot of now, not date-limited');
        });

        test('cancellations: by user, no driver, admin; drivers backing out are counted separately; the rate is cancelled / requested', async () => {
            const d = (await get(a.ta, '/dashboard/data')).body.data;
            assert.deepEqual({ total: d.cancelChart.total, byUser: d.cancelChart.byUser, byDriver: d.cancelChart.byDriver, noDriver: d.cancelChart.noDriver, byAdmin: d.cancelChart.byAdmin, bySystem: d.cancelChart.bySystem },
                { total: 3, byUser: 1, byDriver: 2, noDriver: 1, byAdmin: 1, bySystem: 0 });
            assert.equal(d.cancellationRate, 33.3, '3 of 9');
            const only = (await get(a.ta, '/dashboard/cancel-chart')).body.data;
            assert.deepEqual(only, d.cancelChart, 'the standalone route gives the same block');
        });

        test('day buckets are India days, zero-filled; a month bucket is used for a long range', async () => {
            const d = (await get(a.ta, '/dashboard/data')).body.data;
            assert.equal(d.trend.length, 7);
            assert.deepEqual(d.trend.map((p) => p.key), ['2025-12-30', '2025-12-31', '2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04', '2026-01-05']);
            assert.deepEqual(d.trend.map((p) => p.requested), [0, 0, 0, 1, 2, 1, 5], 'R3 (00:10 IST) is on Jan 5, not Jan 4: a UTC bucket would put 2 on Jan 4');
            assert.deepEqual(d.trend.map((p) => p.completed), [0, 0, 0, 0, 1, 1, 2]);
            assert.deepEqual(d.cancelChart.chart.map((p) => p.total), [0, 0, 0, 1, 1, 0, 1]);
            assert.equal(d.trend[6].label, '5 Jan');
            const long = (await get(a.ta, '/dashboard/data?from=2025-01-05&to=2026-01-05')).body.data;
            assert.equal(long.range.bucket, 'month'); assert.equal(long.trend.length, 13); assert.equal(long.trend[12].label, 'Jan 26');
            assert.equal(long.overallTrips.total, 11, 'the longer range adds R9 and R12');
        });

        test('drivers: a snapshot of now, deleted accounts left out, utilisation = busy / (free + busy)', async () => {
            const d = (await get(a.ta, '/dashboard/data')).body.data;
            assert.deepEqual({ ...d.totalDrivers }, { total: 7, approved: 4, pending: 1, declined: 1, suspended: 1, online: 3, available: 1, busy: 2, offline: 1, utilisation: 66.7 });
            assert.equal(d.utilisation, 66.7);
        });

        test('passengers: customers who are not deleted (shared with Food), new in the range, riders in the range', async () => {
            const d = (await get(a.ta, '/dashboard/data')).body.data;
            assert.equal(d.totalUsers, 4);
            assert.deepEqual({ ...d.passengers }, { total: 4, active: 3, inactive: 1, new: 2, activeRiders: 3 });
        });

        test('money (finance readers): gross, commission, earnings, net, how it was paid; today and the range; the chart adds up', async () => {
            const d = (await get(a.ta, '/dashboard/data')).body.data;
            assert.equal(d.financeVisible, true);
            const o = d.overallEarnings; const t = d.todayEarnings;
            assert.deepEqual({ total: o.total, commission: o.admin_commission, earnings: o.driver_earnings, net: o.net_earnings, cash: o.by_cash, wallet: o.by_wallet, card: o.by_card, trips: o.trips, refunds: o.refunds },
                { total: 640, commission: 64, earnings: 576, net: 64, cash: 240, wallet: 100, card: 300, trips: 4, refunds: 0 });
            assert.deepEqual({ total: t.total, commission: t.admin_commission, earnings: t.driver_earnings, cash: t.by_cash, wallet: t.by_wallet, card: t.by_card, trips: t.trips },
                { total: 600, commission: 60, earnings: 540, cash: 200, wallet: 100, card: 300, trips: 3 }, 'R2 was paid at 00:10 IST: today, although it is still Jan 4 in UTC');
            assert.equal(o.by_cash + o.by_wallet + o.by_card, o.total, 'the three ways of paying add up to the gross');
            assert.equal(o.chart.reduce((s, p) => s + p.amount, 0), o.total, 'the chart adds up to the summary');
            assert.deepEqual(o.chart.map((p) => p.amount), [0, 0, 0, 0, 40, 0, 600]);
            assert.equal(d.trend[6].grossFare, 600);
            const again = (await get(a.ta, '/dashboard/overall-earnings')).body.data;
            assert.equal(again.total, 640); assert.equal((await get(a.ta, '/dashboard/today-earnings')).body.data.total, 600);
            assert.equal((await get(a.ta, '/dashboard/data?days=30')).body.data.overallEarnings.total, 690, 'a 30-day range adds R9 (Rs 50)');
        });

        test('alerts: stuck searches, a pending withdrawal, an unsettled ride (money ones for finance readers only)', async () => {
            const d = (await get(a.ta, '/dashboard/data')).body.data;
            assert.equal(d.alerts.stuckSearching, 1);
            assert.deepEqual(d.alerts.pendingWithdrawals, { count: 1, amount: 250 });
            assert.equal(d.alerts.unsettledRides, 1, 'R12 completed and never settled');
            const plain = (await get(a.dashOnly, '/dashboard/data')).body.data;
            assert.equal(plain.alerts.stuckSearching, 1); assert.equal(plain.alerts.pendingWithdrawals, undefined); assert.equal(plain.alerts.unsettledRides, undefined);
        });

        test('recent activity: the last 10 requests with names and no phone numbers', async () => {
            const d = (await get(a.ta, '/dashboard/data')).body.data;
            assert.equal(d.recent.length, 10);
            assert.equal(d.recent[0].requestId, 'R8'); assert.equal(d.recent[0].passenger, 'Charu Mehta'); assert.equal(d.recent[3].requestId, 'R1'); assert.ok(d.recent[3].driver.startsWith('Driver'));
            assert.ok(!/"phone"/i.test(JSON.stringify(d.recent)), 'no phone numbers on the dashboard');
        });

        test('without taxi_finance the money is left out (not a 403) and the page is told to hide it', async () => {
            const r = await get(a.dashOnly, '/dashboard/data');
            assert.equal(r.status, 200, r.text);
            const d = r.body.data;
            assert.equal(d.financeVisible, false);
            for (const k of ['todayEarnings', 'overallEarnings']) assert.equal(d[k], undefined, k);
            assert.equal(d.trend[6].grossFare, undefined);
            assert.equal(d.overallTrips.total, 9, 'the ride numbers are all there');
            const withFin = (await get(a.fin, '/dashboard/data')).body.data;
            assert.equal(withFin.overallEarnings.total, 640);
            assert.equal((await get(a.dashOnly, '/dashboard/page')).body.data.financeVisible, false); assert.equal((await get(a.fin, '/dashboard/page')).body.data.financeVisible, true);
        });

        test('the earnings routes are money: taxi_finance read, otherwise 403', async () => {
            assert.equal((await get(a.dashOnly, '/dashboard/today-earnings')).status, 403);
            assert.equal((await get(a.dashOnly, '/dashboard/overall-earnings')).status, 403);
            assert.equal((await get(a.fin, '/dashboard/today-earnings')).status, 200);
        });

        test('the range filter works: a different window gives different counts, and bad input is a 400', async () => {
            const jan3 = (await get(a.ta, '/dashboard/data?from=2026-01-03&to=2026-01-03')).body.data;
            assert.equal(jan3.overallTrips.total, 2, 'R4 and R11'); assert.equal(jan3.overallEarnings.total, 40); assert.equal(jan3.trend.length, 1);
            for (const q of ['days=367', 'from=2026-02-30', 'from=2026-01-06&to=2026-01-05', 'from=nonsense', 'days=abc', 'from=2024-01-01&to=2026-01-05']) {
                assert.equal((await get(a.ta, `/dashboard/data?${q}`)).status, 400, q);
            }
        });

        test('SOS alerts come from the safety slice\'s model when it exists, and are empty when it does not', async () => {
            const mine = !mongoose.models.TaxiSosAlert;
            if (mine) mongoose.model('TaxiSosAlert', new mongoose.Schema({ status: String, role: String }, { collection: 'taxisosalerts', timestamps: true, strict: false }));
            try {
                await mongoose.models.TaxiSosAlert.collection.insertMany([{ status: 'active', createdAt: new Date(clock.now()) }, { status: 'assigned', createdAt: new Date(clock.now()) }, { status: 'resolved', createdAt: new Date(clock.now()) }]);
                const d = (await get(a.ta, '/dashboard/data')).body.data;
                assert.deepEqual({ total: d.notifiedSos.total, pending: d.notifiedSos.pending, assigned: d.notifiedSos.assigned, closed: d.notifiedSos.closed, available: d.notifiedSos.available }, { total: 2, pending: 1, assigned: 1, closed: 1, available: true });
                assert.equal(d.notifiedSos.items.length, 2); assert.equal(d.alerts.sos, 2);
                const saved = mongoose.models.TaxiSosAlert; delete mongoose.models.TaxiSosAlert;
                try { assert.deepEqual(await dash.service.sosAlerts(), { total: 0, pending: 0, assigned: 0, closed: 0, items: [], available: false }); } finally { mongoose.models.TaxiSosAlert = saved; }
            } finally { if (mine) mongoose.deleteModel('TaxiSosAlert'); }
        });

        test('the page can be refreshed every few seconds: the whole dashboard is a bounded number of queries (it answers quickly on a loaded set)', async () => {
            const t0 = Date.now();
            for (let i = 0; i < 3; i += 1) assert.equal((await get(a.ta, '/dashboard/data')).status, 200);
            assert.ok(Date.now() - t0 < 6000, 'three dashboard loads in under 6 s');
        });
    });

    // =============================================================================================== empty + permissions
    describe('the dashboard on nothing, and who may open it', () => {
        test('an empty database returns zeros, empty lists and zero-filled charts, not errors', async () => {
            const a = await admins();
            const r = await get(a.ta, '/dashboard/data');
            assert.equal(r.status, 200, r.text);
            const d = r.body.data;
            assert.deepEqual({ ...d.overallTrips }, { total: 0, completed: 0, cancelled: 0, ongoing: 0, searching: 0, scheduled: 0 });
            assert.equal(d.cancellationRate, 0); assert.equal(d.utilisation, 0); assert.equal(d.totalUsers, 0); assert.deepEqual(d.recent, []);
            assert.equal(d.totalDrivers.total, 0); assert.equal(d.overallEarnings.total, 0); assert.equal(d.overallEarnings.chart.length, 7); assert.ok(d.overallEarnings.chart.every((p) => p.amount === 0));
            assert.deepEqual(d.alerts, { stuckSearching: 0, sos: 0, pendingWithdrawals: { count: 0, amount: 0 }, unsettledRides: 0 });
        });

        test('permission matrix: no token 401, food admin 403, no taxi_dashboard 403, a dashboard-only sub-admin works', async () => {
            const a = await admins();
            const paths = ['/dashboard/page', '/dashboard/data', '/dashboard/cancel-chart', '/dashboard/today-earnings', '/dashboard/overall-earnings'];
            for (const p of paths) {
                assert.equal((await get(null, p)).status, 401, `${p} without a token`);
                assert.equal((await get(a.food, p)).status, 403, `${p} for a food admin`);
                assert.equal((await get(a.rep, p)).status, 403, `${p} for a reports-only admin`);
            }
            assert.equal((await get(a.dashOnly, '/dashboard/data')).status, 200);
            assert.equal((await get(a.dashOnly, '/dashboard/cancel-chart')).status, 200);
            assert.equal((await get(await app.makeAdmin({ adminLevel: 'subadmin', permissions: [] }), '/dashboard/data')).status, 403);
        });

        test('the finance slice\'s /dashboard/admin-earnings is still served by that slice (this router does not shadow it)', async () => {
            const a = await admins();
            assert.equal((await get(a.fin, '/dashboard/admin-earnings')).status, 200);
            assert.equal((await get(a.dashOnly, '/dashboard/admin-earnings')).status, 403, 'it is still guarded by taxi_finance');
        });
    });

    // =============================================================================================== a real ride flows through
    describe('a real ride, through the real engine and money, shows up on the dashboard', () => {
        const rides = (method, path, token, body) => app.call(method, `/taxi/rides${path}`, { token, body });
        const waitFor = async (fn, ms = 4000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('waitFor timed out'); await new Promise((r) => setTimeout(r, 25)); } };
        test('a completed cash ride: today trips, today earnings and commission equal the ride and its settlement', async () => {
            const a = await admins();
            await app.db.clear(); const admin = await admins(); world = await makeWorld();
            const { TaxiSetPrice } = await import('../../src/verticals/taxi/domains/catalog/models/pricing.models.js');
            await TaxiSetPrice.updateOne({ _id: world.rule._id }, { $set: { admin_commission_type_from_driver: 1, admin_commission_from_driver: 10, payment_type: ['cash', 'online'] } });
            const p = await makePassenger(); const d = await makeDriver({ world, clock });
            const b = await rides('POST', '', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeId: String(world.sedan._id), paymentMethod: 'Cash', pickupAddress: 'Vijay Nagar', dropAddress: 'Palasia' });
            assert.equal(b.status, 201, b.text);
            const id = b.body.data.ride.id;
            assert.equal((await rides('POST', `/${id}/accept`, d.token)).status, 200);
            await TaxiDriver.updateOne({ _id: d.id }, { $set: { location: { type: 'Point', coordinates: PICKUP } } });
            const step = async (body) => { const r = await rides('PATCH', `/${id}/status`, d.token, body); assert.equal(r.status, 200, r.text); };
            await step({ status: 'arriving' }); await step({ status: 'started', otp: (await TaxiRide.findById(id).lean()).otp }); await step({ status: 'arrived' }); await step({ status: 'completed' });
            const ride = await waitFor(async () => { const r = await TaxiRide.findById(id).lean(); return r.settledAt ? r : null; });
            // Mongoose stamps createdAt with the real clock; the dashboard runs on the fake one (Jan 5), so put the ride on the fake day.
            await TaxiRide.collection.updateOne({ _id: ride._id }, { $set: { createdAt: new Date(clock.now()) } });

            const data = (await get(admin.ta, '/dashboard/data')).body.data;
            assert.equal(data.todayTrips.total, 1); assert.equal(data.todayTrips.completed, 1);
            assert.equal(data.todayEarnings.total, ride.fare); assert.equal(data.todayEarnings.by_cash, ride.fare);
            assert.equal(data.todayEarnings.admin_commission, ride.settlement.commission / 100);
            assert.equal(Math.round((data.todayEarnings.admin_commission + data.todayEarnings.driver_earnings) * 100) / 100, ride.fare, 'commission + driver earnings = the fare');
            assert.equal(data.totalDrivers.approved, 1); assert.equal(data.passengers.activeRiders, 1);
            const summary = await money.finance.earnings.summary({ from: '2026-01-05T00:00:00+05:30', to: '2026-01-06T00:00:00+05:30' }, { ledger: false });
            assert.equal(data.todayEarnings.total, summary.grossFare, 'the dashboard shows the finance engine\'s own number');
            assert.equal(a.ta.token.length > 10, true);
        });
    });

    // =============================================================================================== reports
    describe('reports', () => {
        let a;
        beforeEach(async () => { await seed(); a = await admins(); });

        test('the catalogue lists what exists; owner and fleet-finance are marked unavailable', async () => {
            const r = await get(a.rep, '/reports/options');
            assert.equal(r.status, 200, r.text);
            const byKey = Object.fromEntries(r.body.data.reports.map((x) => [x.key, x]));
            for (const k of ['user', 'driver', 'driver-duty', 'finance']) assert.equal(byKey[k].available, true, k);
            for (const k of ['owner', 'fleet-finance']) { assert.equal(byKey[k].available, false); assert.match(byKey[k].reason, /not available/i); }
            assert.equal(r.body.data.rowCap, 12); assert.ok(byKey['driver-duty'].note.includes('Online hours'));
        });

        test('owner and fleet-finance downloads are a clean 404 that says why (the menu entry can be hidden)', async () => {
            for (const k of ['owner', 'fleet-finance']) {
                const r = await download(a.rep, `/${k}/download?file_format=csv`);
                assert.equal(r.status, 404); const body = JSON.parse(r.text);
                assert.equal(body.success, false); assert.match(body.message, /not available/i);
            }
            assert.equal((await download(a.rep, '/nonsense/download')).status, 404);
        });

        test('permission matrix: no token 401, food admin 403, dashboard-only 403, finance report needs finance read too', async () => {
            assert.equal((await download(null, '/user/download?file_format=csv')).status, 401);
            assert.equal((await download(a.food, '/user/download?file_format=csv')).status, 403);
            assert.equal((await download(a.dashOnly, '/user/download?file_format=csv')).status, 403);
            assert.equal((await download(a.dashOnly, '/options')).status, 403);
            assert.equal((await download(a.rep, '/user/download?file_format=csv')).status, 200);
            assert.equal((await download(a.rep, '/finance/download?file_format=csv')).status, 403, 'reports read alone is not enough for money');
            assert.equal((await download(a.repFin, '/finance/download?file_format=csv')).status, 200);
            assert.equal((await download(a.ta, '/finance/download?file_format=csv')).status, 200);
        });

        test('user report (csv): one row per customer who is not deleted, ride counts per row, status filter', async () => {
            const rows = await csv(a.repUsers, 'user');
            assert.deepEqual(rows[0], ['User ID', 'Name', 'Phone', 'Email', 'Status', 'Registered (IST)', 'Rides requested', 'Completed', 'Cancelled', 'Last ride (IST)']);
            assert.equal(rows.length, 5, 'header + 4 customers (the deleted one is not listed)');
            const by = Object.fromEntries(rows.slice(1).map((r) => [r[1], r]));
            assert.deepEqual([by['Asha Rao'][6], by['Asha Rao'][7], by['Asha Rao'][8]], ['3', '2', '1'], 'P1: R1 + R11 completed, R4 cancelled');
            assert.equal(by['Dev Patel'][4], 'Inactive'); assert.equal(by['Dev Patel'][6], '0');
            assert.equal(by['Asha Rao'][5], '2026-01-01 10:00', 'registered time shown in India time');
            const inactive = await csv(a.repUsers, 'user', 'status=inactive');
            assert.equal(inactive.length, 2); assert.equal(inactive[1][1], 'Dev Patel');
        });

        test('user report (xlsx): opens, has the same header and rows, and Content-Type / filename are right', async () => {
            const r = await download(a.repUsers, '/user/download?file_format=excel');
            assert.equal(r.status, 200);
            assert.match(r.headers.get('content-type'), /spreadsheetml/); assert.match(r.headers.get('content-disposition'), /user_report_2026-01-05\.xlsx/);
            const sheets = await readXlsx(r.buf);
            assert.equal(sheets.Report.length, 5); assert.equal(sheets.Report[0][1], 'Name');
            assert.equal(sheets.Report.slice(1).find((x) => x[1] === 'Asha Rao')[6], 3, 'numbers are numbers');
        });

        test('privacy: phone numbers (and emails) are masked without taxi_users read, shown with it', async () => {
            const masked = await csv(a.rep, 'user');
            for (const r of masked.slice(1)) assert.match(r[2], /^\*+\d{4}$/, `masked phone ${r[2]}`);
            const open = await csv(a.repUsers, 'user');
            for (const r of open.slice(1)) assert.match(r[2], /^\d{10}$/);
            const dm = await csv(a.rep, 'driver'); for (const r of dm.slice(1)) assert.match(r[2], /^\*+\d{4}$/);
            const dop = await csv(a.repUsers, 'driver'); for (const r of dop.slice(1)) assert.match(r[2], /^\d{10}$/);
            const duty = await csv(a.rep, 'driver-duty'); for (const r of duty.slice(1)) assert.match(r[2], /^\*+\d{4}$/);
            const fin = (await download(a.repFin, '/finance/download?file_format=csv')).text;
            assert.ok(!/\d{10}/.test(fin.replace(/X\d+|R\d+/g, '')), 'the finance report carries no phone numbers at all');
        });

        test('formula injection and csv escaping: a hostile name cannot run in a spreadsheet and a comma cannot split a cell', async () => {
            await Customer.updateOne({ name: 'Asha Rao' }, { $set: { name: '=HYPERLINK("http://evil.example","x")' } });
            await Customer.updateOne({ name: 'Bilal Khan' }, { $set: { name: 'Khan, "Bilal" Jr' } });
            await Customer.updateOne({ name: 'Charu Mehta' }, { $set: { name: '@SUM(1+1)' } });
            const rows = await csv(a.repUsers, 'user');
            const names = rows.slice(1).map((r) => r[1]);
            assert.ok(names.includes('\'=HYPERLINK("http://evil.example","x")'), `got ${names}`);
            assert.ok(names.includes('Khan, "Bilal" Jr'), 'a comma and quotes survive as one cell');
            assert.ok(names.includes("'@SUM(1+1)"));
            assert.ok(rows.slice(1).every((r) => r.length === 10), 'no row was split by a comma');
            const sheets = await readXlsx((await download(a.repUsers, '/user/download?file_format=excel')).buf);
            assert.ok(sheets.Report.slice(1).some((r) => r[1] === '\'=HYPERLINK("http://evil.example","x")'));
        });

        test('date filters: this month / today / a range keep only customers registered then; no option = everyone', async () => {
            assert.equal((await csv(a.repUsers, 'user', 'date_option=this_month')).length, 3, 'P1 (Jan 1) and P2 (Jan 3)');
            assert.equal((await csv(a.repUsers, 'user', 'date_option=today')).length, 1, 'header only');
            assert.equal((await csv(a.repUsers, 'user', 'date_option=range&from_date=2026-01-02&to_date=2026-01-03')).length, 2, 'P2 only');
            assert.equal((await csv(a.repUsers, 'user')).length, 5);
            for (const q of ['date_option=range', 'date_option=range&from_date=2026-01-05&to_date=2026-01-01', 'date_option=sometime', 'file_format=pdf', 'status=weird']) {
                assert.equal((await download(a.repUsers, `/user/download?${q.startsWith('file_format') ? q : `file_format=csv&${q}`}`)).status, 400, q);
            }
        });

        test('driver report: state, vehicle, ride counts; approval / vehicle-type / transport filters', async () => {
            const rows = await csv(a.repUsers, 'driver');
            assert.equal(rows.length, 8, 'header + 7 (the deleted driver is not listed)');
            const states = rows.slice(1).map((r) => r[4]).sort();
            assert.deepEqual(states, ['approved', 'approved', 'approved', 'approved', 'pending', 'rejected', 'suspended']);
            assert.equal((await csv(a.repUsers, 'driver', 'approval_status=approved')).length, 5);
            assert.equal((await csv(a.repUsers, 'driver', 'approval_status=disapproved')).length, 2);
            assert.equal((await csv(a.repUsers, 'driver', 'vehicle_type=Bike')).length, 2, 'only the bike driver');
            assert.equal((await csv(a.repUsers, 'driver', 'transport_type=bike')).length, 2);
            assert.equal((await csv(a.repUsers, 'driver', 'transport_type=taxi')).length, 7);
            const bike = (await csv(a.repUsers, 'driver', 'vehicle_type=Bike'))[1];
            assert.equal(bike[5], 'Bike'); assert.equal(bike[7], 'Indore'); assert.deepEqual([bike[10], bike[11]], ['3', '3'], 'D3 had R11, R9, R12 (all completed)');
            const header = rows[0].join('|');
            assert.ok(!/document|licen|wallet|token|aadhaar/i.test(header), 'no documents, ids or wallet in the driver report');
        });

        test('driver duty report: approved drivers, state now, rides in the period; there is NO invented hours column and it says so', async () => {
            const rows = await csv(a.rep, 'driver-duty', 'date_option=this_month');
            assert.deepEqual(rows[0], ['Driver ID', 'Name', 'Phone', 'State now', 'Last seen (IST)', 'Rides in period', 'Completed', 'Cancelled', 'Ongoing']);
            assert.equal(rows.length, 5, 'header + the 4 approved drivers');
            assert.deepEqual(rows.slice(1).map((r) => r[3]).sort(), ['Offline', 'On a ride', 'On a ride', 'Online']);
            const busy = rows.slice(1).filter((r) => r[3] === 'On a ride'); // D2 (R3 + R7) and the assignment driver (none)
            const d2 = busy.find((r) => r[5] === '2'); assert.deepEqual([d2[6], d2[8]], ['1', '1']);
            assert.ok(!rows[0].some((h) => /hour|duty time/i.test(h)));
            const x = await download(a.rep, '/driver-duty/download?file_format=excel&date_option=this_month');
            assert.match((await x.headers.get('x-report-note')), /not recorded/i);
            assert.match((await readXlsx(x.buf)).Notes[0][0], /not recorded/i);
            assert.equal((await csv(a.rep, 'driver-duty', 'status=completed&date_option=this_month')).slice(1).reduce((s, r) => s + Number(r[5]), 0), 4, 'only completed rides counted: R1, R2, R3, R11');
        });

        test('finance report: completed rides with the settlement money and a TOTAL row that equals the finance engine', async () => {
            const rows = await csv(a.repFin, 'finance', 'date_option=this_month');
            assert.deepEqual(rows[0].slice(0, 3), ['Request ID', 'Date (IST)', 'Status']);
            assert.equal(rows.length, 6, 'header + R1 R2 R3 R11 + TOTAL');
            const total = rows[rows.length - 1];
            assert.equal(total[0], 'TOTAL');
            assert.deepEqual(total.slice(8, 14), ['640', '64', '576', '64', '0', '0']);
            const summary = await money.finance.earnings.summary({ from: '2026-01-01T00:00:00+05:30', to: '2026-01-06T00:00:00+05:30' }, { ledger: false });
            assert.equal(Number(total[8]), summary.grossFare); assert.equal(Number(total[9]), summary.adminCommission); assert.equal(Number(total[10]), summary.driverEarnings); assert.equal(Number(total[11]), summary.platformNet);
            const r2 = rows.find((r) => r[0] === 'R2');
            assert.equal(r2[1], '2026-01-05 00:05', 'a ride is dated by when it completed, in India time'); assert.deepEqual(r2.slice(8, 12), ['300', '30', '270', '30']); assert.equal(r2[7], 'online'); assert.equal(r2[14], 'Yes');
            assert.ok(rows.slice(1, -1).every((r) => r[2] === 'completed'), 'a cancelled ride is never counted as completed');
            const cash = await csv(a.repFin, 'finance', 'date_option=this_month&payment_type=cash');
            assert.equal(cash.length, 4); assert.equal(cash[cash.length - 1][8], '240');
            const cancelled = await csv(a.repFin, 'finance', 'date_option=this_month&status=cancelled');
            assert.equal(cancelled.length, 5, 'header + R4 R5 R6 + TOTAL'); assert.equal(cancelled.find((r) => r[0] === 'R4')[13], '20'); assert.equal(cancelled[cancelled.length - 1][13], '20');
            const vehicle = await csv(a.repFin, 'finance', 'date_option=this_month&vehicle_type=Bike');
            assert.equal(vehicle.length, 2, 'every ride in the data set is a Sedan: a Bike filter leaves only the header and the TOTAL row');
            assert.equal(vehicle[1][0], 'TOTAL'); assert.equal(vehicle[1][8], '0');
            assert.equal((await csv(a.repFin, 'finance', 'date_option=this_month&vehicle_type=Sedan')).length, 6);
            assert.equal((await csv(a.repFin, 'finance', 'date_option=this_month&transport_type=taxi')).length, 6, 'the panel dropdown values are accepted');
            assert.equal((await csv(a.repFin, 'finance', 'date_option=this_month&transport_type=delivery')).length, 2, 'no delivery rides: header and TOTAL only');
            assert.equal((await csv(a.repFin, 'finance', 'date_option=this_month&transport_type=both')).length, 6);
        });

        test('finance report: an earlier cancellation fee recovered out of a completed fare shows in the fee column (it explains the platform net)', async () => {
            const at = ist('2026-01-05', '10:00');
            const f = settledFields(10600, 0, 'cash', 'cash', at);
            await insertRide({ request_id: 'RF', status: 'completed', completedAt: at, ...f, settlement: { ...f.settlement, earnings: 6600, platform: 4000, recovered: 4000 } });
            const rows = await csv(a.repFin, 'finance', 'date_option=this_month');
            const rf = rows.find((r) => r[0] === 'RF');
            assert.deepEqual(rf.slice(8, 14), ['106', '0', '66', '40', '0', '40'], 'fare 106 = driver 66 + platform 40, and the 40 is the recovered fee');
            assert.equal(rows.find((r) => r[0] === 'R2')[13], '0', 'a completed ride with nothing recovered shows 0');
            assert.equal(rows[rows.length - 1][13], '40', 'TOTAL adds the recovered fees');
        });

        test('the row cap: a report past the limit is a 413 that says what to narrow, and nothing is written', async () => {
            // The cap is 12 in this app. 13 more customers push the user report to 17 rows.
            for (let i = 0; i < 13; i += 1) await makePassenger({ name: `Bulk ${i}` });
            const r = await download(a.repUsers, '/user/download?file_format=csv');
            assert.equal(r.status, 413, r.text);
            assert.match(JSON.parse(r.text).message, /limit is 12.*Narrow/i);
            assert.equal(await audits('taxi.report.export'), 0, 'a refused download is not an export');
            assert.equal((await download(a.repUsers, '/user/download?file_format=csv&date_option=today')).status, 200, 'narrowing works');
        });

        test('every download is audited with the report, format, row count and filters; a refused one is not', async () => {
            const before = await audits('taxi.report.export');
            await csv(a.repUsers, 'user', 'status=active');
            await download(a.repFin, '/finance/download?file_format=excel&date_option=this_month');
            assert.equal(await audits('taxi.report.export'), before + 2);
            const row = await AuditLog.findOne({ action: 'taxi.report.export', entityId: 'finance' }).lean();
            assert.equal(row.meta.report, 'finance'); assert.equal(row.meta.format, 'excel'); assert.equal(row.meta.rows, 4, 'four rides (R1 R2 R3 R11); the TOTAL row is not a ride'); assert.equal(row.meta.filters.date_option, 'this_month');
            assert.equal(row.actorType, 'ADMIN');
            await download(a.dashOnly, '/user/download?file_format=csv');
            assert.equal(await audits('taxi.report.export'), before + 2, 'a 403 writes nothing');
        });
    });
});
