import mongoose from 'mongoose';
import { ApiError } from '../../platform/errors/ApiError.js';

/**
 * One driver, up to four services: Food, Quick Commerce (QC), Rides and Parcel.
 *
 * They live in three account stores that share only the phone number: Food riders, QC riders and taxi drivers (a taxi driver does
 * Rides and/or Parcel through `serviceCapabilities`). A service is "on" for a phone when its account exists; its admin approval
 * (`status`) is separate, as it always was. This module reads that picture and lets an ADMIN add or remove a service for a driver
 * who is already on file, copying the profile the driver already gave so nobody fills a form twice.
 *
 *   getServices(phone)                  -> { food, qc, rides, parcel } each null (not on) or { id, status }
 *   addService(phone, service, opts)    -> approved straight away (the admin vouches for the documents)
 *   removeService(phone, service)       -> turns that one service off; the driver's other services and history stay
 *
 * Models are found by name in mongoose's registry (no vertical's code is imported); a vertical that is not loaded answers 404.
 * Rides and Parcel need a vehicle type and a city (service location): the ride engine matches drivers on them, so a driver without
 * them would be approved but never offered a trip.
 */
export const SERVICES = Object.freeze(['food', 'qc', 'rides', 'parcel', 'outstation']);
const RIDER_MODEL = Object.freeze({ food: 'FoodDeliveryPartner', qc: 'QCDeliveryPartner' });
const CAPABILITY = Object.freeze({ rides: 'taxi', parcel: 'parcel', outstation: 'outstation' });
const COPIED = ['name', 'phone', 'countryCode', 'email', 'address', 'city', 'state', 'vehicleType', 'vehicleBrand', 'vehicleNumber', 'profilePhoto', 'aadharNumber', 'aadharPhoto', 'drivingLicenseNumber', 'drivingLicensePhoto', 'drivingLicenseExpiry', 'dob', 'gender', 'emergencyContact', 'vehicleColor', 'rcPhoto', 'vehicleFrontPhoto', 'vehicleBackPhoto', 'termsAcceptedAt', 'backgroundConsentAt', 'bank'];

const live = { deletedAt: null };
const ACTIVE_ORDER = ['confirmed', 'preparing', 'ready_for_pickup', 'reached_pickup', 'picked_up', 'reached_drop'];
const ORDER_MODEL = Object.freeze({ food: 'FoodOrder', qc: 'QCOrder' });
const isHex24 = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);

