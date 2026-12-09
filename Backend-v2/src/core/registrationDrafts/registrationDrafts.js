import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { ApiError } from '../../platform/errors/ApiError.js';
import { config as defaultConfig } from '../../platform/config/env.js';
import { fileStorage } from '../files/storage.js';
import { normalizePhone } from '../otp/otp.js';

/**
 * A half-filled sign-up form kept on the SERVER, so a partner who closes (or uninstalls) the app and signs in again with the same number lands on
 * the step they had reached, with what they had typed and the photos they had added.
 *
 *   - One draft per (app, phone). It is saved on every "Next", and gone when the sign-up is submitted, discarded, or 30 days after the last save.
 *   - The phone is NEVER taken from a request: it is inside a short-lived `draftToken` that the sign-in code step hands out (see signDraftToken),
 *     so nobody can read or write the draft of a number they have not verified.
 *   - Only the fields named in APPS are kept (anything else is dropped), each as short text, so a draft cannot be used to store arbitrary data.
 *   - Photos are uploaded as soon as they are picked. A public picture (a face photo) is kept as its link, a private document as its storage key:
 *     exactly what the sign-up endpoint already accepts back as a reference, so submitting the form sends these values and uploads nothing again.
 */
const TTL_DAYS = 30;
const TOKEN_TTL = '6h';
const MAX_TEXT = 500;

// 'str' short text, 'bool' yes/no, 'num' a number (a map pin), 'strs' a short list of words, 'ids' a longer list (chosen services), { ... } a nested block of text fields.
const BANK = { accountHolderName: 'str', bankName: 'str', accountNumber: 'str', accountNumber2: 'str', ifscCode: 'str', upiId: 'str' };

const PARTNER = {
    restaurantName: 'str', description: 'str', ownerName: 'str', ownerEmail: 'str', primaryContactNumber: 'str', referralCode: 'str',
    panNumber: 'str', nameOnPan: 'str', gstRegistered: 'bool', gstNumber: 'str', fssaiNumber: 'str', fssaiExpiry: 'str',
    bankName: 'str', accountHolderName: 'str', accountNumber: 'str', confirmAccount: 'str', ifscCode: 'str', accountType: 'str', upiId: 'str',
};
const MAX_FILES = 30;
// A document from the admin's list: its photo `doc_<key>`, and its number / expiry typed as `doc_<key>_number` / `doc_<key>_expiry`.
const DOC_FILE = /^doc_[A-Za-z0-9_-]{1,40}$/;
const DOC_TEXT = /^doc_[a-z0-9_]{1,40}_(number|expiry)$/;
const MAX_DOC_TEXTS = 40;

export const DRAFT_APPS = Object.freeze({
    rider: {
        fields: {
            name: 'str', email: 'str', dob: 'str', gender: 'str', state: 'str', city: 'str', address: 'str', emergencyName: 'str', emergencyPhone: 'str',
            deliveryType: 'str', vehicleType: 'str', vehicleNumber: 'str', vehicleName: 'str', vehicleColor: 'str',
            drivingLicenseNumber: 'str', licenceExpiry: 'str', aadharNumber: 'str', ref: 'str', acceptTerms: 'bool', acceptBackground: 'bool',
            taxiServices: 'strs', services: 'strs', bank: BANK,
        },
        publicFiles: ['profilePhoto'],
        privateFiles: ['aadharPhoto', 'drivingLicensePhoto', 'rcPhoto', 'vehicleFrontPhoto', 'vehicleBackPhoto'],
    },
    // Restaurant partner sign-up (RestuarntApk, PartnerRegisterForm).
    restaurant: {
        fields: PARTNER,
        publicFiles: ['profileImage'],
        privateFiles: ['panImage', 'gstImage', 'fssaiImage'],
        privatePattern: DOC_FILE, // the documents the admin added (core/partners/partnerDocuments.js)
        textPattern: DOC_TEXT,
    },
    // Quick Commerce seller sign-up (SellerRegisterForm): the pickup address, the pin on the map, opening hours and the store photos too.
    seller: {
        fields: {
            ...PARTNER, storeType: 'str', pureVegRestaurant: 'bool', openingTime: 'str', closingTime: 'str', deliveryMinutes: 'str',
            addressLine1: 'str', area: 'str', landmark: 'str', city: 'str', state: 'str', pincode: 'str', latitude: 'num', longitude: 'num', formattedAddress: 'str',
        },
        publicFiles: ['ownerImage', 'profileImage', 'coverImage', 'storeFrontImage', 'storeInsideImage', 'storeSignboardImage', 'gallery0', 'gallery1', 'gallery2', 'gallery3'],
        privateFiles: ['panImage', 'gstImage', 'fssaiImage'],
        privatePattern: DOC_FILE,
        textPattern: DOC_TEXT,
    },
    // Home-services worker sign-up (WorkerRegisterScreen). Which documents exist is the admin's setting, so any `doc_<key>` is a private file.
    worker: {
        fields: { name: 'str', email: 'str', address: 'str', city: 'str', acceptTerms: 'bool', serviceIds: 'ids', bank: { holderName: 'str', accountNumber: 'str', confirmAccount: 'str', ifsc: 'str', upiId: 'str' } },
        publicFiles: ['profilePhoto'],
        privateFiles: [],
        privatePattern: DOC_FILE,
    },
});

