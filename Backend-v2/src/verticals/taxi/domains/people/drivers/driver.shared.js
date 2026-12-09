import { privateLink } from '../../../../../core/files/storage.js';
import { normalizePhone } from '../../../../../core/otp/otp.js';

/** Helpers shared by the driver app routes and the admin driver routes: states, normalisers and the response shapes. */

export { normalizePhone };

export const STATUS = Object.freeze({ PENDING: 'pending', APPROVED: 'approved', REJECTED: 'rejected', SUSPENDED: 'suspended' });

/**
 * The state of a driver row, whichever spelling it was saved in. Older rows say `disapproved` / `inactive`, or carry only
 * the `approve` flag; all of them are read here and nowhere else.
 */
export const canonicalStatus = (d) => {
    const s = String(d?.status || '').trim().toLowerCase();
    if (s === 'suspended') return STATUS.SUSPENDED;
    if (s === 'rejected' || s === 'disapproved' || s === 'inactive') return STATUS.REJECTED;
    if (s === 'pending') return STATUS.PENDING;
    if (s === 'approved') return d?.approve === false ? STATUS.PENDING : STATUS.APPROVED;
    return d?.approve ? STATUS.APPROVED : STATUS.PENDING;
};

/** A status word the panels send, as one of ours (or null when it is not a status at all). */
export const statusWord = (v) => {
    const s = String(v ?? '').trim().toLowerCase();
    if (['approved', 'approve', 'active'].includes(s)) return STATUS.APPROVED;
    if (['rejected', 'reject', 'disapproved', 'inactive'].includes(s)) return STATUS.REJECTED;
    if (['suspended', 'suspend'].includes(s)) return STATUS.SUSPENDED;
    if (s === 'pending') return STATUS.PENDING;
    return null;
};

/** What core/auth sees for a DRIVER token: { vertical, status }. A deleted account is gone (null). */
export const accountStatusOf = (d) => {
    if (!d || d.deletedAt) return null;
    const s = canonicalStatus(d);
    return { vertical: 'taxi', status: s === STATUS.APPROVED ? 'approved' : s };
};

export const normalizeVehicleNumber = (v) => (typeof v === 'string' ? v.trim().toUpperCase().replace(/[^A-Z0-9]/g, '') : '');
export const VEHICLE_NUMBER_RE = /^[A-Z0-9]{6,12}$/;

export const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const maskId = (v) => {
    const s = String(v || '').replace(/\s/g, '');
    return s.length <= 4 ? (s ? '****' : '') : `${'*'.repeat(Math.min(s.length - 4, 8))}${s.slice(-4)}`;
};

// -------------------------------------------------------------------------------------------------- documents

const isRemote = (v) => typeof v === 'string' && /^https?:\/\//i.test(v);

/**
 * One stored document as a response. `mask` hides the ID number (lists); the file is only ever a short-lived link to a
 * PRIVATE file (legacy rows may hold an old remote address, passed through as it was).
 */
export const documentView = (key, doc, { mask = false } = {}) => {
    if (!doc) return null;
    const d = typeof doc === 'string' ? { secureUrl: doc } : doc;
    const link = d.fileKey ? privateLink(d.fileKey) : isRemote(d.secureUrl) ? d.secureUrl : isRemote(d.previewUrl) ? d.previewUrl : '';
    const number = String(d.identifyNumber || d.identify_number || d.documentNumber || '').trim();
    const shownNumber = mask ? maskId(number) : number;
    const expiry = String(d.expiryDate || d.expiry_date || '').trim();
    const status = ['approved', 'rejected'].includes(d.status) ? d.status : 'pending';
    return {
        key, fileName: d.fileName || key, uploaded: Boolean(link || d.fileKey), uploadedAt: d.uploadedAt || null,
        previewUrl: link, secureUrl: link, url: link,
        identifyNumber: shownNumber, identify_number: shownNumber, documentNumber: shownNumber, document_number: shownNumber,
        expiryDate: expiry, expiry_date: expiry,
        status, comment: d.reviewNote || '', remarks: d.reviewNote || '', reason: d.reviewNote || '', admin_comment: d.reviewNote || '', rejection_reason: status === 'rejected' ? d.reviewNote || '' : '',
        reviewedAt: d.reviewedAt || null,
    };
};

export const documentsView = (docs, opts) => Object.fromEntries(Object.entries(docs || {}).map(([k, v]) => [k, documentView(k, v, opts)]).filter(([, v]) => v));

// -------------------------------------------------------------------------------------------------- driver shapes

const pointOf = (d) => (Array.isArray(d.location?.coordinates) && d.location.coordinates.length === 2 && !(d.location.coordinates[0] === 0 && d.location.coordinates[1] === 0) ? d.location.coordinates : null);

