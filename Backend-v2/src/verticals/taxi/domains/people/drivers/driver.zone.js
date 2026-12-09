import { TaxiZone, TaxiServiceLocation } from '../../catalog/models/geo.models.js';
import { TaxiVehicle } from '../../catalog/models/vehicle.models.js';

/** Small lookups against the catalog (same vertical): the zone of a point, an active service location, an active vehicle type. */

export const zoneIdAt = async (lng, lat) => {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
    const zone = await TaxiZone.findOne({ active: { $ne: false }, geometry: { $geoIntersects: { $geometry: { type: 'Point', coordinates: [lng, lat] } } } }).select('_id').lean();
    return zone?._id || null;
};

export const liveLocation = (id) => TaxiServiceLocation.findOne({ _id: id, active: { $ne: false } }).lean();
export const liveVehicle = (id) => TaxiVehicle.findOne({ _id: id, active: { $ne: false } }).lean();

/** [lng, lat] of a service location (stored both as a GeoJSON point and as latitude / longitude). */
export const locationPoint = (loc) => {
    const c = loc?.location?.coordinates;
    if (Array.isArray(c) && c.length === 2 && Number.isFinite(c[0]) && Number.isFinite(c[1])) return c;
    return Number.isFinite(loc?.longitude) && Number.isFinite(loc?.latitude) ? [loc.longitude, loc.latitude] : null;
};
