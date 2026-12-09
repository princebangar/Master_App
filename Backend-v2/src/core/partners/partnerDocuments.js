import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../platform/errors/ApiError.js';

/**
 * Which documents a restaurant (Food) or a store (Quick Commerce) partner hands over at sign-up: the admin's list, not this file.
 *
 * Three documents are built in because the rest of the system reads them (PAN for payouts, GST for tax invoices, FSSAI for food law):
 * their number, photo and expiry keep living in the old fields (panNumber, panImage, gstNumber, fssaiNumber, fssaiExpiry, ...).
 * The admin may still rename them, make them optional or switch them off. Any other document the admin adds is stored on the
 * application as `extraDocuments = [{ key, label, file, number, expiry, status, rejectionReason, uploadedAt }]`; the form sends
 * its photo as `doc_<key>`, its number as `doc_<key>_number` and its expiry as `doc_<key>_expiry`.
 *
 * One settings row per vertical in `partner_document_settings` (_id 'food' or 'qc'). No row means the defaults below.
 */
export const VERTICALS = Object.freeze(['food', 'qc']);
export const BUILTIN = Object.freeze(['pan', 'gst', 'fssai']);
export const isBuiltin = (key) => BUILTIN.includes(key);

const DEFAULTS = Object.freeze([
    { key: 'pan', label: 'PAN card', required: true, active: true, askNumber: true, numberLabel: 'PAN number', askExpiry: false, foodOnly: false },
    { key: 'gst', label: 'GST certificate', required: false, active: true, askNumber: true, numberLabel: 'GST number', askExpiry: false, foodOnly: false },
    { key: 'fssai', label: 'FSSAI licence', required: true, active: true, askNumber: true, numberLabel: 'FSSAI number', askExpiry: true, foodOnly: true },
]);
export const defaultDocuments = () => DEFAULTS.map((d) => ({ ...d }));

const rowSchema = new mongoose.Schema(
    {
        key: { type: String, required: true, trim: true, lowercase: true },
        label: { type: String, required: true, trim: true },
        required: { type: Boolean, default: false },
        active: { type: Boolean, default: true },
        askNumber: { type: Boolean, default: false },
        numberLabel: { type: String, default: '', trim: true },
        askExpiry: { type: Boolean, default: false },
        foodOnly: { type: Boolean, default: false }, // Quick Commerce: asked only of stores that sell food items
    },
    { _id: false },
);
const settingsSchema = new mongoose.Schema(
    { _id: { type: String, enum: VERTICALS }, documents: { type: [rowSchema], default: () => defaultDocuments() }, updatedBy: { type: String, default: '' } },
    { collection: 'partner_document_settings', timestamps: true },
);
export const PartnerDocumentSettings = mongoose.models.PartnerDocumentSettings || mongoose.model('PartnerDocumentSettings', settingsSchema);

const clean = (d) => ({
    key: d.key, label: d.label, required: !!d.required, active: d.active !== false,
    askNumber: !!d.askNumber, numberLabel: d.numberLabel || (d.askNumber ? `${d.label} number` : ''), askExpiry: !!d.askExpiry, foodOnly: !!d.foodOnly,
});

/** The admin's list for a vertical (every row, switched-off ones too). A built-in the admin never saw is added back, switched off is kept. */
export async function getDocumentSettings(vertical) {
    if (!VERTICALS.includes(vertical)) throw new Error(`unknown vertical ${vertical}`);
    const row = await PartnerDocumentSettings.findById(vertical).lean();
    const list = (row?.documents?.length ? row.documents : defaultDocuments()).map(clean);
    for (const d of DEFAULTS) if (!list.some((x) => x.key === d.key)) list.push({ ...d, active: false });
    return list;
}

/** What the sign-up form is told: the documents to ask for, in order. `sellsFood` false drops the food-only ones (a store that sells no food). */
export const askedDocuments = (list, { sellsFood = true } = {}) => list.filter((d) => d.active && (sellsFood || !d.foodOnly));

const keyRule = z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9_]{1,39}$/, 'Use small letters, digits and _ for the key (2-40 characters)');
const docRow = z.object({
    key: keyRule,
    label: z.string().trim().min(2).max(60),
    required: z.boolean(),
    active: z.boolean(),
    askNumber: z.boolean().optional().default(false),
    numberLabel: z.string().trim().max(60).optional().default(''),
    askExpiry: z.boolean().optional().default(false),
    foodOnly: z.boolean().optional().default(false),
}).strict();
const saveSchema = z.object({ documents: z.array(docRow).max(20) }).strict();