/** The driver as the driver app sees themselves (own account: full details, documents with private links). */
export const ownView = (d) => {
    const status = canonicalStatus(d);
    return {
        _id: d._id, id: String(d._id), name: d.name, phone: d.phone, email: d.email || '', gender: d.gender || '',
        profile_picture: d.profile_picture || d.profileImage || '', profileImage: d.profile_picture || d.profileImage || '',
        vehicleType: d.vehicleType || '', vehicleTypeId: d.vehicleTypeId || null, vehicleIconType: d.vehicleIconType || '',
        vehicleMake: d.vehicleMake || '', vehicleModel: d.vehicleModel || '', vehicleYear: d.vehicleYear || '', vehicleNumber: d.vehicleNumber || '', vehicleColor: d.vehicleColor || '',
        registerFor: d.registerFor || 'taxi', serviceCategories: d.serviceCategories || [], driverClass: d.driverClass || '', serviceIntents: d.serviceIntents || [], workMode: d.workMode || 'all',
        city: d.city || '', service_location_id: d.service_location_id || null, zoneId: d.zoneId || null,
        approve: status === STATUS.APPROVED, status, rejectionReason: status === STATUS.REJECTED ? d.rejectionReason || '' : '', suspensionReason: status === STATUS.SUSPENDED ? d.suspensionReason || '' : '',
        rating: d.ratingCount > 0 ? d.rating : 0, ratingCount: d.ratingCount || 0,
        isOnline: Boolean(d.isOnline), isOnRide: Boolean(d.isOnRide),
        wallet: { balance: Number(d.wallet?.balance || 0), cashLimit: Number(d.wallet?.cashLimit ?? 500), isBlocked: Boolean(d.wallet?.isBlocked) },
        documents: documentsView(d.documents), emergencyContacts: (d.emergencyContacts || []).map((c) => ({ _id: c._id, id: String(c._id), name: c.name, phone: c.phone, source: c.source })),
        deletionRequest: { status: d.deletionRequest?.status || 'none', reason: d.deletionRequest?.reason || '' },
        createdAt: d.createdAt, updatedAt: d.updatedAt,
    };
};

/** The small record handed back with a token (what the app needs to route the next screen). */
export const sessionDriverView = (d) => {
    const status = canonicalStatus(d);
    return { id: String(d._id), name: d.name, phone: d.phone, email: d.email || '', gender: d.gender || '', vehicleType: d.vehicleType || '', registerFor: d.registerFor || 'taxi', vehicleNumber: d.vehicleNumber || '', vehicleColor: d.vehicleColor || '', city: d.city || '', approve: status === STATUS.APPROVED, status, rating: d.rating || 0, isOnline: Boolean(d.isOnline), isOnRide: Boolean(d.isOnRide) };
};

/** One row of the admin list: no documents, no ID numbers, no file links. */
export const adminListItem = (d, locationNames = new Map()) => {
    const status = canonicalStatus(d);
    const locName = d.service_location_id ? locationNames.get(String(d.service_location_id)) : '';
    return {
        _id: d._id, id: String(d._id), name: d.name || '', phone: d.phone || '', mobile: d.phone || '', email: d.email || '',
        owner_id: d.owner_id || null, service_location_id: d.service_location_id || null, city: d.city || '', service_location_name: locName || d.city || '',
        transport_type: d.registerFor || d.vehicleType || '', register_for: d.registerFor || '', vehicle_type: d.vehicleType || '', vehicle_type_id: d.vehicleTypeId || null,
        vehicle_number: d.vehicleNumber || '', vehicle_color: d.vehicleColor || '', driverClass: d.driverClass || '',
        rating: d.ratingCount > 0 ? d.rating : 0, rating_count: d.ratingCount || 0, isOnline: Boolean(d.isOnline), isOnRide: Boolean(d.isOnRide),
        approve: status === STATUS.APPROVED, status, active: status === STATUS.APPROVED, rejectionReason: d.rejectionReason || '', suspensionReason: d.suspensionReason || '',
        documents_summary: documentsSummary(d.documents), deletionRequest: { status: d.deletionRequest?.status || 'none' },
        createdAt: d.createdAt, updatedAt: d.updatedAt,
    };
};

export const documentsSummary = (docs) => {
    const list = Object.values(docs || {});
    return { total: list.length, approved: list.filter((x) => x?.status === 'approved').length, rejected: list.filter((x) => x?.status === 'rejected').length, pending: list.filter((x) => x && x.status !== 'approved' && x.status !== 'rejected').length };
};

/** The admin's full view of one driver: ID numbers in full, documents as short-lived private links. */
export const adminDetail = (d, { locationName = '' } = {}) => ({
    ...adminListItem(d, new Map(locationName && d.service_location_id ? [[String(d.service_location_id), locationName]] : [])),
    gender: d.gender || '', country: d.country || null, profile_picture: d.profile_picture || d.profileImage || '',
    vehicle_make: d.vehicleMake || '', vehicle_model: d.vehicleModel || '', vehicle_year: d.vehicleYear || '', vehicleIconType: d.vehicleIconType || '', vehicleImage: d.vehicleImage || '',
    service_categories: d.serviceCategories || [], serviceIntents: d.serviceIntents || [], workMode: d.workMode || 'all',
    documents: documentsView(d.documents), onboarding: d.onboarding || {}, emergencyContacts: d.emergencyContacts || [],
    statusHistory: (d.statusHistory || []).slice(-50), reviewedAt: d.reviewedAt || null,
    deletedAt: d.deletedAt || null, deletion_reason: d.deletion_reason || '', deletionRequest: d.deletionRequest || { status: 'none' },
    wallet: { balance: Number(d.wallet?.balance || 0), cash_limit: Number(d.wallet?.cashLimit ?? 500), is_blocked: Boolean(d.wallet?.isBlocked) },
    location: pointOf(d), lastLocationAt: d.lastLocationAt || null,
});
