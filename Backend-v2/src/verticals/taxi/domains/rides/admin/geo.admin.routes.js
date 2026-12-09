import express from 'express';
import mongoose from 'mongoose';
import { asyncHandler } from '../../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { can } from '../../../../../core/identity/permissions.js';
import { ok, qs, adminChain, needAny } from '../../catalog/lib.js';
import { TaxiDriver } from '../../people/drivers/driver.model.js';
import { TaxiRide } from '../ride.model.js';
import { maskPhone } from './trips.admin.service.js';

/**
 * The two live maps. Both need `taxi_rides` read, are bounded, and are computed from what is in the database now:
 *
 *   GET /admin/geo/gods-eye   online approved drivers (and live rides) inside a zone or a bounding box, newest position first.
 *                             `bbox=minLng,minLat,maxLng,maxLat`, `zone_id`, `limit` (<= 500). `truncated` says the cap was hit.
 *   GET /admin/geo/heat-map   where rides were requested: pickups counted in grid cells (`grid` degrees, 0.001..0.1) over a
 *                             date range (default 7 days, at most 92). Weight = rides in the cell.
 */
const MAX_DRIVERS = 500; const MAX_CELLS = 2000; const MAX_RANGE_MS = 92 * 86_400_000; const DAY = 86_400_000;
const FRESH_MS = 5 * 60_000;

const bboxOf = (raw) => {
  if (!raw) return null;
  const n = String(raw).split(',').map((x) => Number(x));
  if (n.length !== 4 || n.some((x) => !Number.isFinite(x))) throw ApiError.badRequest('bbox must be minLng,minLat,maxLng,maxLat');
  const [minLng, minLat, maxLng, maxLat] = n;
  if (minLng >= maxLng || minLat >= maxLat || Math.abs(minLng) > 180 || Math.abs(maxLng) > 180 || Math.abs(minLat) > 90 || Math.abs(maxLat) > 90) throw ApiError.badRequest('bbox is not a valid box');
  return [[minLng, minLat], [maxLng, maxLat]];
};
const zoneIdOf = (raw) => { if (!raw) return null; if (!/^[a-f\d]{24}$/i.test(raw)) throw ApiError.badRequest('Invalid zone id'); return raw; };
const latLng = (p) => (p?.coordinates?.length === 2 ? { lat: p.coordinates[1], lng: p.coordinates[0] } : null);