export const createDriverServices = ({ models = mongoose.models, now = () => new Date(), makeCode } = {}) => {
    const model = (name) => { const m = models[name]; if (!m) throw ApiError.notFound(`${name} is not available`); return m; };
    const Taxi = () => model('TaxiDriver');
    const riderOf = (service) => model(RIDER_MODEL[service]);

    const findAll = async (phone) => {
        const [food, qc, taxi] = await Promise.all([
            models.FoodDeliveryPartner ? models.FoodDeliveryPartner.findOne({ phone, ...live }).lean() : null,
            models.QCDeliveryPartner ? models.QCDeliveryPartner.findOne({ phone, ...live }).lean() : null,
            models.TaxiDriver ? models.TaxiDriver.findOne({ phone, ...live }).lean() : null,
        ]);
        return { food, qc, taxi };
    };

    const stateOf = (doc) => (doc ? { id: String(doc._id), status: doc.status || 'pending' } : null);
    const servicesFrom = ({ food, qc, taxi }) => ({
        food: stateOf(food),
        qc: stateOf(qc),
        rides: taxi?.serviceCapabilities?.includes('taxi') ? stateOf(taxi) : null,
        parcel: taxi?.serviceCapabilities?.includes('parcel') ? stateOf(taxi) : null,
        outstation: taxi?.serviceCapabilities?.includes('outstation') ? stateOf(taxi) : null,
    });
    const getServices = async (phone) => servicesFrom(await findAll(phone));

    /** The profile to copy from: a rider's own record first (it has the photos and the licence), else the taxi driver's. */
    const profileOf = ({ food, qc, taxi }) => {
        const rider = food || qc;
        if (rider) return Object.fromEntries(COPIED.map((k) => [k, rider[k]]).filter(([, v]) => v !== undefined));
        if (!taxi) return null;
        return { name: taxi.name, phone: taxi.phone, email: taxi.email || '', gender: taxi.gender || '', city: taxi.city || '', vehicleNumber: taxi.vehicleNumber || '', vehicleColor: taxi.vehicleColor || '', vehicleBrand: [taxi.vehicleMake, taxi.vehicleModel].filter(Boolean).join(' '), profilePhoto: taxi.profile_picture || taxi.profileImage || '' };
    };

    const history = (by, reason) => ({ status: 'approved', at: now(), by: by || null, byType: 'admin', reason });

    const addRider = async (service, phone, all) => {
        const Rider = riderOf(service);
        const existing = all[service];
        const approvedFields = { status: 'approved', approvedAt: now(), rejectedAt: null, rejectionReason: '', rejectedDocs: [] };
        if (existing) {
            if (existing.status === 'approved') return { changed: false };
            await Rider.updateOne({ _id: existing._id }, { $set: approvedFields });
            return { changed: true };
        }
        const profile = profileOf(all);
        if (!profile) throw ApiError.notFound('This driver has no account to copy from');
        const other = service === 'food' ? all.qc : all.food;
        const deliveryType = other ? 'both' : service;
        await Rider.create({ ...profile, ...approvedFields, deliveryType, appliedAt: now(), isOnline: false, ...(makeCode ? { referralCode: makeCode() } : {}) });
        if (other && other.deliveryType !== 'both') await riderOf(service === 'food' ? 'qc' : 'food').updateOne({ _id: other._id }, { $set: { deliveryType: 'both' } });
        return { changed: true };
    };

    const addTaxi = async (service, phone, all, opts, by) => {
        const Driver = Taxi();
        const capability = CAPABILITY[service];
        const existing = all.taxi;
        // The vehicle and the city a driver already has are NEVER replaced by adding a service (a Bike driver who gets Parcel must keep taking Bike rides):
        // what the admin picks is used only when the driver has none yet.
        const vehicleTypeId = existing?.vehicleTypeId ? undefined : opts?.vehicleTypeId;
        const serviceLocationId = existing?.service_location_id ? undefined : opts?.serviceLocationId;
        if (existing?.serviceCapabilities?.includes(capability) && existing.status === 'approved') return { changed: false };
        // A driver who is already on the taxi side keeps the vehicle and city on file; one who is new needs them.
        const needVehicle = !existing?.vehicleTypeId && !vehicleTypeId;
        const needCity = !existing?.service_location_id && !serviceLocationId;
        if (needVehicle || needCity) throw ApiError.badRequest('Choose the vehicle type and the city for Rides / Parcel', { code: 'TAXI_SETUP_REQUIRED' });
        for (const [label, id, modelName] of [['vehicle type', vehicleTypeId, 'TaxiVehicle'], ['city', serviceLocationId, 'TaxiServiceLocation']]) {
            if (!id) continue;
            if (!isHex24(String(id))) throw ApiError.badRequest(`Invalid ${label}`);
            if (!models[modelName] || !(await models[modelName].exists({ _id: id }))) throw ApiError.badRequest(`That ${label} does not exist`);
        }
        const vehicle = vehicleTypeId ? await models.TaxiVehicle.findById(vehicleTypeId).lean() : null;
        const set = {
            status: 'approved', approve: true, rejectionReason: '', reviewedAt: now(),
            ...(vehicleTypeId ? { vehicleTypeId, vehicleType: vehicle?.name || '', vehicleIconType: vehicle?.icon_types || 'car' } : {}),
            ...(serviceLocationId ? { service_location_id: serviceLocationId } : {}),
        };
        if (existing) {
            await Driver.updateOne({ _id: existing._id }, { $set: set, $addToSet: { serviceCapabilities: capability }, $push: { statusHistory: history(by, `${service} added by admin`) } });
            return { changed: true };
        }
        const profile = profileOf(all);
        if (!profile) throw ApiError.notFound('This driver has no account to copy from');
        await Driver.create({
            name: profile.name, phone, email: profile.email || '', gender: profile.gender || '', city: profile.city || '', vehicleNumber: profile.vehicleNumber || '', vehicleColor: profile.vehicleColor || '',
            profile_picture: profile.profilePhoto || '', serviceCapabilities: [capability], registerFor: 'taxi', ...set, statusHistory: [history(by, `${service} added by admin`)],
        });
        return { changed: true };
    };

    const addService = async (phone, service, opts = {}, by = null) => {
        if (!SERVICES.includes(service)) throw ApiError.badRequest('Unknown service');
        const all = await findAll(phone);
        if (!all.food && !all.qc && !all.taxi) throw ApiError.notFound('Driver not found');
        const r = service === 'food' || service === 'qc' ? await addRider(service, phone, all) : await addTaxi(service, phone, all, opts, by);
        return { ...r, services: await getServices(phone) };
    };

    const removeService = async (phone, service) => {
        if (!SERVICES.includes(service)) throw ApiError.badRequest('Unknown service');
        const all = await findAll(phone);
        const current = servicesFrom(all);
        if (!current[service]) return { changed: false, services: current };
        if (Object.values(current).filter(Boolean).length === 1) throw ApiError.conflict('This is the driver\'s only service. Remove the driver instead.', { code: 'LAST_SERVICE' });
        if (service === 'food' || service === 'qc') {
            const doc = all[service];
            const busy = models[ORDER_MODEL[service]] ? await models[ORDER_MODEL[service]].countDocuments({ 'dispatch.deliveryPartnerId': doc._id, orderStatus: { $in: ACTIVE_ORDER } }) : 0;
            if (busy) throw ApiError.conflict('This driver has a delivery in progress.', { code: 'RIDER_ACTIVE' });
            await riderOf(service).updateOne({ _id: doc._id }, { $set: { deletedAt: now(), status: 'deactivated', isOnline: false } });
            const other = service === 'food' ? all.qc : all.food;
            if (other && other.deliveryType === 'both') await riderOf(service === 'food' ? 'qc' : 'food').updateOne({ _id: other._id }, { $set: { deliveryType: service === 'food' ? 'qc' : 'food' } });
        } else {
            const taxi = all.taxi;
            if (taxi.isOnRide || taxi.activeAssignments?.length) throw ApiError.conflict('This driver has a trip in progress.', { code: 'DRIVER_ACTIVE' });
            const left = (taxi.serviceCapabilities || []).filter((c) => c !== CAPABILITY[service]);
            if (left.length) await Taxi().updateOne({ _id: taxi._id }, { $set: { serviceCapabilities: left, isOnline: false } });
            else await Taxi().updateOne({ _id: taxi._id }, { $set: { deletedAt: now(), deletedPhone: taxi.phone, phone: `del-${taxi._id}`, status: 'suspended', approve: false, isOnline: false, fcmTokenWeb: '', fcmTokenMobile: '' } });
        }
        return { changed: true, services: await getServices(phone) };
    };

    /**
     * At sign-up: a rider who also ticked Rides and/or Parcel gets a PENDING taxi application copied from the sign-up (the admin
     * approves it on its own, like Food and QC). Skipped when the phone already has a taxi account. Never throws: the rider's own
     * sign-up must not fail because of this; the admin can still add the service later.
     */
    const requestTaxi = async (saved, wanted, log = () => {}) => {
        try {
            const capabilities = [...new Set((wanted || []).map((w) => CAPABILITY[w]).filter(Boolean))];
            const doc = typeof saved?.toObject === 'function' ? saved.toObject() : saved;
            if (!capabilities.length || !doc?.phone || !models.TaxiDriver) return false;
            if (await models.TaxiDriver.exists({ phone: doc.phone })) return false;
            await models.TaxiDriver.create({
                name: doc.name, phone: doc.phone, email: doc.email || '', gender: doc.gender || '', city: doc.city || '', vehicleNumber: doc.vehicleNumber || '', vehicleColor: doc.vehicleColor || '',
                vehicleMake: doc.vehicleBrand || '', profile_picture: doc.profilePhoto || '', serviceCapabilities: capabilities, registerFor: 'taxi',
                approve: false, status: 'pending', statusHistory: [{ status: 'pending', at: now(), byType: 'driver', reason: 'Applied with the delivery sign-up' }],
                onboarding: { role: 'driver', source: 'delivery_app', submittedAt: now().toISOString() },
            });
            return true;
        } catch (err) {
            log(`taxi request from rider sign-up failed: ${err.message}`);
            return false;
        }
    };

    return { getServices, addService, removeService, requestTaxi };
};