const isPrivateField = (s, field) => s.privateFiles.includes(field) || Boolean(s.privatePattern && s.privatePattern.test(field));

const IMAGES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const DOCUMENTS = [...IMAGES, 'application/pdf'];

const draftSchema = new mongoose.Schema(
    {
        app: { type: String, required: true },
        phone: { type: String, required: true },
        step: { type: Number, default: 0 },
        data: { type: mongoose.Schema.Types.Mixed, default: {} },
        files: { type: mongoose.Schema.Types.Mixed, default: {} }, // { field: link (public) | storage key (private) }
        expiresAt: { type: Date, required: true },
    },
    { collection: 'registration_drafts', timestamps: true, minimize: false },
);
draftSchema.index({ app: 1, phone: 1 }, { unique: true });
draftSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RegistrationDraft = mongoose.models.RegistrationDraft || mongoose.model('RegistrationDraft', draftSchema);

const secret = (config) => `${config.auth?.accessSecret || config.auth?.refreshSecret}:registration-draft`;

/** Handed out by the code step for a number that has no account yet. Opens only that number's draft for that app. */
export const signDraftToken = (app, phone10, config = defaultConfig) => jwt.sign({ purpose: 'registration_draft', app, phone: String(phone10) }, secret(config), { expiresIn: TOKEN_TTL });

export const readDraftToken = (token, app, config = defaultConfig) => {
    try {
        const d = jwt.verify(String(token || ''), secret(config));
        if (d?.purpose !== 'registration_draft' || d.app !== app || !normalizePhone(d.phone)) throw new Error('wrong token');
        return normalizePhone(d.phone);
    } catch {
        throw ApiError.unauthorized('Your session has expired. Verify your phone number again.');
    }
};

