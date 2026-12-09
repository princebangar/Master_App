import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';

/**
 * Geometry for taxi zones and airports. Pure functions. The panel sends rings as [{ lat, lng }]; the database stores
 * GeoJSON ([lng, lat]) so MongoDB can match a pickup with $geoIntersects.
 */

const lat = z.coerce.number().finite().min(-90).max(90);
const lng = z.coerce.number().finite().min(-180).max(180);
export const latLng = z.object({ lat, lng });

const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const segmentsCross = (a, b, c, d) => cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0;
const area2 = (ring) => ring.reduce((s, p, i) => { const q = ring[(i + 1) % ring.length]; return s + (p[0] * q[1] - q[0] * p[1]); }, 0);

/** A polygon whose edges cross each other (a bow-tie) has no clear inside. `ring` is open (no repeated last point). */
const selfIntersects = (ring) => {
    const n = ring.length;
    for (let i = 0; i < n; i += 1) {
        for (let j = i + 1; j < n; j += 1) {
            if (Math.abs(i - j) === 1 || (i === 0 && j === n - 1)) continue;
            if (segmentsCross(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n])) return true;
        }
    }
    return false;
};

/** [{lat,lng}, ...] to a closed GeoJSON ring; refuses fewer than 3 distinct points, a flat shape or a bow-tie. */
export const ringFromPoints = (points, label = 'Zone polygon') => {
    const pts = (Array.isArray(points) ? points : []).map((p) => {
        const r = latLng.safeParse(p);
        if (!r.success) throw ApiError.badRequest(`${label} contains invalid coordinates`);
        return [r.data.lng, r.data.lat];
    });
    if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop(); // sent closed
    if (pts.length < 3) throw ApiError.badRequest(`${label} requires at least 3 points`);
    if (pts.length > 500) throw ApiError.badRequest(`${label} has too many points (500 at most)`);
    if (Math.abs(area2(pts)) < 1e-10) throw ApiError.badRequest(`${label} has no area`);
    if (selfIntersects(pts)) throw ApiError.badRequest(`${label} crosses itself`);
    return [...pts, pts[0]];
};

/** The points of a stored ring, back to the panel's { lat, lng } shape (the closing point stays, as the old API sent it). */
export const pointsFromRing = (ring) => (Array.isArray(ring) ? ring.map(([x, y]) => ({ lat: Number(y), lng: Number(x) })) : []);

/** An approximate circle as a 36-gon, so a circular zone can be matched by the same $geoIntersects. */
export const circleRing = (center, radiusMeters, segments = 36) => {
    const R = 6378137;
    const latR = (center.lat * Math.PI) / 180;
    const lngR = (center.lng * Math.PI) / 180;
    const d = radiusMeters / R;
    const ring = [];
    for (let i = 0; i < segments; i += 1) {
        const b = (2 * Math.PI * i) / segments;
        const pLat = Math.asin(Math.sin(latR) * Math.cos(d) + Math.cos(latR) * Math.sin(d) * Math.cos(b));
        const pLng = lngR + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(latR), Math.cos(d) - Math.sin(latR) * Math.sin(pLat));
        ring.push([Number((((pLng * 180) / Math.PI + 540) % 360) - 180), Number((pLat * 180) / Math.PI)]);
    }
    ring.push([...ring[0]]);
    return ring;
};

/**
 * The geometry fields of a zone from what the panel sent (and what is stored, for a partial update).
 * Circle: a centre and a radius of 100 m to 200 km. Polygon: a valid ring.
 */
export const zoneGeometry = (body, existing = {}) => {
    const mode = String(body.boundary_mode || existing.boundary_mode || 'polygon') === 'circle' ? 'circle' : 'polygon';
    if (mode === 'circle') {
        const c = latLng.safeParse(body.circle_center || existing.circle_center || {});
        if (!c.success) throw ApiError.badRequest('Zone circle center contains invalid coordinates');
        const radius = Number(body.circle_radius_meters ?? existing.circle_radius_meters);
        if (!Number.isFinite(radius) || radius < 100 || radius > 200_000) throw ApiError.badRequest('Zone circle radius must be between 100 m and 200 km');
        return {
            boundary_mode: 'circle', circle_center: c.data, circle_radius_meters: radius,
            geometry: { type: 'Polygon', coordinates: [circleRing(c.data, radius)] },
        };
    }
    return {
        boundary_mode: 'polygon', circle_center: { lat: null, lng: null }, circle_radius_meters: null,
        geometry: { type: 'Polygon', coordinates: [ringFromPoints(body.coordinates)] },
    };
};
