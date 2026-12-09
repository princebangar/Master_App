import express from 'express';
import { asyncHandler } from '../../platform/http/asyncHandler.js';
import { need } from '../identity/adminGuard.js';
import { recordAudit } from '../audit/audit.js';
import { getDocumentSettings, saveDocumentSettings, askedDocuments, legalWarnings } from './partnerDocuments.js';

const ok = (res, data, message = 'OK') => res.status(200).json({ success: true, message, data });
const forApp = (d) => ({ key: d.key, label: d.label, required: d.required, askNumber: d.askNumber, numberLabel: d.numberLabel, askExpiry: d.askExpiry, foodOnly: d.foodOnly });

/** Public: what the sign-up form asks for (GET /documents-config). No account needed. A store's food-only documents are marked, the app decides by store type. */
export const createPartnerDocumentsPublicRouter = (vertical) => {
    const r = express.Router();
    r.get('/documents-config', asyncHandler(async (_req, res) => ok(res, { documents: askedDocuments(await getDocumentSettings(vertical)).map(forApp) }, 'Documents to upload')));
    return r;
};

/** Admin: read and save the list (GET/PUT /partner-documents), with the legal warnings for switched-off PAN/GST/FSSAI. */
export const createPartnerDocumentsAdminRouter = (vertical) => {
    const r = express.Router();
    const view = (list) => ({ documents: list, warnings: legalWarnings(list) });
    r.get('/partner-documents', need('restaurants'), asyncHandler(async (_req, res) => ok(res, view(await getDocumentSettings(vertical)), 'Partner documents')));
    r.put('/partner-documents', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const before = await getDocumentSettings(vertical);
        const after = await saveDocumentSettings(vertical, req.body, { by: req.admin?.id });
        await recordAudit(req, 'partner_documents.update', { entity: 'partner_documents', entityId: vertical, before: { documents: before }, after: { documents: after } });
        return ok(res, view(after), 'Partner documents saved');
    }));
    return r;
};