const text = (v) => (typeof v === 'string' ? v.trim().slice(0, MAX_TEXT) : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');

/** Keeps only what `spec` names, in the shape it names. */
const clean = (value, spec) => {
    const out = {};
    const src = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    for (const [key, kind] of Object.entries(spec)) {
        if (!(key in src)) continue;
        const v = src[key];
        if (kind === 'str') out[key] = text(v);
        else if (kind === 'bool') out[key] = v === true || v === 'true';
        else if (kind === 'num') { const n = typeof v === 'string' && v.trim() ? Number(v) : v; out[key] = typeof n === 'number' && Number.isFinite(n) ? n : null; }
        else if (kind === 'strs') out[key] = (Array.isArray(v) ? v : []).map(text).filter(Boolean).slice(0, 10);
        else if (kind === 'ids') out[key] = (Array.isArray(v) ? v : []).map((x) => text(x).slice(0, 40)).filter(Boolean).slice(0, 100);
        else out[key] = clean(v, kind);
    }
    return out;
};

/** The typed number / expiry of the admin's documents (any key, a bounded count). */
const docTexts = (data, s) => {
    if (!s.textPattern || !data || typeof data !== 'object') return {};
    const keys = Object.keys(data).filter((k) => s.textPattern.test(k) && !(k in s.fields)).slice(0, MAX_DOC_TEXTS);
    return Object.fromEntries(keys.map((k) => [k, text(data[k]).slice(0, 60)]));
};

export const createRegistrationDrafts = ({ Model = RegistrationDraft, storage = fileStorage, now = Date.now } = {}) => {
    const spec = (app) => {
        const s = DRAFT_APPS[app];
        if (!s) throw ApiError.notFound('Unknown sign-up form');
        return s;
    };
    const expiry = () => new Date(now() + TTL_DAYS * 24 * 3600_000);
    const show = (row) => {
        const files = {};
        for (const [field, ref] of Object.entries(row.files || {})) {
            if (typeof ref !== 'string' || !ref) continue;
            files[field] = { ref, url: ref.startsWith('private/') ? storage.signedUrl(ref) : ref };
        }
        return { step: row.step || 0, data: row.data || {}, files, updatedAt: row.updatedAt };
    };

    const get = async (app, phone) => {
        spec(app);
        const row = await Model.findOne({ app, phone, expiresAt: { $gt: new Date(now()) } }).lean();
        return row ? show(row) : null;
    };

    /** Replaces the typed values and the step. Photos are untouched (they have their own call). */
    const save = async (app, phone, { step, data } = {}) => {
        const s = spec(app);
        const n = Number(step);
        const row = await Model.findOneAndUpdate(
            { app, phone },
            { $set: { step: Number.isInteger(n) && n >= 0 && n <= 9 ? n : 0, data: { ...clean(data, s.fields), ...docTexts(data, s) }, expiresAt: expiry() }, $setOnInsert: { files: {} } },
            { new: true, upsert: true, lean: true },
        );
        return show(row);
    };

    /** Stores one photo for `field` (replacing the one before it) and returns { ref, url }. */
    const attachFile = async (app, phone, field, file) => {
        const s = spec(app);
        const isPublic = s.publicFiles.includes(field);
        if (!isPublic && !isPrivateField(s, field)) throw ApiError.badRequest('That photo is not part of this form.');
        if (!file?.buffer) throw ApiError.badRequest('A file is required');
        const have = await Model.findOne({ app, phone }).select('files').lean();
        if (!(field in (have?.files || {})) && Object.keys(have?.files || {}).length >= MAX_FILES) throw ApiError.badRequest('Too many photos in this form.');
        const stored = await storage.put({ buffer: file.buffer, folder: isPublic ? 'registration-drafts' : 'registration-drafts-docs', visibility: isPublic ? 'public' : 'private', allow: isPublic ? IMAGES : DOCUMENTS });
        const ref = isPublic ? stored.url : stored.key;
        const before = await Model.findOneAndUpdate(
            { app, phone },
            { $set: { [`files.${field}`]: ref, expiresAt: expiry() }, $setOnInsert: { step: 0, data: {} } },
            { new: false, upsert: true, lean: true },
        );
        const old = before?.files?.[field];
        if (old && old !== ref) {
            const key = old.startsWith('private/') ? old : (/\/api\/v1\/files\/(public\/.+)$/.exec(old) || [])[1];
            if (key) await storage.remove(key).catch(() => {});
        }
        return { ref, url: isPublic ? ref : storage.signedUrl(ref) };
    };

    /** The rider removed one photo from the form. */
    const removeFile = async (app, phone, field) => {
        const s = spec(app);
        if (!s.publicFiles.includes(field) && !isPrivateField(s, field)) throw ApiError.badRequest('That photo is not part of this form.');
        const row = await Model.findOneAndUpdate({ app, phone }, { $unset: { [`files.${field}`]: '' } }, { new: false, lean: true });
        const old = row?.files?.[field];
        const key = typeof old === 'string' ? (old.startsWith('private/') ? old : (/\/api\/v1\/files\/(public\/.+)$/.exec(old) || [])[1]) : null;
        if (key) await storage.remove(key).catch(() => {});
        return { removed: Boolean(old) };
    };

    /** The sign-up was sent (keep the files, the real record uses them) or the person started over (`removeFiles`). */
    const clear = async (app, phone, { removeFiles = false } = {}) => {
        spec(app);
        const row = await Model.findOneAndDelete({ app, phone }).lean();
        if (removeFiles && row?.files) {
            for (const ref of Object.values(row.files)) {
                const key = typeof ref === 'string' ? (ref.startsWith('private/') ? ref : (/\/api\/v1\/files\/(public\/.+)$/.exec(ref) || [])[1]) : null;
                if (key) await storage.remove(key).catch(() => {});
            }
        }
        return { cleared: Boolean(row) };
    };

    return { get, save, attachFile, removeFile, clear };
};

export const registrationDrafts = createRegistrationDrafts();
