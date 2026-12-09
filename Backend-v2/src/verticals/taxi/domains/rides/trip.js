/**
 * The length of a trip, measured by the server (never taken from the app: an app that reported 0 km paid the base
 * fare for any trip).
 *
 * Straight lines pickup -> each stop -> drop use the haversine formula on a sphere of radius 6,378,137 m (what the apps'
 * Geolocator uses, so an honest booking prices as it always did). The road distance comes from the shared distance resolver
 * (Google Distance Matrix, cached, with a road-factor estimate when Google is unreachable). Duration is 25 km/h.
 * Stops come from the app: a detour can only lengthen a trip, so an invented stop raises the fare, never lowers it.
 */
export const FARE_SPEED_KMPH = 25;
export const MAX_STOPS = 5;
const EARTH_RADIUS_METERS = 6378137;
const RAD = Math.PI / 180;

export const distanceBetweenMeters = (a, b) => {
    const h = Math.sin(((b.lat - a.lat) * RAD) / 2) ** 2
        + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(((b.lng - a.lng) * RAD) / 2) ** 2;
    return 2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(h));
};

/** A point as { lat, lng } from a [lng, lat] array or a { lat, lng } / { latitude, longitude } object; null when it is not a real coordinate. */
export const toLatLng = (point) => {
    let lat; let lng;
    if (Array.isArray(point)) [lng, lat] = point;
    else if (point && typeof point === 'object') { lat = point.lat ?? point.latitude; lng = point.lng ?? point.longitude ?? point.lon; }
    if (point === null || point === undefined || lat === '' || lng === '' || lat === null || lng === null) return null;
    lat = Number(lat); lng = Number(lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return { lat, lng };
};

/** [lng, lat] for GeoJSON. */
export const toLngLat = (point) => { const p = toLatLng(point); return p ? [p.lng, p.lat] : null; };

/** Stops in order; unusable entries are dropped, at most MAX_STOPS. */
export const normalizeStops = (stops) => (Array.isArray(stops) ? stops : []).map((s) => {
    const p = toLatLng(s);
    return p ? { ...p, address: typeof s?.address === 'string' ? s.address.slice(0, 300) : '' } : null;
}).filter(Boolean).slice(0, MAX_STOPS);

export const measureTripStraight = ({ pickup, drop, stops = [] }) => {
    const from = toLatLng(pickup); const to = toLatLng(drop);
    if (!from || !to) return null;
    const points = [from, ...normalizeStops(stops), to];
    let distanceMeters = 0;
    for (let i = 1; i < points.length; i += 1) distanceMeters += distanceBetweenMeters(points[i - 1], points[i]);
    return { distanceMeters, durationMinutes: (distanceMeters / 1000 / FARE_SPEED_KMPH) * 60, stopCount: points.length - 2, source: 'straight_line' };
};

/**
 * The same trip along roads, one resolver lookup per leg. A leg the provider cannot route falls back to its straight
 * line. A road route is never shorter than the straight line: if it came back shorter the lookup is wrong and the
 * geometry we can prove wins. `resolver` is `createDistanceResolver(...)` from core/tracking/distance.js (or a test double).
 */
export const measureTrip = async ({ pickup, drop, stops = [], resolver = null }) => {
    const straight = measureTripStraight({ pickup, drop, stops });
    if (!straight || !resolver) return straight;
    const points = [toLatLng(pickup), ...normalizeStops(stops), toLatLng(drop)];
    let meters = 0; let source = 'road';
    for (let i = 1; i < points.length; i += 1) {
        try {
            const leg = await resolver.resolveDeliveryDistanceKm(points[i - 1], points[i]);
            const km = Number(leg?.km);
            if (Number.isFinite(km) && km > 0) { meters += km * 1000; if (leg.source !== 'road') source = leg.source; continue; }
        } catch { /* fall through to this leg's straight line */ }
        meters += distanceBetweenMeters(points[i - 1], points[i]);
        source = 'straight_line_estimated';
    }
    if (meters < straight.distanceMeters) return straight;
    return { distanceMeters: meters, durationMinutes: (meters / 1000 / FARE_SPEED_KMPH) * 60, stopCount: straight.stopCount, source };
};
