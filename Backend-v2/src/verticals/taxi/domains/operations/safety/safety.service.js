import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { logger } from '../../../../../platform/logger/logger.js';
import { Customer } from '../../../../../core/customers/customer.model.js';
import { getPushService } from '../../../../../core/notifications/push.js';
import { TaxiRide, ACTIVE_STATUSES } from '../../rides/ride.model.js';
import { TaxiDriver } from '../../people/drivers/driver.model.js';
import { TaxiSosAlert, TaxiSafetySetting, TaxiTrustedContact, TaxiTripShare, TaxiSafetyReport } from './safety.models.js';

/**
 * Safety: SOS alerts, trusted contacts, trip-share links, safety reports, and the Safety Center settings.
 *
 * What this guarantees (an SOS must never be lost, and must never leak):
 *   - raising an SOS never waits for a notification: the alert is saved and pushed to the admin room first, contacts are told
 *     afterwards and a failure there is logged, not thrown;
 *   - one live alert per person per ride (unique partial index on `activeKey`): a second press is the same alert, and refreshes
 *     its location;
 *   - an alert is attached to a ride only if the person is that ride's passenger or its driver (anything else is a 404 that says
 *     nothing about whether the ride exists);
 *   - resolving is one conditional update (two admins cannot both win; a repeat answers with the first result);
 *   - an alert nobody acknowledged within `alert_timeout_minutes` is escalated ONCE (conditional update on `escalatedAt`);
 *   - a trip-share token is random, only its hash is stored, it expires and can be revoked, and the public view carries the driver's
 *     first name, vehicle, live position and ETA, never a phone number or the trip PIN.
 */
const last10 = (v) => String(v || '').replace(/\D/g, '').slice(-10);
const isHex24 = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const sha = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || '';

export const SETTING_DEFAULTS = Object.freeze({ enable_sos: true, enable_ride_check: true, popup_interval_minutes: 15, max_trusted_contacts: 5, emergency_helpline: '112', alert_timeout_minutes: 5, notify_trusted_contacts: true });

/** A [lng, lat] pair from `[lng,lat]`, `{coordinates:[lng,lat]}` or `{lat,lng}`; null when absent, a 400 when present but wrong. */
export const parsePoint = (v) => {
    if (v === undefined || v === null || v === '') return null;
    const raw = Array.isArray(v) ? v : Array.isArray(v?.coordinates) ? v.coordinates : [v?.lng ?? v?.longitude, v?.lat ?? v?.latitude];
    if (raw.length < 2 || raw.some((n) => n === null || n === '' || typeof n === 'boolean')) throw ApiError.badRequest('Location must be [longitude, latitude]');
    const [lng, lat] = raw.slice(0, 2).map(Number);
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lng) > 180 || Math.abs(lat) > 90 || (lng === 0 && lat === 0)) throw ApiError.badRequest('Location is out of range');
    return [lng, lat];
};

