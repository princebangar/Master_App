import mongoose from 'mongoose';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { keyFromReference, fileStorage } from '../../../../../core/files/storage.js';
import { TaxiDriver } from './driver.model.js';
import { STATUS, canonicalStatus, normalizePhone, normalizeVehicleNumber, VEHICLE_NUMBER_RE, ownView, documentsView } from './driver.shared.js';
import { createDocumentStore, hasFile, isExpired } from './driver.documents.js';
import { createTemplates } from './driver.templates.js';
import { zoneIdAt, liveVehicle } from './driver.zone.js';
import { walletBlockReason } from '../../money/walletBlock.js';

/**
 * A signed-in driver working on their own account: profile, vehicle, documents, emergency contacts, and going online.
 * Every method takes the driver's id from the token; nothing here can name another driver.
 */
const text = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');
const WORK_MODES = new Set(['all', 'taxi', 'delivery']);
const MAX_CONTACTS = 5;

/** [lng, lat] from the shapes the app has sent: [lng, lat], { coordinates: [lng, lat] }, { lat, lng } / { latitude, longitude }. */
export const pointFrom = (v) => {
    const arr = Array.isArray(v) ? v : Array.isArray(v?.coordinates) ? v.coordinates : [v?.lng ?? v?.longitude, v?.lat ?? v?.latitude];
    const [lng, lat] = arr.map((n) => (n === null || n === '' || n === undefined ? NaN : Number(n)));
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw ApiError.badRequest('A valid location is required');
    if (lat === 0 && lng === 0) throw ApiError.badRequest('A valid location is required');
    return [lng, lat];
};

