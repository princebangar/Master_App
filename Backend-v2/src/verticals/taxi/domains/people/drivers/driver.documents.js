import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { fileStorage, keyFromReference } from '../../../../../core/files/storage.js';

/**
 * Driver documents (licence, RC, Aadhaar...). Every file goes to the PRIVATE area of core/files; the driver row keeps only
 * the storage key, the ID number, the expiry and the review state. A client can never attach a file by address: it sends
 * the bytes (a data URL, as the app does) or re-sends the link of the file it already has.
 */
export const DOC_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]{1,39}$/;
export const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;
export const MAX_DOCUMENTS = 24;
const ALLOWED = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

const text = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');

/** The bytes inside a `data:<type>;base64,...` URL. The real type is decided later from the bytes themselves. */
export const bufferFromDataUrl = (dataUrl) => {
    const m = /^data:[\w/+.-]+;base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ''));
    if (!m) throw ApiError.badRequest('The document must be an image or PDF sent as a data URL');
    const buffer = Buffer.from(m[1].replace(/\s/g, ''), 'base64');
    if (!buffer.length || buffer.length > MAX_DOCUMENT_BYTES) throw ApiError.badRequest('The document file is empty or larger than 8 MB');
    return buffer;
};

/** '' or a calendar date (YYYY-MM-DD) in a sane range; anything else is a 400. */
export const cleanDate = (v, label = 'Date') => {
    const raw = text(v, 40);
    if (!raw) return '';
    const t = Date.parse(raw);
    const y = new Date(t).getUTCFullYear();
    if (!Number.isFinite(t) || y < 1990 || y > 2100) throw ApiError.badRequest(`${label} is not a valid date`);
    return new Date(t).toISOString().slice(0, 10);
};

export const isExpired = (expiry, at = new Date()) => {
    if (!expiry) return false;
    const t = Date.parse(expiry);
    if (!Number.isFinite(t)) return false;
    const end = new Date(t); end.setUTCHours(23, 59, 59, 999); // valid through the printed day
    return end.getTime() < at.getTime();
};

export const createDocumentStore = ({ storage = fileStorage, now = Date.now } = {}) => {
    /**
     * The document to store for `key`, given what the client sent and what is already stored (`existing`, may be null).
     *   a string / { dataUrl }                  a new file
     *   { fileKey | url | previewUrl ... }      only accepted when it is the link of the file already stored
     *   { identifyNumber, expiryDate } alone    metadata change on the stored file
     * A new file or a changed number/expiry sends the document back to review.
     */
    const build = async (key, value, existing = null) => {
        if (!DOC_KEY_RE.test(String(key))) throw ApiError.badRequest(`"${String(key).slice(0, 40)}" is not a valid document name`);
        const v = typeof value === 'string' ? { dataUrl: value } : value && typeof value === 'object' && !Array.isArray(value) ? value : null;
        if (!v) throw ApiError.badRequest(`${key} must be an object with the file`);

        const identifyNumber = text(v.identifyNumber ?? v.identify_number ?? v.documentNumber ?? v.document_number ?? existing?.identifyNumber, 60);
        const expiryDate = v.expiryDate !== undefined || v.expiry_date !== undefined ? cleanDate(v.expiryDate ?? v.expiry_date, `${key} expiry date`) : existing?.expiryDate || '';
        const fileName = text(v.fileName ?? v.originalFilename, 120) || existing?.fileName || key;

        let fileKey = existing?.fileKey || '';
        let replaced = false;
        // The panel puts the bytes it just read in secureUrl / previewUrl, the app in dataUrl: all of them mean "a new file".
        const dataUrl = [v.dataUrl, v.secureUrl, v.previewUrl, v.url].find((x) => typeof x === 'string' && x.startsWith('data:'));
        if (dataUrl) {
            const stored = await storage.put({ buffer: bufferFromDataUrl(dataUrl), folder: 'taxi-driver-docs', visibility: 'private', allow: ALLOWED });
            fileKey = stored.key;
            replaced = true;
        } else {
            const ref = [v.fileKey, v.url, v.previewUrl, v.secureUrl].find((x) => typeof x === 'string' && x && !x.startsWith('data:'));
            if (ref) {
                const refKey = keyFromReference(ref, storage);
                if (!refKey || !existing?.fileKey || refKey !== existing.fileKey) throw ApiError.badRequest(`Upload the ${key} file again`);
            } else if (!fileKey && !existing?.secureUrl) {
                throw ApiError.badRequest(`${key} needs a file`);
            }
        }

        const changed = replaced || identifyNumber !== (existing?.identifyNumber || '') || expiryDate !== (existing?.expiryDate || '');
        const doc = {
            ...(existing && !replaced ? existing : {}),
            key, fileName, fileKey, uploaded: true, uploadedAt: replaced || !existing?.uploadedAt ? new Date(now()).toISOString() : existing.uploadedAt,
            identifyNumber, expiryDate,
            ...(changed || !existing ? { status: 'pending', reviewNote: '', reviewedAt: null, reviewedBy: null } : {}),
        };
        if (replaced) { delete doc.secureUrl; delete doc.previewUrl; }
        if (replaced && existing?.fileKey && existing.fileKey !== fileKey) await storage.remove(existing.fileKey).catch(() => {});
        return doc;
    };

    /** Several documents at once, merged over `existing` (a map). Returns the new map. */
    const merge = async (existing = {}, incoming = {}, { allowedKeys = null } = {}) => {
        const entries = Object.entries(incoming || {}).filter(([, v]) => v !== null && v !== undefined && v !== '');
        const next = { ...(existing || {}) };
        for (const [key, value] of entries) {
            if (allowedKeys && !allowedKeys.has(key)) throw ApiError.badRequest(`"${key}" is not a document we ask for`);
            next[key] = await build(key, value, next[key] || null);
        }
        if (Object.keys(next).length > MAX_DOCUMENTS) throw ApiError.badRequest(`At most ${MAX_DOCUMENTS} documents can be stored`);
        return next;
    };

    return { build, merge };
};

/** A document counts as present when it has a file (ours, or an old remote one on a legacy row). */
export const hasFile = (doc) => Boolean(doc && (doc.fileKey || doc.secureUrl || doc.previewUrl));
