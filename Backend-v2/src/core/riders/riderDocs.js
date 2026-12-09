/**
 * What a delivery rider sign-up asks for, shared by the Food and Quick Commerce backends (they keep separate rider accounts
 * but take the same form). Nothing here depends on a vertical.
 *
 * Vehicle type does NOT decide which business a rider may serve: every type below is eligible for Food and for Quick Commerce
 * (bulk orders go to the bigger vehicles by capacity, which is dispatch's job). Taxi is switched on separately later.
 */
export const VEHICLE_TYPES = Object.freeze([
    { key: 'bike', label: 'Bike', wheels: 2 },
    { key: 'bike_lite', label: 'Bike Lite', wheels: 2 },
    { key: 'scooter', label: 'Scooter', wheels: 2 },
    { key: 'auto', label: 'Auto', wheels: 3 },
    { key: 'auto_lite', label: 'Auto Lite', wheels: 3 },
    { key: 'three_wheeler', label: 'Three-Wheeler', wheels: 3 },
    { key: 'cab', label: 'Cab', wheels: 4 },
]);
export const VEHICLE_TYPE_KEYS = VEHICLE_TYPES.map((v) => v.key);

/** Which business(es) the rider wants to deliver for. */
export const DELIVERY_TYPES = Object.freeze(['food', 'qc', 'both']);
export const DELIVERY_TYPES_META = Object.freeze([
    { key: 'food', label: 'Food' },
    { key: 'qc', label: 'Quick Commerce' },
    { key: 'both', label: 'Food and Quick Commerce' },
]);

/** The photos an admin can accept or turn away one by one. The key is the field name on the rider and in the upload. */
export const RIDER_DOCS = Object.freeze([
    { key: 'profilePhoto', label: 'Profile photo', visibility: 'public', folder: 'rider-photo' },
    { key: 'aadharPhoto', label: 'Aadhaar photo', visibility: 'private', folder: 'rider-docs' },
    { key: 'drivingLicensePhoto', label: 'Driving licence', visibility: 'private', folder: 'rider-docs' },
    { key: 'rcPhoto', label: 'Vehicle RC', visibility: 'private', folder: 'rider-docs' },
    { key: 'vehicleFrontPhoto', label: 'Vehicle front photo', visibility: 'private', folder: 'rider-docs' },
    { key: 'vehicleBackPhoto', label: 'Vehicle back photo', visibility: 'private', folder: 'rider-docs' },
]);
export const DOC_KEYS = RIDER_DOCS.map((d) => d.key);
export const docLabel = (key) => RIDER_DOCS.find((d) => d.key === key)?.label || key;

/** Whole years between `dob` and `on`. */
export const ageOn = (dob, on = new Date()) => {
    const d = new Date(dob);
    let age = on.getUTCFullYear() - d.getUTCFullYear();
    const m = on.getUTCMonth() - d.getUTCMonth();
    if (m < 0 || (m === 0 && on.getUTCDate() < d.getUTCDate())) age -= 1;
    return age;
};

export const startOfDayUtc = (d = new Date()) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
