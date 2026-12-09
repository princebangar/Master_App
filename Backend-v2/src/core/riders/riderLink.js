import mongoose from 'mongoose';
import { ApiError } from '../../platform/errors/ApiError.js';
import { sessions as defaultSessions } from '../auth/sessions.js';

/**
 * One delivery app, two businesses. A rider signs in once (phone code) on one vertical; this lets the same signed-in
 * rider ask for the sibling vertical's session WITHOUT a second code.
 *
 * Food riders (`food_delivery_partners`) and quick-commerce riders (`qc_delivery_partners`) are separate accounts with
 * their own admin approval. The only link is the phone number, which the signed-in token already proved. The sibling
 * account must be `approved`; a pending / rejected / missing one answers `{ linked: false, reason }` (not an error),
 * so the app can show "QC not enabled for you yet".
 *
 * Collections are read by name so this core module does not import any vertical's code.
 */
export const RIDER_COLLECTION = Object.freeze({ food: 'food_delivery_partners', qc: 'qc_delivery_partners' });
// Taxi and parcel drivers are a third kind of account (their own admin approval); the same phone number links them to the delivery app.
export const TAXI_DRIVER_COLLECTION = 'taxidrivers';

export const createRiderLink = ({ db = () => mongoose.connection, sessions = defaultSessions } = {}) => {
    const col = (key) => db().collection(RIDER_COLLECTION[key]);
    const oid = (v) => new mongoose.Types.ObjectId(String(v));

    /** @param {'food'|'qc'} target the vertical whose session is wanted; @param callerId the signed-in rider's id (either vertical) */
    const linkTo = async (target, callerId) => {
        const sibling = target === 'qc' ? 'food' : 'qc';
        const id = oid(callerId);
        // The caller is a rider of the OTHER vertical, or already of this one.
        const own = await col(target).findOne({ _id: id, deletedAt: null }, { projection: { _id: 1, phone: 1, status: 1 } });
        if (own) {
            if (own.status !== 'approved') return { linked: false, reason: own.status };
            return { linked: true, ...(await sessions.issue({ userId: own._id, role: 'DELIVERY_PARTNER' })) };
        }
        const from = await col(sibling).findOne({ _id: id, deletedAt: null }, { projection: { phone: 1 } });
        if (!from?.phone) throw ApiError.forbidden('Forbidden: insufficient permissions');
        const there = await col(target).findOne({ phone: from.phone, deletedAt: null }, { projection: { _id: 1, status: 1 } });
        if (!there) return { linked: false, reason: 'not_registered' };
        if (there.status !== 'approved') return { linked: false, reason: there.status };
        return { linked: true, ...(await sessions.issue({ userId: there._id, role: 'DELIVERY_PARTNER' })) };
    };

    /**
     * The delivery app asks for the Taxi / parcel session of the same rider: a signed-in food or QC rider (DELIVERY_PARTNER token) whose phone
     * is an APPROVED taxi driver gets a DRIVER session with no second code. A missing / pending / rejected driver answers `{ linked: false, reason }`
     * (not an error) so the app can say "Rides are not enabled for you yet".
     */
    const linkToTaxi = async (callerId) => {
        const id = oid(callerId);
        const from = (await col('food').findOne({ _id: id, deletedAt: null }, { projection: { phone: 1 } })) || (await col('qc').findOne({ _id: id, deletedAt: null }, { projection: { phone: 1 } }));
        if (!from?.phone) throw ApiError.forbidden('Forbidden: insufficient permissions');
        const driver = await db().collection(TAXI_DRIVER_COLLECTION).findOne({ phone: from.phone, deletedAt: null }, { projection: { _id: 1, status: 1, approve: 1 } });
        if (!driver) return { linked: false, reason: 'not_registered' };
        if (driver.status !== 'approved' || driver.approve !== true) return { linked: false, reason: driver.status || 'pending' };
        return { linked: true, ...(await sessions.issue({ userId: driver._id, role: 'DRIVER' })) };
    };

    return { linkTo, linkToTaxi };
};

/**
 * A rider applies once and may ask for BOTH businesses (deliveryType 'both', the default): when the sign-up is saved on one vertical, a
 * pending application with the same details is opened on the other. Vehicle type does not matter; a rider who asked for only the
 * business they signed up on gets no second application. Each vertical's admin still approves (or turns away) on their own.
 * Models are found by name in mongoose's registry, so no vertical's code is imported here; if the other vertical is not
 * loaded, or already has this phone, nothing happens. A failure never fails the sign-up (the rider can still be added by an admin).
 */
const SIBLING_MODEL = Object.freeze({ food: 'QCDeliveryPartner', qc: 'FoodDeliveryPartner' });
const COPIED = ['name', 'phone', 'countryCode', 'email', 'address', 'city', 'state', 'vehicleType', 'vehicleBrand', 'vehicleNumber', 'profilePhoto', 'aadharNumber', 'aadharPhoto', 'panNumber', 'panPhoto', 'drivingLicenseNumber', 'drivingLicensePhoto', 'drivingLicenseExpiry', 'dob', 'gender', 'emergencyContact', 'vehicleColor', 'rcPhoto', 'vehicleFrontPhoto', 'vehicleBackPhoto', 'deliveryType', 'termsAcceptedAt', 'backgroundConsentAt', 'bank'];

export const mirrorRegistration = async (source, saved, { models = mongoose.models, makeCode, log = () => {} } = {}) => {
    try {
        const Sibling = models[SIBLING_MODEL[source]];
        const doc = typeof saved?.toObject === 'function' ? saved.toObject() : saved;
        if (!Sibling || !doc || doc.status !== 'pending') return false;
        if ((doc.deliveryType || 'both') === source) return false; // asked for this business only
        if (await Sibling.exists({ phone: doc.phone, deletedAt: null })) return false;
        const fields = Object.fromEntries(COPIED.map((k) => [k, doc[k]]).filter(([, v]) => v !== undefined));
        await Sibling.create({ ...fields, status: 'pending', appliedAt: doc.appliedAt || new Date(), referralCode: doc.referralCode || (makeCode ? makeCode() : undefined) }); // one rider = one referral code in both businesses
        return true;
    } catch (err) {
        log(`rider sign-up mirror failed: ${err.message}`);
        return false;
    }
};