export const createGeoAdminRouter = ({ auth, now = Date.now, Driver = TaxiDriver, Ride = TaxiRide }) => {
  const r = express.Router();
  r.use(adminChain(auth), needAny('taxi_rides', 'read'));

  r.get('/gods-eye', asyncHandler(async (req, res) => {
    const box = bboxOf(qs(req.query, 'bbox', 80)); const zone = zoneIdOf(qs(req.query, 'zone_id', 30) || qs(req.query, 'zoneId', 30));
    const limit = Math.min(Math.max(Number.parseInt(qs(req.query, 'limit', 6), 10) || 200, 1), MAX_DRIVERS);
    const showPhone = can(req.admin, 'taxi_drivers', 'read');
    const dFilter = { deletedAt: null, approve: true, status: 'approved', isOnline: true, ...(zone ? { zoneId: zone } : {}), ...(box ? { location: { $geoWithin: { $box: box } } } : {}) };
    const rFilter = { status: { $in: ['searching', 'accepted', 'ongoing'] }, ...(zone ? { zoneId: zone } : {}), ...(box ? { pickupLocation: { $geoWithin: { $box: box } } } : {}) };

    const [drivers, rides, onlineTotal] = await Promise.all([
      Driver.find(dFilter).sort({ lastLocationAt: -1 }).limit(limit + 1).select('name phone vehicleNumber vehicleIconType vehicleTypeId location lastLocationAt isOnRide zoneId').maxTimeMS(8000).lean(),
      Ride.find(rFilter).sort({ updatedAt: -1 }).limit(MAX_DRIVERS + 1).select('request_id status liveStatus pickupLocation dropLocation driverId zoneId vehicleTypeId').maxTimeMS(8000).lean(),
      Driver.countDocuments(dFilter).maxTimeMS(8000),
    ]);
    const t = now();
    const cut = drivers.length > limit; const rcut = rides.length > MAX_DRIVERS;
    const shown = drivers.slice(0, limit).map((d) => ({
      id: String(d._id), name: d.name, ...(showPhone ? { phone: d.phone } : { phone: maskPhone(d.phone) }), vehicleNumber: d.vehicleNumber || '', vehicleIconType: d.vehicleIconType || '',
      vehicleTypeId: d.vehicleTypeId ? String(d.vehicleTypeId) : null, zoneId: d.zoneId ? String(d.zoneId) : null, location: latLng(d.location), lastLocationAt: d.lastLocationAt || null,
      status: d.isOnRide ? 'on_ride' : (d.lastLocationAt && t - new Date(d.lastLocationAt).getTime() > FRESH_MS ? 'stale' : 'online'),
    }));
    ok(res, {
      drivers: shown,
      rides: rides.slice(0, MAX_DRIVERS).map((x) => ({ id: String(x._id), request_id: x.request_id, status: x.status, liveStatus: x.liveStatus, pickup: latLng(x.pickupLocation), drop: latLng(x.dropLocation), driverId: x.driverId ? String(x.driverId) : null })),
      counts: { onlineDrivers: onlineTotal, onRide: shown.filter((d) => d.status === 'on_ride').length, liveRides: Math.min(rides.length, MAX_DRIVERS) },
      truncated: cut || rcut, at: new Date(t),
    });
  }));

  r.get('/heat-map', asyncHandler(async (req, res) => {
    const t = now();
    const to = qs(req.query, 'to', 40) ? new Date(qs(req.query, 'to', 40)) : new Date(t);
    const from = qs(req.query, 'from', 40) ? new Date(qs(req.query, 'from', 40)) : new Date(to.getTime() - 7 * DAY);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw ApiError.badRequest('Invalid date range');
    if (from >= to) throw ApiError.badRequest('from must be before to');
    if (to.getTime() - from.getTime() > MAX_RANGE_MS) throw ApiError.badRequest('The date range can be at most 92 days');
    const grid = Number(qs(req.query, 'grid', 12) || 0.01);
    if (!Number.isFinite(grid) || grid < 0.001 || grid > 0.1) throw ApiError.badRequest('grid must be between 0.001 and 0.1 degrees');
    const zone = zoneIdOf(qs(req.query, 'zone_id', 30) || qs(req.query, 'zoneId', 30)); const box = bboxOf(qs(req.query, 'bbox', 80));

    const match = { createdAt: { $gte: from, $lte: to }, ...(zone ? { zoneId: new mongoose.Types.ObjectId(zone) } : {}), ...(box ? { pickupLocation: { $geoWithin: { $box: box } } } : {}) };
    const cells = await Ride.aggregate([
      { $match: match },
      { $project: { cx: { $floor: { $divide: [{ $arrayElemAt: ['$pickupLocation.coordinates', 0] }, grid] } }, cy: { $floor: { $divide: [{ $arrayElemAt: ['$pickupLocation.coordinates', 1] }, grid] } } } },
      { $group: { _id: { cx: '$cx', cy: '$cy' }, n: { $sum: 1 } } },
      { $sort: { n: -1 } }, { $limit: MAX_CELLS },
    ]).option({ maxTimeMS: 10_000 });
    const points = cells.map((c) => ({ lat: Number(((c._id.cy + 0.5) * grid).toFixed(6)), lng: Number(((c._id.cx + 0.5) * grid).toFixed(6)), weight: c.n }));
    ok(res, { points, max: points[0]?.weight || 0, totalRides: points.reduce((a, p) => a + p.weight, 0), from, to, grid, truncated: cells.length >= MAX_CELLS });
  }));

  return r;
};
