import crypto from 'node:crypto';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { fileStorage, keyFromReference } from '../../../../../core/files/storage.js';
import { sessions as defaultSessions } from '../../../../../core/auth/sessions.js';
import { hashPassword, passwordProblem } from '../../../../../core/identity/password.js';
import { getPushService } from '../../../../../core/notifications/push.js';
import { DRIVER_INTENTS } from '../../../../../core/riders/driverClasses.js';
import { TaxiServiceLocation } from '../../catalog/models/geo.models.js';
import { TaxiVehicle } from '../../catalog/models/vehicle.models.js';
import { pageOf, paginatorOf, qs, isId } from '../../catalog/lib.js';
import { TaxiDriver } from './driver.model.js';
import { STATUS, statusWord, normalizePhone, normalizeVehicleNumber, VEHICLE_NUMBER_RE, escapeRegex, adminListItem, adminDetail } from './driver.shared.js';
import { createDocumentStore, cleanDate, bufferFromDataUrl } from './driver.documents.js';
import { createTemplates, DRIVER_CLASSES } from './driver.templates.js';
import { zoneIdAt, liveLocation, liveVehicle, locationPoint } from './driver.zone.js';
import { makeReferralCode } from '../../../../../core/referrals/referralCode.js';

/**
 * Admin driver management: list, profile, create, edit, review documents, approve / reject / suspend, delete, deletion
 * requests, bulk import. Account state changes go through driver.lifecycle.js; this file only decides WHAT the panel may send.
 * The panel's old bodies (snake_case `car_make`, `vehicle_type_id`, `mobile`...) are read leniently; fields are picked, never
 * copied wholesale, so an admin body cannot write wallet, rating, status history or file keys.
 */
const text = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');
const first = (b, ...keys) => { for (const k of keys) if (b[k] !== undefined) return b[k]; return undefined; };
const bool = (v) => v === true || v === 1 || v === '1' || v === 'true';
const REJECTED_RAW = ['rejected', 'disapproved', 'inactive'];
const MAX_IMPORT = 500;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const statusFilter = (s) => ({
    approved: { approve: true, status: { $nin: ['suspended', 'pending', ...REJECTED_RAW] } },
    suspended: { status: 'suspended' },
    rejected: { status: { $in: REJECTED_RAW } },
    pending: { $or: [{ status: 'pending' }, { approve: { $ne: true }, status: { $nin: ['suspended', ...REJECTED_RAW] } }] },
}[s]);

