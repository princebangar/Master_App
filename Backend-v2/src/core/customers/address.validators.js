import { z } from 'zod';
import { ApiError } from '../../platform/errors/ApiError.js';

/**
 * Any label the apps send maps onto the three kept: "work" is Office, anything unknown is
 * Other. A blank label is left alone so the default (Home) applies.
 */
const LABELS = { home: 'Home', office: 'Office', work: 'Office' };
const labelSchema = z.preprocess(
    (v) => (v == null || v === '' ? undefined : (LABELS[String(v).trim().toLowerCase()] || 'Other')),
    z.enum(['Home', 'Office', 'Other']).optional(),
);

/** A required text field: trimmed, then checked, so "   " counts as missing. */
const text = (name, max) => z.preprocess(
    (v) => (typeof v === 'string' ? v.trim() : v),
    z.string({ required_error: `${name} is required`, invalid_type_error: `${name} must be text` })
        .min(1, `${name} is required`)
        .max(max, `${name} is too long`),
);

const optionalText = (name, max) => z.preprocess(
    (v) => (v == null ? '' : typeof v === 'string' ? v.trim() : v),
    z.string({ invalid_type_error: `${name} must be text` }).max(max, `${name} is too long`),
);

/**
 * A coordinate. Some clients send it as a numeric string, which is accepted; an empty
 * string, null or text is not (Number('') is 0, which would silently place the address in
 * the Atlantic).
 */
const coordinate = (name, limit) => z.preprocess(
    (v) => (typeof v === 'string' && v.trim() !== '' ? Number(v) : v),
    z.number({ required_error: `${name} is required`, invalid_type_error: `${name} must be a number` })
        .finite(`${name} must be a number`)
        .min(-limit, `Invalid ${name}`)
        .max(limit, `Invalid ${name}`),
);

const shape = {
    label: labelSchema,
    street: text('Street', 200),
    additionalDetails: optionalText('Additional details', 500),
    city: text('City', 100),
    state: text('State', 100),
    zipCode: optionalText('Zip code', 20),
    phone: optionalText('Phone', 20),
    latitude: coordinate('latitude', 90),
    longitude: coordinate('longitude', 180),
};

const NULL_ISLAND = 'Could not detect your location. Please pick the address on the map.';

const createSchema = z.object(shape).refine(
    (d) => !(d.latitude === 0 && d.longitude === 0),
    { message: NULL_ISLAND, path: ['latitude'] },
);

// Every field optional on update; a field that is sent still has to be valid.
const updateSchema = z.object(shape).partial().refine(
    (d) => !(d.latitude === 0 && d.longitude === 0),
    { message: NULL_ISLAND, path: ['latitude'] },
);

const firstMessage = (result) => result.error.issues[0]?.message || 'Invalid address';

export const validateCreateAddressDto = (body) => {
    const result = createSchema.safeParse(body && typeof body === 'object' ? body : {});
    if (!result.success) throw ApiError.badRequest(firstMessage(result));
    return result.data;
};

export const validateUpdateAddressDto = (body) => {
    const result = updateSchema.safeParse(body && typeof body === 'object' ? body : {});
    if (!result.success) throw ApiError.badRequest(firstMessage(result));
    // `undefined` keys (a field the client did not send) are not "something to update".
    const sent = Object.keys(result.data).filter((k) => result.data[k] !== undefined);
    if (!sent.length) throw ApiError.badRequest('No fields to update');
    // One coordinate without the other cannot form a point.
    const hasLat = result.data.latitude !== undefined;
    const hasLng = result.data.longitude !== undefined;
    if (hasLat !== hasLng) throw ApiError.badRequest('Send both latitude and longitude, or neither');
    return result.data;
};