export const createSafetyService = ({ now = () => new Date(), emitAdmin = () => {}, sms = { send: async () => {} }, push = () => getPushService(), log = logger, Ride = TaxiRide, Driver = TaxiDriver } = {}) => {
    // ---------------------------------------------------------------------------------------------------- settings
    const settings = async () => {
        const doc = await TaxiSafetySetting.findOneAndUpdate({ scope: 'default' }, { $setOnInsert: { scope: 'default', ...SETTING_DEFAULTS } }, { upsert: true, new: true, setDefaultsOnInsert: true }).lean();
        return { ...SETTING_DEFAULTS, ...doc };
    };
    const updateSettings = async (patch) => {
        await settings();
        const doc = await TaxiSafetySetting.findOneAndUpdate({ scope: 'default' }, { $set: patch }, { new: true, runValidators: true }).lean();
        return { ...SETTING_DEFAULTS, ...doc };
    };

    // ------------------------------------------------------------------------------------------------------- views
    const coordsOf = (a) => (a.location?.coordinates?.length === 2 ? a.location.coordinates : null);
    /** The Safety Center row. Phones are here on purpose: whoever may read taxi_safety has to be able to call the people in an SOS. */
    const adminView = (a) => {
        const c = coordsOf(a);
        return {
            id: String(a._id), _id: String(a._id), status: a.status, sourceApp: a.raisedByRole === 'DRIVER' ? 'driver' : 'user',
            rideId: a.rideId ? String(a.rideId) : '', tripCode: a.tripCode || '', serviceType: a.serviceType || 'general',
            riderName: a.riderName || '', driverName: a.driverName || '', riderPhone: a.riderPhone || '', driverPhone: a.driverPhone || '',
            vehicleLabel: a.vehicleLabel || '', pickupAddress: a.pickupAddress || '', dropAddress: a.dropAddress || '', locationLabel: a.locationLabel || '',
            location: c ? { type: 'Point', coordinates: c, lng: c[0], lat: c[1] } : null, message: a.message || '',
            logs: (a.logs || []).map((l) => ({ at: l.at, action: l.action, by: l.by, note: l.note, message: l.note })),
            acknowledgedAt: a.acknowledgedAt, resolvedAt: a.resolvedAt, resolutionNote: a.resolutionNote || '', escalatedAt: a.escalatedAt, createdAt: a.createdAt, updatedAt: a.updatedAt,
        };
    };
    /** What the person who raised it gets back: no phones, no admin notes. */
    const ownView = (a) => ({ id: String(a._id), _id: String(a._id), status: a.status, rideId: a.rideId ? String(a.rideId) : '', tripCode: a.tripCode || '', createdAt: a.createdAt, resolvedAt: a.resolvedAt });

    // --------------------------------------------------------------------------------------------------------- SOS
    /** The ride a person may attach: theirs as passenger or driver, by id or display code. Null when none was meant. 404 otherwise. */
    const rideOf = async (role, personId, wanted) => {
        const mine = role === 'DRIVER' ? { driverId: oid(personId) } : { userId: oid(personId) };
        const w = typeof wanted === 'string' ? wanted.trim() : '';
        if (!w) return Ride.findOne({ ...mine, status: { $in: ACTIVE_STATUSES } }).sort({ updatedAt: -1 }).lean(); // no ride named: the one they are on, if any
        const ride = await Ride.findOne({ ...(isHex24(w) ? { _id: w } : { request_id: w.slice(0, 60) }), ...mine }).lean();
        if (!ride) throw ApiError.notFound('Ride not found');
        return ride;
    };

    const raiseSos = async ({ role, personId, body = {} }) => {
        if ((await settings()).enable_sos === false) throw ApiError.forbidden('SOS is switched off right now. Please call the emergency number.');
        const ride = await rideOf(role, personId, body.rideId);
        const picked = parsePoint(body.location);
        const [rider, driver] = ride ? await Promise.all([Customer.findById(ride.userId).select('name phone').lean(), ride.driverId ? Driver.findById(ride.driverId).select('name phone vehicleMake vehicleModel vehicleNumber vehicleColor').lean() : null]) : [role === 'USER' ? await Customer.findById(personId).select('name phone').lean() : null, role === 'DRIVER' ? await Driver.findById(personId).select('name phone vehicleMake vehicleModel vehicleNumber vehicleColor').lean() : null];
        const two = (c) => (Array.isArray(c) && c.length === 2 ? c : null);
        const here = picked || two(ride?.lastDriverLocation?.coordinates) || two(ride?.pickupLocation?.coordinates);
        const text = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) : '');
        const doc = {
            createdAt: now(), raisedByRole: role, raisedById: oid(personId), activeKey: `${role}:${personId}:${ride ? ride._id : 'none'}`,
            rideId: ride?._id || null, tripCode: ride?.request_id || '', serviceType: text(body.serviceType, 30).toLowerCase() || 'general',
            userId: ride?.userId || (role === 'USER' ? oid(personId) : null), driverId: ride?.driverId || (role === 'DRIVER' ? oid(personId) : null),
            riderName: rider?.name || '', riderPhone: rider?.phone || '', driverName: driver?.name || '', driverPhone: driver?.phone || '',
            vehicleLabel: driver ? [driver.vehicleColor, driver.vehicleMake, driver.vehicleModel, driver.vehicleNumber].filter(Boolean).join(' ') : text(body.vehicleLabel, 120),
            pickupAddress: ride?.pickupAddress || text(body.pickupAddress, 300), dropAddress: ride?.dropAddress || text(body.dropAddress, 300), locationLabel: text(body.locationLabel, 300),
            message: text(body.message, 500), ...(here ? { location: { type: 'Point', coordinates: here } } : {}),
            logs: [{ at: now(), action: 'raised', by: role.toLowerCase(), note: '' }],
        };
        let alert; let duplicate = false;
        try { alert = (await TaxiSosAlert.create(doc)).toObject(); } catch (err) {
            if (err?.code !== 11000) throw err;
            duplicate = true; // still live: the same alert; a repeat press refreshes where the person is
            alert = await TaxiSosAlert.findOneAndUpdate({ activeKey: doc.activeKey }, { ...(here ? { $set: { location: { type: 'Point', coordinates: here } } } : {}), $push: { logs: { at: now(), action: 'repeated', by: role.toLowerCase(), note: '' } } }, { new: true }).lean();
            if (!alert) throw ApiError.conflict('Please try again'); // it was resolved between the two calls
        }
        const view = adminView(alert);
        emitAdmin(duplicate ? 'safety:alert:updated' : 'safety:alert:new', view);
        if (!duplicate) { emitAdmin('new_sos', view); notifyContacts(alert).catch((err) => log.warn(`taxi SOS notify failed: ${err?.message}`)); }
        return { alert: ownView(alert), duplicate, helpline: (await settings()).emergency_helpline };
    };

    /** Best effort, after the alert is saved: the person's trusted contacts (push to those who are users, plus the SMS plug). */
    const notifyContacts = async (alert) => {
        const s = await settings();
        if (s.notify_trusted_contacts === false) return;
        const contacts = await TaxiTrustedContact.find({ ownerRole: alert.raisedByRole, ownerId: alert.raisedById }).limit(10).lean();
        const who = alert.raisedByRole === 'DRIVER' ? alert.driverName : alert.riderName;
        const body = `${who || 'Someone'} raised an SOS during a taxi ride.${alert.locationLabel ? ` Near ${alert.locationLabel}.` : ''} Please check on them.`;
        for (const c of contacts) {
            try {
                const user = await Customer.findOne({ phone: new RegExp(`${last10(c.phone)}$`), isActive: { $ne: false }, deletedAt: null }).select('_id').lean();
                if (user) await push().deliver({ type: 'USER', id: String(user._id) }, { title: 'SOS from a contact', message: body, category: 'safety', dedupeKey: `taxi:sos:${alert._id}:${user._id}`, data: { type: 'taxi_sos' } });
                await sms.send({ phone: c.phone, text: body, purpose: 'taxi_sos' });
            } catch (err) { log.warn(`taxi SOS contact notify failed: ${err?.message}`); }
        }
    };

    const listAlerts = async ({ status = 'active', page = 1, limit = 25 } = {}) => {
        const filter = status === 'active' ? { status: { $in: ['open', 'acknowledged'] } } : ['open', 'acknowledged', 'resolved'].includes(status) ? { status } : {};
        const [rows, total] = await Promise.all([TaxiSosAlert.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(), TaxiSosAlert.countDocuments(filter)]);
        return { results: rows.map(adminView), total };
    };
    const getAlert = async (id) => { const a = await TaxiSosAlert.findById(id).lean(); if (!a) throw ApiError.notFound('Alert not found'); return adminView(a); };

    const acknowledge = async (id, admin) => {
        const a = await TaxiSosAlert.findOneAndUpdate({ _id: id, status: 'open' }, { $set: { status: 'acknowledged', acknowledgedAt: now(), acknowledgedBy: oid(admin.id) }, $push: { logs: { at: now(), action: 'acknowledged', by: admin.name || 'admin', note: '' } } }, { new: true }).lean();
        if (a) { emitAdmin('safety:alert:updated', adminView(a)); return { alert: adminView(a), duplicate: false }; }
        return { alert: await getAlert(id), duplicate: true };
    };

    /** One conditional update: only a live alert resolves, and it stops being "live" for the unique key. A repeat returns the first result. */
    const finish = async (filter, { by, byId, note }) => {
        const a = await TaxiSosAlert.findOneAndUpdate({ ...filter, status: { $ne: 'resolved' } }, { $set: { status: 'resolved', resolvedAt: now(), resolvedBy: byId ? oid(byId) : null, resolutionNote: note }, $unset: { activeKey: '' }, $push: { logs: { at: now(), action: 'resolved', by, note } } }, { new: true }).lean();
        if (a) { emitAdmin('safety:alert:updated', adminView(a)); return { alert: a, duplicate: false }; }
        const existing = await TaxiSosAlert.findOne(filter).lean();
        if (!existing) throw ApiError.notFound('Alert not found');
        return { alert: existing, duplicate: true };
    };
    const resolve = async (id, admin, note) => { const r = await finish({ _id: id }, { by: admin.name || 'admin', byId: admin.id, note }); return { alert: adminView(r.alert), duplicate: r.duplicate }; };
    const cancelOwn = async ({ role, personId, id }) => { const r = await finish({ _id: id, raisedByRole: role, raisedById: oid(personId) }, { by: role.toLowerCase(), byId: null, note: 'Cancelled by the person who raised it (false alarm).' }); return { alert: ownView(r.alert), duplicate: r.duplicate }; };
    const listOwn = async ({ role, personId, page = 1, limit = 20 }) => {
        const filter = { raisedByRole: role, raisedById: oid(personId) };
        const [rows, total] = await Promise.all([TaxiSosAlert.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(), TaxiSosAlert.countDocuments(filter)]);
        return { results: rows.map(ownView), total };
    };

    /** Escalation: an alert still `open` after the timeout is escalated once (the conditional update on `escalatedAt` is the guard). */
    const escalate = async () => {
        const s = await settings();
        const cutoff = new Date(now().getTime() - s.alert_timeout_minutes * 60_000);
        let escalated = 0;
        for (const row of await TaxiSosAlert.find({ status: 'open', escalatedAt: null, createdAt: { $lte: cutoff } }).select('_id').limit(50).lean()) {
            const a = await TaxiSosAlert.findOneAndUpdate({ _id: row._id, status: 'open', escalatedAt: null }, { $set: { escalatedAt: now() }, $push: { logs: { at: now(), action: 'escalated', by: 'system', note: `Nobody acknowledged it in ${s.alert_timeout_minutes} minutes.` } } }, { new: true }).lean();
            if (!a) continue;
            escalated += 1;
            emitAdmin('safety:alert:escalated', adminView(a)); emitAdmin('safety:alert:updated', adminView(a));
        }
        return { escalated };
    };

    // ------------------------------------------------------------------------------------------ trusted contacts
    const cleanPhone = (v) => {
        const s = typeof v === 'string' || typeof v === 'number' ? String(v).replace(/[\s()-]/g, '') : '';
        if (!/^\+?\d{7,15}$/.test(s)) throw ApiError.badRequest('Enter a valid phone number');
        return s;
    };
    const contactView = (c) => ({ id: String(c._id), _id: String(c._id), name: c.name, relation: c.relation, phone: c.phone, email: c.email, is_primary: Boolean(c.isPrimary) });
    const owner = (role, id) => ({ ownerRole: role, ownerId: oid(id) });
    const listContacts = async (role, id) => (await TaxiTrustedContact.find(owner(role, id)).sort({ isPrimary: -1, createdAt: 1 }).limit(20).lean()).map(contactView);
    const addContact = async (role, id, body) => {
        const cap = (await settings()).max_trusted_contacts;
        if ((await TaxiTrustedContact.countDocuments(owner(role, id))) >= cap) throw ApiError.conflict(`You can keep at most ${cap} trusted contacts`);
        try { return contactView((await TaxiTrustedContact.create({ ...owner(role, id), name: body.name, relation: body.relation || '', phone: cleanPhone(body.phone), email: body.email || '', isPrimary: Boolean(body.is_primary) })).toObject()); } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('That number is already one of your trusted contacts');
            throw err;
        }
    };
    const updateContact = async (role, id, contactId, body) => {
        const set = {}; for (const k of ['name', 'relation', 'email']) if (typeof body[k] === 'string') set[k] = body[k];
        if (body.phone !== undefined) set.phone = cleanPhone(body.phone);
        if (body.is_primary !== undefined) set.isPrimary = Boolean(body.is_primary);
        try { const c = await TaxiTrustedContact.findOneAndUpdate({ _id: contactId, ...owner(role, id) }, { $set: set }, { new: true, runValidators: true }).lean(); if (!c) throw ApiError.notFound('Contact not found'); return contactView(c); } catch (err) { if (err?.code === 11000) throw ApiError.conflict('That number is already one of your trusted contacts'); throw err; }
    };
    const deleteContact = async (role, id, contactId) => { const r = await TaxiTrustedContact.deleteOne({ _id: contactId, ...owner(role, id) }); if (!r.deletedCount) throw ApiError.notFound('Contact not found'); return { deleted: true }; };

    // ------------------------------------------------------------------------------------------------ trip sharing
    const shareTrip = async ({ role, personId, rideId, hours }) => {
        const ride = await rideOf(role, personId, rideId);
        if (!ride || !ACTIVE_STATUSES.includes(ride.status)) throw ApiError.conflict('There is no trip in progress to share');
        const token = crypto.randomBytes(24).toString('base64url');
        const h = Math.min(Math.max(Number(hours) || 4, 1), 24);
        const expiresAt = new Date(now().getTime() + h * 3600_000);
        await TaxiTripShare.create({ tokenHash: sha(token), rideId: ride._id, userId: oid(personId), expiresAt });
        return { token, expiresAt, path: `/api/v1/taxi/safety/shared/${token}`, rideId: String(ride._id) };
    };
    const revokeShares = async ({ role, personId, rideId }) => {
        const ride = await rideOf(role, personId, rideId);
        if (!ride) throw ApiError.notFound('Ride not found');
        const r = await TaxiTripShare.updateMany({ rideId: ride._id, userId: oid(personId), revokedAt: null }, { $set: { revokedAt: now() } });
        return { revoked: r.modifiedCount };
    };
    /** The public view. Unknown, expired and revoked tokens all answer the same 404. Nothing personal: first name, vehicle, position, ETA. */
    const sharedView = async (token) => {
        const link = typeof token === 'string' && token.length >= 20 && token.length <= 80 ? await TaxiTripShare.findOne({ tokenHash: sha(token) }).lean() : null;
        if (!link || link.revokedAt || link.expiresAt <= now()) throw ApiError.notFound('This link is not available');
        const ride = await Ride.findById(link.rideId).lean();
        if (!ride) throw ApiError.notFound('This link is not available');
        const driver = ride.driverId ? await Driver.findById(ride.driverId).select('name vehicleMake vehicleModel vehicleColor vehicleNumber').lean() : null;
        const live = ACTIVE_STATUSES.includes(ride.status);
        const elapsedMin = ride.startedAt ? (now().getTime() - new Date(ride.startedAt).getTime()) / 60_000 : 0;
        return {
            status: ride.status, liveStatus: ride.liveStatus, live,
            driver: driver ? { firstName: firstName(driver.name) } : null,
            vehicle: driver ? { label: [driver.vehicleColor, driver.vehicleMake, driver.vehicleModel].filter(Boolean).join(' '), number: driver.vehicleNumber || '' } : null,
            location: live && ride.lastDriverLocation?.coordinates?.length === 2 ? { lng: ride.lastDriverLocation.coordinates[0], lat: ride.lastDriverLocation.coordinates[1] } : null,
            pickup: { address: ride.pickupAddress || '', coordinates: ride.pickupLocation?.coordinates || null }, drop: { address: ride.dropAddress || '', coordinates: ride.dropLocation?.coordinates || null },
            etaMinutes: live ? Math.max(0, Math.round(Number(ride.estimatedDurationMinutes || 0) - elapsedMin)) : 0, expiresAt: link.expiresAt,
        };
    };

    // --------------------------------------------------------------------------------------------------- reports
    const reportOther = async ({ role, personId, body }) => {
        const ride = body.rideId ? await rideOf(role, personId, body.rideId) : null;
        const r = await TaxiSafetyReport.create({ reportedByRole: role, reportedById: oid(personId), rideId: ride?._id || null, category: body.category || 'other', description: body.description });
        return { id: String(r._id), status: r.status };
    };

    return { settings, updateSettings, raiseSos, listAlerts, getAlert, acknowledge, resolve, cancelOwn, listOwn, escalate, listContacts, addContact, updateContact, deleteContact, shareTrip, revokeShares, sharedView, reportOther, adminView, ownView };
};
