/**
 * Geometry for zones and distances. Pure.
 *
 * Zone polygons in food and quick commerce are rings of { latitude, longitude }. Taxi stores
 * GeoJSON and lets MongoDB match, so it does not use this.
 */

const EARTH_RADIUS_KM = 6371;
const toRad = (deg) => (deg * Math.PI) / 180;

/** Straight-line distance between two points, in km. */
export function haversineKm(lat1, lon1, lat2, lon2) {
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** [lng, lat] of anything with `location.coordinates`, or null when it is not a usable pair. */
export function extractCoords(addressLike) {
    const coords = addressLike?.location?.coordinates;
    if (!Array.isArray(coords) || coords.length !== 2) return null;
    // Number(null) is 0 and Number('') is 0: neither is a coordinate.
    if (coords.some((c) => c === null || c === '' || typeof c === 'boolean')) return null;
    const [lng, lat] = coords;
    if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return null;
    if (Math.abs(Number(lat)) > 90 || Math.abs(Number(lng)) > 180) return null;
    return [Number(lng), Number(lat)];
}

/** Ray casting. `polygon` is [{ latitude, longitude }]. A ring of fewer than 3 points contains nothing. */
export function isPointInPolygon(lat, lng, polygon = []) {
    if (!Array.isArray(polygon) || polygon.length < 3) return false;
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const xi = Number(polygon[i]?.longitude);
        const yi = Number(polygon[i]?.latitude);
        const xj = Number(polygon[j]?.longitude);
        const yj = Number(polygon[j]?.latitude);
        if (![xi, yi, xj, yj].every(Number.isFinite)) return false;
        const intersects = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / ((yj - yi) || Number.EPSILON) + xi;
        if (intersects) inside = !inside;
    }
    return inside;
}

/** A circular zone: centre and radius in metres. */
export function isPointInCircle(lat, lng, center, radiusMeters) {
    const cLat = Number(center?.lat);
    const cLng = Number(center?.lng);
    const r = Number(radiusMeters);
    if (![cLat, cLng, r].every(Number.isFinite) || r <= 0) return false;
    return haversineKm(lat, lng, cLat, cLng) * 1000 <= r;
}

/**
 * Which zone a point belongs to when zones overlap: the most specific one.
 *
 * Zones were drawn per city and never overlapped, so every lookup took the first containing zone.
 * A country-wide zone overlaps all of them, and "first" is whatever order the database returns,
 * so it could beat Indore and switch off its fees and rider matching. Smallest first keeps every
 * city zone winning inside its own boundary; the country-wide zone answers only where no city
 * zone does.
 */

/** Bounding-box area in square degrees; Infinity when the ring is unusable. */
export function zoneSpan(zone) {
    if (zone?.boundary_mode === 'circle') {
        const r = Number(zone?.circle_radius_meters);
        if (Number.isFinite(r) && r > 0) {
            const deg = r / 111_000;
            return (2 * deg) * (2 * deg);
        }
        return Infinity;
    }
    const ring = Array.isArray(zone?.coordinates) ? zone.coordinates : [];
    if (ring.length < 3) return Infinity;
    let minLat = Infinity; let maxLat = -Infinity; let minLng = Infinity; let maxLng = -Infinity;
    for (const p of ring) {
        const lat = Number(p?.latitude);
        const lng = Number(p?.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
        minLng = Math.min(minLng, lng); maxLng = Math.max(maxLng, lng);
    }
    if (!Number.isFinite(minLat)) return Infinity;
    return (maxLat - minLat) * (maxLng - minLng);
}

/** A copy of `zones`, smallest (most specific) first. */
export const mostSpecificFirst = (zones = []) =>
    [...(Array.isArray(zones) ? zones : [])].sort((a, b) => zoneSpan(a) - zoneSpan(b));

/** Does this zone contain the point? Handles polygon and circle zones. */
export function zoneContains(zone, lat, lng) {
    if (zone?.boundary_mode === 'circle') return isPointInCircle(lat, lng, zone.circle_center, zone.circle_radius_meters);
    return isPointInPolygon(lat, lng, zone?.coordinates);
}

/** The id of the most specific active zone containing [lng, lat], or null. */
export function detectZoneId(zones, coords) {
    if (!coords) return null;
    const [lng, lat] = coords;
    const hit = mostSpecificFirst((zones || []).filter((z) => z?.isActive !== false)).find((z) => zoneContains(z, lat, lng));
    return hit?._id ? String(hit._id) : null;
}