/** The admin saves the whole list. Keys must be unique; a built-in may be switched off but not deleted (it is kept, switched off). */
export async function saveDocumentSettings(vertical, body, { by = '' } = {}) {
    if (!VERTICALS.includes(vertical)) throw ApiError.badRequest('Unknown partner type');
    const r = saveSchema.safeParse(body || {});
    if (!r.success) throw ApiError.badRequest(r.error.issues[0]?.message || 'Check the documents list', { issues: r.error.issues });
    const rows = r.data.documents.map((d) => ({ ...d, required: d.active && d.required }));
    const keys = rows.map((d) => d.key);
    if (new Set(keys).size !== keys.length) throw ApiError.badRequest('Two documents share the same key');
    for (const b of DEFAULTS) {
        const row = rows.find((d) => d.key === b.key);
        if (!row) rows.push({ ...b, active: false, required: false });
        else if (b.key === 'pan' || b.key === 'gst') row.askNumber = true; // the PAN and GST numbers are what payouts and invoices read
    }
    await PartnerDocumentSettings.updateOne({ _id: vertical }, { $set: { documents: rows, updatedBy: String(by || '') } }, { upsert: true });
    return getDocumentSettings(vertical);
}

/** A warning the admin panel shows next to the list (switching these off has legal and tax effects). */
export const legalWarnings = (list) => {
    const off = (key) => { const d = list.find((x) => x.key === key); return !d || !d.active; };
    const out = [];
    if (off('pan')) out.push('Without PAN, payouts above the tax limit cannot be reported. Keep it unless you are sure.');
    if (off('gst')) out.push('Without GST details the partner cannot get GST tax invoices.');
    if (off('fssai')) out.push('Selling food in India needs an FSSAI licence. Switching it off is at your own legal risk.');
    return out;
};

const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const day = (v) => { if (!v) return ''; const d = new Date(v); return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10); };

/**
 * Reads the admin-added (not built-in) documents from a form. `fileOf(field, had)` turns the form's `doc_<key>` into a stored private
 * file key (or null). `current` is what the application already has, so a document not sent again is kept as it was.
 */
export async function readExtraDocuments(body, asked, fileOf, current = [], now = new Date()) {
    const out = [];
    for (const d of asked.filter((x) => !isBuiltin(x.key))) {
        const had = current.find((c) => c.key === d.key);
        // no new photo: the one on file stays, but a corrected number / expiry sent with it still counts
        const file = (await fileOf(`doc_${d.key}`, had)) || had?.file || null;
        if (!file) continue;
        // a number / expiry not sent again keeps the one on file
        const sentNumber = str(body[`doc_${d.key}_number`]).slice(0, 60);
        const number = d.askNumber ? sentNumber || had?.number || '' : '';
        const expiryRaw = d.askExpiry ? str(body[`doc_${d.key}_expiry`]) : '';
        const expiry = expiryRaw ? new Date(expiryRaw) : d.askExpiry && had?.expiry ? new Date(had.expiry) : null;
        if (expiryRaw && Number.isNaN(expiry.getTime())) throw ApiError.badRequest(`Enter a valid expiry date for ${d.label}`);
        if (expiryRaw && expiry.getTime() <= now.getTime()) throw ApiError.badRequest(`${d.label} has expired`);
        const same = had && had.file === file && (had.number || '') === number && day(had.expiry) === day(expiry);
        out.push(same ? had : { key: d.key, label: d.label, file, number, expiry: expiry || undefined, status: 'pending', rejectionReason: '', uploadedAt: now });
    }
    return out;
}