export const createDriverSelf = ({ lifecycle, templates = createTemplates(), documents = createDocumentStore(), storage = fileStorage, now = Date.now } = {}) => {
    const load = async (id, { approved = false } = {}) => {
        const d = await TaxiDriver.findOne({ _id: id, deletedAt: null });
        if (!d) throw ApiError.notFound('Driver account not found');
        if (approved && canonicalStatus(d) !== STATUS.APPROVED) throw ApiError.forbidden('Your driver account is not approved yet.');
        return d;
    };

    /**
     * Can this driver go online right now? Returns null, or the reason (a sentence shown to the driver). Slice 4 adds the
     * wallet-balance block by wrapping this function; keep the checks here cheap and in this order.
     * Required: approved, a vehicle, not blocked, and every REQUIRED document present, not rejected, not expired.
     */
    const canGoOnline = async (driver) => {
        if (canonicalStatus(driver) !== STATUS.APPROVED) return 'Your driver account is not approved yet.';
        if (!driver.vehicleNumber || !driver.vehicleTypeId) return 'Add your vehicle details before going online.';
        const docs = driver.documents || {};
        for (const d of Object.values(docs)) {
            if (d?.status === 'rejected') return 'One of your documents was rejected. Please upload it again.';
            if (isExpired(d?.expiryDate)) return `Your ${d.key || 'document'} has expired. Please upload a new one.`;
        }
        const required = await templates.requiredFor({ role: 'driver', driverClass: driver.driverClass || '' });
        for (const t of required) {
            if (t.keys.some((k) => !hasFile(docs[k]))) return `Upload your ${t.name} before going online.`;
        }
        return walletBlockReason(driver); // Slice 4: a driver who owes more cash commission than his limit tops up first
    };

    const me = async (id) => ownView(await load(id));

    const updateMe = async (id, b) => {
        const d = await load(id);
        const set = {};
        if (b.name !== undefined) { const n = text(b.name, 80); if (!/^[A-Za-z]+(?:[ .'-][A-Za-z]+)*$/.test(n)) throw ApiError.badRequest('Name should contain alphabets only'); set.name = n; }
        if (b.email !== undefined) { const e = text(b.email, 254).toLowerCase(); if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) throw ApiError.badRequest('A valid email address is required'); set.email = e; }
        if (b.gender !== undefined) { const g = text(b.gender, 10).toLowerCase(); if (g && !['male', 'female', 'other'].includes(g)) throw ApiError.badRequest('Choose a gender'); set.gender = g; }
        const pic = b.profile_picture ?? b.profileImage;
        if (pic !== undefined) {
            if (pic === '' || pic === null) { set.profile_picture = ''; set.profileImage = ''; } else {
                const key = keyFromReference(pic, storage);
                if (!key || !key.startsWith('public/')) throw ApiError.badRequest('Upload the photo first, then send its link');
                set.profile_picture = storage.publicUrl(key); set.profileImage = set.profile_picture;
            }
        }
        if (!Object.keys(set).length) return ownView(d);
        return ownView(await TaxiDriver.findByIdAndUpdate(d._id, { $set: set }, { new: true }));
    };

    // ------------------------------------------------------------------------------------------ deletion
    const requestDeletion = async (id, reason) => {
        const d = await load(id);
        if (d.deletionRequest?.status === 'pending') return ownView(d);
        const updated = await TaxiDriver.findByIdAndUpdate(d._id, { $set: { deletionRequest: { status: 'pending', reason: text(reason, 300), requestedAt: new Date(now()), reviewedAt: null, reviewedBy: null, adminNote: '' } } }, { new: true });
        return ownView(updated);
    };
    const deleteAccount = async (id) => { await lifecycle.softDelete(id, { reason: 'Deleted by the driver', by: { id, type: 'driver' } }); return { deleted: true }; };

    // ------------------------------------------------------------------------------------------ vehicle
    const updateVehicle = async (id, b) => {
        const d = await load(id);
        if (d.isOnline || d.isOnRide) throw ApiError.conflict('Go offline before changing your vehicle.');
        const set = {};
        const pick = (field, key, max) => { if (b[key] !== undefined) set[field] = text(b[key], max); };
        pick('vehicleMake', 'make', 60); pick('vehicleMake', 'vehicleMake', 60); pick('vehicleModel', 'model', 60); pick('vehicleModel', 'vehicleModel', 60); pick('vehicleColor', 'color', 30); pick('vehicleColor', 'vehicleColor', 30);
        const year = b.year ?? b.vehicleYear;
        if (year !== undefined) { const y = text(year, 4); if (y && !(/^\d{4}$/.test(y) && +y >= 1990 && +y <= new Date(now()).getFullYear() + 1)) throw ApiError.badRequest('Enter a valid vehicle year'); set.vehicleYear = y; }
        const number = b.number ?? b.vehicleNumber;
        if (number !== undefined) {
            const n = normalizeVehicleNumber(number);
            if (!VEHICLE_NUMBER_RE.test(n)) throw ApiError.badRequest('Enter a valid vehicle number, for example DL1RT1234');
            if (await TaxiDriver.exists({ vehicleNumber: n, deletedAt: null, _id: { $ne: d._id } })) throw ApiError.conflict('This vehicle number is already registered');
            set.vehicleNumber = n;
        }
        const typeId = b.vehicleTypeId ?? b.vehicle_type_id;
        if (typeId !== undefined) {
            const v = await liveVehicle(text(typeId, 24));
            if (!v) throw ApiError.badRequest('Choose a vehicle type');
            Object.assign(set, { vehicleTypeId: v._id, vehicleType: v.name, vehicleIconType: v.icon_types || 'car', vehicleImage: v.image || '' });
        }
        if (!Object.keys(set).length) return ownView(d);
        return ownView(await TaxiDriver.findByIdAndUpdate(d._id, { $set: set }, { new: true }));
    };

    /** The driver has one vehicle; "deleting" it clears it (they cannot go online until they add one again). */
    const removeVehicle = async (id, vehicleId) => {
        const d = await load(id);
        if (![String(d._id), String(d.vehicleTypeId || '')].includes(String(vehicleId))) throw ApiError.notFound('Vehicle not found');
        if (d.isOnline || d.isOnRide) throw ApiError.conflict('Go offline before removing your vehicle.');
        return ownView(await TaxiDriver.findByIdAndUpdate(d._id, { $set: { vehicleNumber: '', vehicleMake: '', vehicleModel: '', vehicleYear: '', vehicleColor: '', vehicleTypeId: null, vehicleType: '', vehicleImage: '' } }, { new: true }));
    };

    // ------------------------------------------------------------------------------------------ documents
    const updateDocument = async (id, key, value) => {
        const d = await load(id);
        const allowed = await templates.allowedDocumentKeys({ role: 'driver', driverClass: d.driverClass || '' });
        if (allowed.size && !allowed.has(key)) throw ApiError.badRequest(`"${String(key).slice(0, 40)}" is not a document we ask for`);
        const doc = await documents.build(key, value, d.documents?.[key] || null);
        const updated = await TaxiDriver.findByIdAndUpdate(d._id, { $set: { [`documents.${key}`]: doc } }, { new: true });
        return { document: documentsView({ [key]: doc })[key], documents: documentsView(updated.documents) };
    };

    // ------------------------------------------------------------------------------------------ emergency contacts
    const contacts = async (id) => (await load(id)).emergencyContacts.map((c) => ({ _id: c._id, id: String(c._id), name: c.name, phone: c.phone, source: c.source }));
    const addContact = async (id, b) => {
        const d = await load(id);
        const name = text(b.name, 60);
        const phone = normalizePhone(b.phone);
        if (!name || !phone) throw ApiError.badRequest('A name and a valid 10-digit phone number are required');
        if (d.emergencyContacts.some((c) => normalizePhone(c.phone) === phone)) throw ApiError.conflict('This contact is already added');
        if (d.emergencyContacts.length >= MAX_CONTACTS) throw ApiError.badRequest(`You can add at most ${MAX_CONTACTS} emergency contacts`);
        const updated = await TaxiDriver.findOneAndUpdate({ _id: d._id, [`emergencyContacts.${MAX_CONTACTS - 1}`]: { $exists: false } }, { $push: { emergencyContacts: { name, phone, source: b.source === 'device' ? 'device' : 'manual' } } }, { new: true });
        if (!updated) throw ApiError.badRequest(`You can add at most ${MAX_CONTACTS} emergency contacts`);
        return contacts(id);
    };
    const removeContact = async (id, contactId) => {
        if (!mongoose.Types.ObjectId.isValid(contactId)) throw ApiError.notFound('Contact not found');
        // The contact must be in THIS driver's list: matching on it (not counting modified rows, which `timestamps` always bumps) is the ownership check.
        const r = await TaxiDriver.updateOne({ _id: id, 'emergencyContacts._id': contactId }, { $pull: { emergencyContacts: { _id: contactId } } });
        if (!r.matchedCount) throw ApiError.notFound('Contact not found');
        return contacts(id);
    };

    // ------------------------------------------------------------------------------------------ availability
    const goOnline = async (id, b) => {
        const d = await load(id, { approved: true });
        const reason = await canGoOnline(d);
        if (reason) throw ApiError.forbidden(reason);
        const [lng, lat] = pointFrom(b.location ?? b);
        const updated = await TaxiDriver.findOneAndUpdate({ _id: d._id, deletedAt: null }, { $set: { isOnline: true, location: { type: 'Point', coordinates: [lng, lat] }, lastLocationAt: new Date(now()), locationAccuracy: Number.isFinite(Number(b.accuracy)) && b.accuracy !== null && b.accuracy !== '' && Number(b.accuracy) >= 0 ? Math.round(Number(b.accuracy)) : null, zoneId: await zoneIdAt(lng, lat) } }, { new: true });
        return ownView(updated);
    };
    const goOffline = async (id) => {
        const d = await load(id);
        if (d.isOnRide || d.activeAssignments?.length) throw ApiError.conflict('Finish your current ride before going offline.');
        return ownView(await TaxiDriver.findByIdAndUpdate(d._id, { $set: { isOnline: false } }, { new: true }));
    };
    const setWorkMode = async (id, mode) => {
        const d = await load(id, { approved: true });
        const m = text(mode, 20);
        if (!WORK_MODES.has(m)) throw ApiError.badRequest('Choose all, taxi or delivery');
        // 'delivery' work covers the delivery and parcel capabilities (a parcel-only driver may choose it)
        if (m !== 'all' && !(m === 'delivery' ? d.serviceCapabilities.some((c) => c === 'delivery' || c === 'parcel') : d.serviceCapabilities.includes('taxi'))) throw ApiError.badRequest(`You are not set up for ${m}`);
        return ownView(await TaxiDriver.findByIdAndUpdate(d._id, { $set: { workMode: m } }, { new: true }));
    };

    // ------------------------------------------------------------------------------------------ push token + inbox
    const saveFcmToken = async (id, { token, platform }) => {
        const t = text(token, 4096);
        if (!t) throw ApiError.badRequest('token is required');
        const mobile = ['mobile', 'android', 'ios'].includes(String(platform || '').toLowerCase());
        await TaxiDriver.updateOne({ _id: id }, { $set: mobile ? { fcmTokenMobile: t } : { fcmTokenWeb: t } });
        return { saved: true };
    };
    /** Sign-out on a phone: that phone's token is cleared (only when it is still the one kept), so no ride request reaches it. */
    const removeFcmToken = async (id, { token }) => {
        const t = text(token, 4096);
        if (!t) throw ApiError.badRequest('token is required');
        await TaxiDriver.updateOne({ _id: id, fcmTokenMobile: t }, { $set: { fcmTokenMobile: '' } });
        await TaxiDriver.updateOne({ _id: id, fcmTokenWeb: t }, { $set: { fcmTokenWeb: '' } });
        return { removed: true };
    };

    return { me, updateMe, requestDeletion, deleteAccount, updateVehicle, removeVehicle, updateDocument, contacts, addContact, removeContact, goOnline, goOffline, setWorkMode, canGoOnline, saveFcmToken, removeFcmToken, load };
};
