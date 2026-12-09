/**
 * Medical admin panel: a build switch, off unless VITE_ENABLE_MEDICAL_ADMIN=true.
 *
 * Food, Taxi, Quick commerce and Services are not switched here: they are on unless turned off at run time in the
 * developer panel's feature flags (config/featureFlags.js).
 */

const on = (value) => String(value ?? '').trim().toLowerCase() === 'true';

export const MEDICAL_ADMIN_ENABLED = on(import.meta.env.VITE_ENABLE_MEDICAL_ADMIN);