/** The first thing missing from an application, as a message, or null. `doc` is the application with its legacy fields and `extraDocuments`. */
export function missingDocument(asked, doc, now = new Date()) {
    for (const d of asked) {
        if (d.key === 'pan') {
            if (!d.required && !doc.panNumber && !doc.panImage) continue;
            if (!doc.panNumber) return `Enter the ${d.numberLabel || 'PAN number'}`;
            if (!doc.panImage) return `A photo of the ${d.label} is required`;
        } else if (d.key === 'gst') {
            if (d.required && !doc.gstRegistered) return `${d.label} is required`;
            if (doc.gstRegistered && !doc.gstNumber) return `Enter the ${d.numberLabel || 'GST number'}`;
            if (doc.gstRegistered && !doc.gstImage) return `A photo of the ${d.label} is required`;
        } else if (d.key === 'fssai') {
            if (!d.required && !doc.fssaiNumber && !doc.fssaiImage) continue;
            if (!doc.fssaiNumber) return `Enter the ${d.numberLabel || 'FSSAI number'}`;
            if (d.askExpiry !== false && !doc.fssaiExpiry) return `Enter the ${d.label} expiry date`;
            if (doc.fssaiExpiry && new Date(doc.fssaiExpiry).getTime() <= now.getTime()) return `${d.label} has expired`;
            if (!doc.fssaiImage) return `A photo of the ${d.label} is required`;
        } else if (d.required) {
            const x = (doc.extraDocuments || []).find((e) => e.key === d.key);
            if (!x?.file) return `A photo of the ${d.label} is required`;
            if (d.askNumber && !x.number) return `Enter the ${d.numberLabel || `${d.label} number`}`;
            if (d.askExpiry && !x.expiry) return `Enter the ${d.label} expiry date`;
        }
    }
    return null;
}

/** What the admin review and the partner see of the admin-added documents. `link(file)` makes a short-lived link to the private photo. */
export const extraDocumentsView = (docs, link = (f) => f) => (docs || []).map((d) => ({
    key: d.key, label: d.label, number: d.number || '', expiry: d.expiry ? day(d.expiry) : '', status: d.status || 'pending',
    rejectionReason: d.status === 'rejected' ? d.rejectionReason || '' : '', image: d.file ? link(d.file) : '', uploadedAt: d.uploadedAt || null,
}));

// ------------------------------------------------------------------------------------------------ the admin's check of each added document
// Like PAN/GST/FSSAI (core/partners/documentChecks.js), each added document of an application not approved yet is approved or turned down
// on its own, with its own reason. Its verdict lives on the document itself (`status`, `rejectionReason`).

/** The added documents the admin turned down. */
export const rejectedExtras = (docs) => (docs || []).filter((d) => d.status === 'rejected');

/** One line per turned-down added document ("Shop licence: photo is blurry"). */
export const extrasReasonSummary = (docs) => rejectedExtras(docs).map((d) => `${d.label}: ${d.rejectionReason || 'not approved'}`).join('; ');

/** `docs` with one document's verdict. Throws when the application has no such document. */
export function judgeExtra(docs, key, verdict, reason = '', { at = new Date(), by } = {}) {
    const list = (docs || []).map((d) => ({ ...d }));
    const d = list.find((x) => x.key === key);
    if (!d) throw ApiError.notFound('This application has no such document');
    Object.assign(d, { status: verdict === 'approve' ? 'approved' : 'rejected', rejectionReason: verdict === 'approve' ? '' : reason, reviewedAt: at, ...(by ? { reviewedBy: by } : {}) });
    return list;
}

/** Every added document approved (when the admin approves the application as a whole). */
export const approveExtras = (docs, { at = new Date(), by } = {}) => (docs || []).map((d) => ({ ...d, status: 'approved', rejectionReason: '', reviewedAt: at, ...(by ? { reviewedBy: by } : {}) }));

/**
 * What a turned-down applicant has to send again: the rejected PAN/GST/FSSAI groups and the rejected added documents. When the admin named
 * nothing (the application was turned down as a whole), everything is open to change and nothing is forced (`explicit` false).
 */
export function whatToFix(rejectedGroupList, docs, allGroups) {
    const extras = rejectedExtras(docs).map((d) => d.key);
    if (rejectedGroupList.length || extras.length) return { groups: rejectedGroupList, extras, explicit: true };
    return { groups: [...allGroups], extras: (docs || []).map((d) => d.key), explicit: false };
}

/** Required added documents on the admin's list that an application never sent (the admin added them after it applied). */
export const missingExtras = (asked, docs) => asked.filter((d) => !isBuiltin(d.key) && d.required && !(docs || []).some((x) => x.key === d.key && x.file)).map((d) => d.key);

/** The added documents a turned-down applicant must send: the rejected ones plus any required one never sent. */
export const extrasToSend = (fix, asked, docs) => [...new Set([...(fix.explicit ? fix.extras : []), ...missingExtras(asked, docs)])];