export const createDriverAdmin = ({ lifecycle, templates = createTemplates(), documents = createDocumentStore(), storage = fileStorage, sessions = defaultSessions, push = getPushService, now = Date.now } = {}) => {
    const find = async (id) => {
        if (!isId(String(id))) throw ApiError.notFound('Driver not found');
        const d = await TaxiDriver.findOne({ _id: id, deletedAt: null });
        if (!d) throw ApiError.notFound('Driver not found');
        return d;
    };
    const locationNames = async (rows) => {
        const ids = [...new Set(rows.map((r) => String(r.service_location_id || '')).filter(Boolean))];
        const locs = ids.length ? await TaxiServiceLocation.find({ _id: { $in: ids } }).select('name service_location_name').lean() : [];
        return new Map(locs.map((l) => [String(l._id), l.service_location_name || l.name]));
    };
    const tell = async (id, spec) => { try { await push().deliver({ type: 'DRIVER', id }, { ...spec, link: '/taxi/driver/registration-status', category: 'account' }); } catch { /* best effort */ } };

    // ------------------------------------------------------------------------------------------ read
    const list = async (query = {}) => {
        const { page, limit, skip } = pageOf(query, { def: 50, max: 100 });
        const q = { deletedAt: null };
        const and = [];
        const s = statusWord(qs(query, 'status', 20));
        if (s) and.push(statusFilter(s));
        const approve = qs(query, 'approve', 6);
        if (approve) q.approve = bool(approve) ? true : { $ne: true };
        if (qs(query, 'isOnline', 6)) q.isOnline = bool(qs(query, 'isOnline', 6));
        const type = qs(query, 'vehicle_type_id', 24) || qs(query, 'vehicleTypeId', 24);
        if (type) { if (!isId(type)) throw ApiError.badRequest('Invalid vehicle type id'); q.vehicleTypeId = type; }
        const loc = qs(query, 'service_location_id', 24);
        if (loc) { if (!isId(loc)) throw ApiError.badRequest('Invalid service location id'); q.service_location_id = loc; }
        const cls = qs(query, 'driverClass', 20);
        if (cls) q.driverClass = cls;
        const search = qs(query, 'search', 60);
        if (search) { const re = new RegExp(escapeRegex(search), 'i'); and.push({ $or: [{ name: re }, { phone: re }, { email: re }, { vehicleNumber: re }] }); }
        if (and.length) q.$and = and;
        const [total, rows] = await Promise.all([TaxiDriver.countDocuments(q), TaxiDriver.find(q).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean()]);
        const names = await locationNames(rows);
        return { results: rows.map((r) => adminListItem(r, names)), paginator: paginatorOf(total, page, limit) };
    };

    const get = async (id) => {
        const d = (await find(id)).toObject();
        return adminDetail(d, { locationName: (await locationNames([d])).get(String(d.service_location_id)) || '' });
    };

    /** The detail page's record: the driver plus ride / earnings blocks (zeros until rides exist: Slice 3 fills them). */
    const profile = async (id) => {
        const base = await get(id);
        return {
            ...base, joined_at: base.createdAt ? new Date(base.createdAt).toLocaleString('en-IN') : 'N/A',
            vehicle: { type: base.vehicle_type, make: base.vehicle_make, model: base.vehicle_model, color: base.vehicle_color, number: base.vehicle_number },
            image: base.profile_picture || '', vehicle_image: base.vehicleImage || '',
            stats: { total_trips: 0, completed_trips: 0, cancelled_trips: 0, ongoing_trips: 0, today_trips: 0, today_cancelled: 0 },
            earnings: { today_earnings: 0, total_earnings: 0, driver_earnings: 0, admin_commission: 0, by_cash: 0, by_wallet: 0, by_card: 0, spend_amount: 0, balance_amount: base.wallet.balance },
            wallet: { ...base.wallet, total_credits: 0, total_debits: 0, transaction_count: 0 },
        };
    };

    const signupOptions = async () => ({
        classes: [['two_wheeler', 'I have a 2 Wheeler', true], ['passenger_taxi', 'Taxi for passenger delivery', true], ['parcel_vehicle', 'Vehicle for parcel delivery', false]].map(([key, label, singleChoice]) => ({
            key, label, singleChoice, intents: Object.entries(DRIVER_INTENTS).filter(([, v]) => v.driverClass === key).map(([k, v]) => ({ key: k, label: v.label })),
        })),
    });

    // ------------------------------------------------------------------------------------------ create / edit
    const imageFrom = async (value) => {
        if (value === undefined) return undefined;
        if (!value) return '';
        if (typeof value === 'string' && value.startsWith('data:')) {
            const stored = await storage.put({ buffer: bufferFromDataUrl(value), folder: 'taxi-driver-photos', visibility: 'public', allow: ['image/jpeg', 'image/png', 'image/webp'] });
            return stored.url;
        }
        const key = keyFromReference(value, storage);
        if (!key || !key.startsWith('public/')) throw ApiError.badRequest('Upload the photo first, then send its link');
        return storage.publicUrl(key);
    };

    /** The profile fields of a body, validated, as a $set. `existing` = the row being edited (null on create). */
    const profileFields = async (b, existing = null) => {
        const set = {};
        if (b.name !== undefined) { const n = text(b.name, 80); if (n.length < 2) throw ApiError.badRequest('Name is required'); set.name = n; }
        const phoneRaw = first(b, 'mobile', 'phone');
        if (phoneRaw !== undefined) {
            const p = normalizePhone(phoneRaw);
            if (!p) throw ApiError.badRequest('Enter a valid 10-digit phone number');
            if (!existing || existing.phone !== p) { if (await TaxiDriver.exists({ phone: p, ...(existing ? { _id: { $ne: existing._id } } : {}) })) throw ApiError.conflict('A driver with this phone number already exists'); set.phone = p; }
        }
        if (b.email !== undefined) { const e = text(b.email, 254).toLowerCase(); if (e && !EMAIL_RE.test(e)) throw ApiError.badRequest('A valid email address is required'); set.email = e; }
        if (b.gender !== undefined) { const g = text(b.gender, 10).toLowerCase(); if (g && !['male', 'female', 'other'].includes(g)) throw ApiError.badRequest('Choose a gender'); set.gender = g; }
        const photo = await imageFrom(first(b, 'profile_picture', 'profileImage'));
        if (photo !== undefined) { set.profile_picture = photo; set.profileImage = photo; }
        const reg = first(b, 'register_for', 'registerFor', 'transport_type');
        if (reg !== undefined) { const r = text(reg, 12).toLowerCase(); if (!['taxi', 'delivery', 'pooling', 'both'].includes(r)) throw ApiError.badRequest('Unknown transport type'); set.registerFor = r; }
        const cats = first(b, 'serviceCategories', 'service_categories');
        if (cats !== undefined) set.serviceCategories = (Array.isArray(cats) ? cats : []).map((c) => text(c, 30).toLowerCase()).filter(Boolean).slice(0, 6);
        if (b.driverClass !== undefined) { if (b.driverClass && !DRIVER_CLASSES.includes(b.driverClass)) throw ApiError.badRequest('Unknown driver class'); set.driverClass = b.driverClass || ''; }
        if (b.serviceIntents !== undefined) set.serviceIntents = (Array.isArray(b.serviceIntents) ? b.serviceIntents : []).map((c) => text(c, 40)).filter((c) => DRIVER_INTENTS[c]).slice(0, 8);
        const locId = first(b, 'service_location_id', 'serviceLocationId');
        if (locId !== undefined && locId !== '') {
            const loc = await liveLocation(text(locId, 24));
            if (!loc) throw ApiError.badRequest('Choose a city we operate in');
            Object.assign(set, { service_location_id: loc._id, city: loc.service_location_name || loc.name || '', country: loc.country || null });
            const pt = locationPoint(loc);
            if (pt) set.zoneId = await zoneIdAt(pt[0], pt[1]);
        }
        const typeId = first(b, 'vehicle_type_id', 'vehicleTypeId');
        if (typeId !== undefined && typeId !== '') {
            const v = await liveVehicle(text(typeId, 24));
            if (!v) throw ApiError.badRequest('Choose a vehicle type');
            Object.assign(set, { vehicleTypeId: v._id, vehicleType: v.name, vehicleIconType: v.icon_types || 'car', vehicleImage: v.image || '' });
        }
        const make = first(b, 'vehicle_make', 'car_make', 'vehicleMake'); if (make !== undefined) set.vehicleMake = text(make, 60);
        const model = first(b, 'vehicle_model', 'car_model', 'vehicleModel'); if (model !== undefined) set.vehicleModel = text(model, 60);
        const color = first(b, 'vehicle_color', 'car_color', 'vehicleColor'); if (color !== undefined) set.vehicleColor = text(color, 30);
        const year = first(b, 'vehicle_year', 'car_year', 'vehicleYear'); if (year !== undefined) { const y = text(year, 4); if (y && !(/^\d{4}$/.test(y) && +y >= 1990 && +y <= new Date(now()).getFullYear() + 1)) throw ApiError.badRequest('Enter a valid vehicle year'); set.vehicleYear = y; }
        const number = first(b, 'vehicle_number', 'car_number', 'vehicleNumber');
        if (number !== undefined && number !== '') {
            const n = normalizeVehicleNumber(number);
            if (!VEHICLE_NUMBER_RE.test(n)) throw ApiError.badRequest('Enter a valid vehicle number, for example DL1RT1234');
            if (!existing || existing.vehicleNumber !== n) { if (await TaxiDriver.exists({ vehicleNumber: n, deletedAt: null, ...(existing ? { _id: { $ne: existing._id } } : {}) })) throw ApiError.conflict('This vehicle number is already registered'); set.vehicleNumber = n; }
        }
        return set;
    };

    const create = async (b, admin) => {
        const set = await profileFields(b);
        if (!set.name || !set.phone) throw ApiError.badRequest('Name and a valid phone number are required');
        const wantStatus = statusWord(b.status) === STATUS.PENDING ? STATUS.PENDING : STATUS.APPROVED;
        if (wantStatus === STATUS.APPROVED && (!set.vehicleTypeId || !set.vehicleNumber || !set.service_location_id)) throw ApiError.badRequest('An approved driver needs a city, a vehicle type and a vehicle number');
        const pw = first(b, 'password');
        if (pw) { if (passwordProblem(String(pw))) throw ApiError.badRequest(passwordProblem(String(pw))); if (b.password_confirmation !== undefined && b.password_confirmation !== pw) throw ApiError.badRequest('The passwords do not match'); }
        const incoming = b.documents && typeof b.documents === 'object' && !Array.isArray(b.documents) ? b.documents : {};
        const allowed = await templates.allowedDocumentKeys({ role: 'driver', driverClass: set.driverClass || '' });
        const docs = await documents.merge({}, incoming, { allowedKeys: allowed.size ? allowed : null });
        const at = new Date(now());
        let row;
        try {
            row = await TaxiDriver.create({
                registerFor: 'taxi', ...set, password: await hashPassword(pw ? String(pw) : crypto.randomBytes(24).toString('hex')), documents: docs,
                referralCode: makeReferralCode('D'),
                status: wantStatus, approve: wantStatus === STATUS.APPROVED, reviewedAt: wantStatus === STATUS.APPROVED ? at : null, reviewedBy: wantStatus === STATUS.APPROVED ? admin?.id || null : null,
                statusHistory: [{ status: wantStatus, at, by: admin?.id || null, byType: 'admin', reason: 'Created by admin' }], onboarding: { role: 'driver', source: 'admin', createdBy: admin?.id || null },
            });
        } catch (err) { if (err?.code === 11000) throw ApiError.conflict('A driver with this phone number already exists'); throw err; }
        return get(row._id);
    };

    /** Document review: the panel sends back the documents map with `status`, a reason and corrections. Files are never taken from it. */
    const reviewDocuments = async (d, incoming, admin) => {
        const next = { ...(d.documents || {}) };
        const changes = [];
        for (const [key, value] of Object.entries(incoming)) {
            const cur = next[key];
            if (!value || typeof value !== 'object') continue;
            const hasNewFile = [value.dataUrl, value.secureUrl, value.previewUrl, value.url].some((x) => typeof x === 'string' && x.startsWith('data:'));
            if (hasNewFile) { next[key] = await documents.build(key, value, cur || null); continue; } // the admin replaced the file: back to pending
            if (!cur) throw ApiError.badRequest(`"${key.slice(0, 40)}" has not been uploaded`);
            const word = String(value.status || '').toLowerCase();
            const status = ['approved', 'rejected', 'pending'].includes(word) ? word : cur.status || 'pending';
            const note = text(first(value, 'reason', 'comment', 'remarks', 'admin_comment', 'rejection_reason') ?? '', 300);
            if (status === 'rejected' && note.length < 3) throw ApiError.badRequest(`A reason is required to reject ${key}`);
            const expiry = first(value, 'expiryDate', 'expiry_date');
            const number = first(value, 'identifyNumber', 'identify_number', 'documentNumber', 'document_number');
            const patch = { ...(expiry !== undefined ? { expiryDate: cleanDate(expiry, `${key} expiry date`) } : {}), ...(number !== undefined ? { identifyNumber: text(number, 60) } : {}) };
            const same = status === (cur.status || 'pending') && (patch.expiryDate ?? cur.expiryDate ?? '') === (cur.expiryDate ?? '') && (patch.identifyNumber ?? cur.identifyNumber ?? '') === (cur.identifyNumber ?? '');
            if (same) continue; // the panel sends the whole map back: only documents that really changed are re-stamped
            next[key] = { ...cur, ...patch, status, reviewNote: status === 'rejected' ? note : '', reviewedAt: new Date(now()), reviewedBy: admin?.id || null };
            if (status !== (cur.status || 'pending')) changes.push({ key, status, note });
        }
        return { next, changes };
    };

    /** PATCH /admin/drivers/:id: profile fields, document review and/or a status change, in one call (the panel's old shape). */
    const update = async (id, b, admin) => {
        const d = await find(id);
        const set = await profileFields(b, d);
        let changes = [];
        if (b.documents && typeof b.documents === 'object' && !Array.isArray(b.documents)) {
            const r = await reviewDocuments(d, b.documents, admin);
            set.documents = r.next; changes = r.changes;
        }
        if (Object.keys(set).length) await TaxiDriver.updateOne({ _id: d._id }, { $set: set });

        const word = statusWord(b.status);
        const target = word ?? (b.approve !== undefined ? (bool(b.approve) ? STATUS.APPROVED : STATUS.REJECTED) : null);
        if (target) await lifecycle.setStatus(d._id, target, { reason: first(b, 'reason', 'rejection_reason', 'comment') ?? '', by: { id: admin?.id, type: 'admin' } });
        for (const c of changes) await tell(d._id, c.status === 'rejected' ? { title: 'A document was rejected', message: `${c.key}: ${c.note}` } : { title: 'A document was approved', message: c.key });
        return get(d._id);
    };

    const remove = async (id, admin) => { await find(id); await lifecycle.softDelete(id, { reason: 'Deleted by admin', by: { id: admin?.id, type: 'admin' } }); };

    const setPassword = async (id, password) => {
        const d = await find(id);
        const pw = String(password ?? '');
        if (passwordProblem(pw)) throw ApiError.badRequest(passwordProblem(pw));
        await TaxiDriver.updateOne({ _id: d._id }, { $set: { password: await hashPassword(pw) } });
        await sessions.revokeAll(d._id, 'DRIVER').catch(() => {});
    };

    // ------------------------------------------------------------------------------------------ deletion requests
    const deletionRequests = async (query = {}) => {
        const { page, limit, skip } = pageOf(query, { def: 50, max: 100 });
        const q = { deletedAt: null, 'deletionRequest.status': 'pending' };
        const [total, rows] = await Promise.all([TaxiDriver.countDocuments(q), TaxiDriver.find(q).sort({ 'deletionRequest.requestedAt': -1 }).skip(skip).limit(limit).lean()]);
        return { results: rows.map((r) => ({ ...adminListItem(r), deletion_reason: r.deletionRequest.reason || '', requested_at: r.deletionRequest.requestedAt })), paginator: paginatorOf(total, page, limit) };
    };
    const approveDeletion = async (id, admin) => {
        const d = await find(id);
        if (d.deletionRequest?.status !== 'pending') throw ApiError.conflict('There is no pending deletion request for this driver');
        await lifecycle.softDelete(d._id, { reason: d.deletionRequest.reason || 'Deletion request approved', by: { id: admin?.id, type: 'admin' } });
    };
    const rejectDeletion = async (id, adminNote, admin) => {
        const d = await find(id);
        if (d.deletionRequest?.status !== 'pending') throw ApiError.conflict('There is no pending deletion request for this driver');
        await TaxiDriver.updateOne({ _id: d._id }, { $set: { 'deletionRequest.status': 'rejected', 'deletionRequest.reviewedAt': new Date(now()), 'deletionRequest.reviewedBy': admin?.id || null, 'deletionRequest.adminNote': text(adminNote, 300) } });
        await tell(d._id, { title: 'Your deletion request was declined', message: text(adminNote, 300) || 'Please contact support.' });
    };

    // ------------------------------------------------------------------------------------------ bulk import
    /**
     * Rows from the panel's spreadsheet: { service_location, name, email, mobile, gender, country, vehicle_type, transport_type,
     * vehicle_make, vehicle_model, vehicle_color, vehicle_number }. A row that fails is reported with its line number and the
     * rest still go in; a phone already on file is skipped, so uploading the same file twice changes nothing. Imported drivers
     * start PENDING (they still owe documents) unless the admin says `approve: true`.
     */
    const bulkImport = async (rows, { approve = false } = {}, admin) => {
        if (!Array.isArray(rows) || !rows.length) throw ApiError.badRequest('The file has no drivers');
        if (rows.length > MAX_IMPORT) throw ApiError.badRequest(`At most ${MAX_IMPORT} drivers can be imported at once`);
        const locations = await TaxiServiceLocation.find({ active: { $ne: false } }).select('name service_location_name country location latitude longitude').lean();
        const vehicles = await TaxiVehicle.find({ active: { $ne: false } }).select('name icon_types image').lean();
        const byName = (list, key) => new Map(list.flatMap((x) => [x.name, x[key]].filter(Boolean).map((n) => [String(n).trim().toLowerCase(), x])));
        const locMap = byName(locations, 'service_location_name'); const vehMap = byName(vehicles, 'name');
        const out = { created_count: 0, skipped_count: 0, error_count: 0, created: [], skipped: [], errors: [] };
        const seen = new Set(); const seenNumbers = new Set();
        for (const [i, row] of rows.entries()) {
            const line = i + 2; // the header is line 1
            try {
                const r = row && typeof row === 'object' ? row : {};
                const phone = normalizePhone(r.mobile ?? r.phone);
                if (!phone) throw new Error('invalid phone number');
                if (seen.has(phone) || await TaxiDriver.exists({ phone })) { out.skipped_count += 1; out.skipped.push({ line, phone, reason: 'phone already registered' }); seen.add(phone); continue; }
                seen.add(phone);
                const loc = locMap.get(String(r.service_location || '').trim().toLowerCase());
                if (!loc) throw new Error(`unknown service location "${text(r.service_location, 40)}"`);
                const veh = vehMap.get(String(r.vehicle_type || '').trim().toLowerCase());
                if (!veh) throw new Error(`unknown vehicle type "${text(r.vehicle_type, 40)}"`);
                const number = normalizeVehicleNumber(r.vehicle_number);
                if (number && (!VEHICLE_NUMBER_RE.test(number) || seenNumbers.has(number) || await TaxiDriver.exists({ vehicleNumber: number, deletedAt: null }))) throw new Error(`vehicle number "${text(r.vehicle_number, 20)}" is invalid or already used`);
                if (number) seenNumbers.add(number);
                const set = await profileFields({ name: r.name, mobile: phone, email: r.email, gender: r.gender, vehicle_make: r.vehicle_make, vehicle_model: r.vehicle_model, vehicle_color: r.vehicle_color, transport_type: r.transport_type || 'taxi' });
                const at = new Date(now());
                const status = approve && number ? STATUS.APPROVED : STATUS.PENDING;
                const pt = locationPoint(loc);
                const row2 = await TaxiDriver.create({
                    ...set, vehicleNumber: number, service_location_id: loc._id, city: loc.service_location_name || loc.name, country: loc.country || null, zoneId: pt ? await zoneIdAt(pt[0], pt[1]) : null,
                    vehicleTypeId: veh._id, vehicleType: veh.name, vehicleIconType: veh.icon_types || 'car', vehicleImage: veh.image || '',
                    password: await hashPassword(crypto.randomBytes(24).toString('hex')), referralCode: makeReferralCode('D'),
                    status, approve: status === STATUS.APPROVED, statusHistory: [{ status, at, by: admin?.id || null, byType: 'admin', reason: 'Bulk import' }], onboarding: { role: 'driver', source: 'bulk_import', createdBy: admin?.id || null },
                });
                out.created_count += 1; out.created.push({ line, id: String(row2._id), phone });
            } catch (err) {
                if (err?.code === 11000) { out.skipped_count += 1; continue; }
                out.error_count += 1; out.errors.push({ line, message: err instanceof ApiError || err instanceof Error ? err.message : 'invalid row' });
            }
        }
        return out;
    };

    // ------------------------------------------------------------------------------------------ ratings
    const ratings = async (query = {}) => {
        const { page, limit, skip } = pageOf(query, { def: 50, max: 100 });
        const q = { deletedAt: null, ratingCount: { $gt: 0 } };
        const search = qs(query, 'search', 60);
        if (search) { const re = new RegExp(escapeRegex(search), 'i'); q.$or = [{ name: re }, { phone: re }]; }
        const [total, rows] = await Promise.all([TaxiDriver.countDocuments(q), TaxiDriver.find(q).sort({ rating: -1, ratingCount: -1 }).skip(skip).limit(limit).lean()]);
        return { results: rows.map((r) => ({ ...adminListItem(r), rating: r.rating, rating_count: r.ratingCount, mobile: r.phone })), paginator: paginatorOf(total, page, limit) };
    };
    const ratingDetail = async (id) => {
        const d = await get(id);
        return { driver: { ...d, image: d.profile_picture, vehicle_image: d.vehicleImage }, reviews: [] }; // the per-ride reviews arrive with rides (Slice 3)
    };

    const history = async (id) => ({ results: (await get(id)).statusHistory });

    return { list, get, profile, signupOptions, create, update, remove, setPassword, deletionRequests, approveDeletion, rejectDeletion, bulkImport, ratings, ratingDetail, history };
};
