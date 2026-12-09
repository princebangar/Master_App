/**
 * What a rider or driver signs up to drive, and which job streams that can lead to. Ported verbatim (rules and keys) from
 * the old backend (taxi/shared/driverClasses.js) so a rider already on file, the delivery app and the admin panel agree.
 *
 * Lives in core because the same sign-up screen serves food riders now and taxi / parcel drivers later; no vertical owns it.
 */

/** What the driver owns. The first question onboarding asks. */
export const DRIVER_CLASSES = Object.freeze({
    TWO_WHEELER: 'two_wheeler',
    PASSENGER_TAXI: 'passenger_taxi',
    PARCEL_VEHICLE: 'parcel_vehicle',
});
export const DRIVER_CLASS_LIST = Object.freeze(Object.values(DRIVER_CLASSES));

export const SERVICE_CAPABILITIES = Object.freeze({ TAXI: 'taxi', DELIVERY: 'delivery', QUICK_COMMERCE: 'quickCommerce', PARCEL: 'parcel' });

/** The sub-options under each class, and what the ADMIN may grant on approval (nothing here approves anybody). */
export const DRIVER_INTENTS = Object.freeze({
    food_daily_medical_parcel: {
        driverClass: DRIVER_CLASSES.TWO_WHEELER,
        label: 'Food + Daily needs + Medical + Bike parcel',
        capabilities: [SERVICE_CAPABILITIES.DELIVERY, SERVICE_CAPABILITIES.QUICK_COMMERCE, SERVICE_CAPABILITIES.PARCEL],
    },
    bike_taxi_parcel: { driverClass: DRIVER_CLASSES.TWO_WHEELER, label: 'Bike Taxi', capabilities: [SERVICE_CAPABILITIES.TAXI] },
    three_wheeler: { driverClass: DRIVER_CLASSES.PASSENGER_TAXI, label: 'I have a 3 wheeler', capabilities: [SERVICE_CAPABILITIES.TAXI] },
    four_wheeler: { driverClass: DRIVER_CLASSES.PASSENGER_TAXI, label: 'I have a 4 wheeler', capabilities: [SERVICE_CAPABILITIES.TAXI] },
    parcel_delivery: { driverClass: DRIVER_CLASSES.PARCEL_VEHICLE, label: 'Parcel delivery', capabilities: [SERVICE_CAPABILITIES.PARCEL] },
    heavy_parcel_delivery: { driverClass: DRIVER_CLASSES.PARCEL_VEHICLE, label: 'Heavy delivery', capabilities: [SERVICE_CAPABILITIES.PARCEL] },
});

/** Which vehicle types (vehicle catalogue `icon_types`) a class may choose from. An unlisted icon type is offered to nobody. */
export const CLASS_VEHICLE_ICON_TYPES = Object.freeze({
    [DRIVER_CLASSES.TWO_WHEELER]: ['bike', 'scooty', 'scooter', 'ev_bike', 'evbike', 'motorcycle'],
    [DRIVER_CLASSES.PASSENGER_TAXI]: ['auto', 'car', 'sedan', 'suv', 'hatchback', 'xl'],
    [DRIVER_CLASSES.PARCEL_VEHICLE]: ['truck', 'mini_truck', 'tempo', 'loader', 'van', 'pickup'],
});
/** The narrower list once a passenger driver has said 3 or 4 wheels. */
export const INTENT_VEHICLE_ICON_TYPES = Object.freeze({ three_wheeler: ['auto'], four_wheeler: ['car', 'sedan', 'suv', 'hatchback', 'xl'] });

const asArray = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const clean = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().toLowerCase() : '');

/** The class, or null when the value is not one of ours. */
export const normalizeDriverClass = (value) => {
    const raw = clean(value);
    return DRIVER_CLASS_LIST.includes(raw) ? raw : null;
};

/** The intents chosen, de-duplicated, unknown ones and ones from another class dropped (not refused). */
export const normalizeDriverIntents = (value, driverClass = null) => {
    const wanted = normalizeDriverClass(driverClass);
    const seen = new Set();
    const out = [];
    for (const item of asArray(value).slice(0, 20)) {
        const key = clean(item);
        const intent = Object.prototype.hasOwnProperty.call(DRIVER_INTENTS, key) ? DRIVER_INTENTS[key] : null;
        if (!intent || seen.has(key)) continue;
        if (wanted && intent.driverClass !== wanted) continue;
        seen.add(key);
        out.push(key);
    }
    return out;
};

/** The class implied by a set of intents when they agree on one. */
export const classForIntents = (intents = []) => {
    const classes = new Set(normalizeDriverIntents(intents).map((k) => DRIVER_INTENTS[k].driverClass));
    return classes.size === 1 ? [...classes][0] : null;
};

/** Vehicle icon types a driver may choose from, narrowed by intent where the intent is narrower than the class. */
export const vehicleIconTypesFor = ({ driverClass, intents = [] } = {}) => {
    const chosen = normalizeDriverIntents(intents, driverClass);
    const narrowed = new Set();
    for (const key of chosen) for (const icon of INTENT_VEHICLE_ICON_TYPES[key] || []) narrowed.add(icon);
    if (narrowed.size) return [...narrowed];
    const cls = normalizeDriverClass(driverClass) || classForIntents(chosen);
    return cls ? [...CLASS_VEHICLE_ICON_TYPES[cls]] : [];
};

/** A document with no classes set applies to everyone (every document predating the field). */
export const documentAppliesTo = (document, driverClass) => {
    const applies = asArray(document?.applies_to).map(clean).filter(Boolean);
    if (!applies.length) return true;
    const cls = normalizeDriverClass(driverClass);
    return cls ? applies.includes(cls) : true;
};
