import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../platform/http/asyncHandler.js';
import { ApiError } from '../../platform/errors/ApiError.js';
import { recordAudit } from '../audit/audit.js';
import { encrypt, decrypt, hasEncryptionKey } from '../envSettings/encryption.js';

/**
 * Developer panel > Mobile App Keys (mounted inside /developer, so only a developer session gets here): the signing
 * passwords and other keys of the three Android apps. The .jks files themselves are in the repository (keystores/).
 *
 *   GET  /developer/apps                 each app with its saved values
 *   PUT  /developer/apps/:app            { fields: { key: value }, custom: [{ label, value }] }
 *   GET  /developer/apps/:app/history    values that were replaced or removed, newest first
 *
 * Every value is stored encrypted with ENCRYPTION_KEY. A replaced or removed value moves to the history and is never
 * deleted. The audit log records which values changed, never the values.
 */
export const APPS = [
    { id: 'user', name: 'User app', packageName: 'in.aodo.user', keystore: 'aodo-user-upload.jks', prefix: 'AODO_USER' },
    { id: 'driver', name: 'Driver app', packageName: 'in.aodo.driver', keystore: 'aodo-driver-upload.jks', prefix: 'AODO_DRIVER' },
    { id: 'partner', name: 'Partner app', packageName: 'in.aodo.partner', keystore: 'aodo-partner-upload.jks', prefix: 'AODO_PARTNER' },
];

const schema = new mongoose.Schema(
    {
        _id: String, // user | driver | partner
        fields: { type: mongoose.Schema.Types.Mixed, default: {} }, // { key: encrypted }
        custom: { type: [{ _id: false, label: String, value: String }], default: [] },
        history: { type: [{ _id: false, label: String, value: String, at: Date, by: String }], default: [] },
        updatedBy: { type: String, default: '' },
    },
    { collection: 'app_vault', timestamps: true, minimize: false, versionKey: false },
);
export const AppVault = mongoose.models.AppVault || mongoose.model('AppVault', schema);

const text = (max) => z.string().trim().max(max);
const fieldsShape = {
    storePassword: text(500),
    keyAlias: text(200),
    keyPassword: text(500),
    sha1: text(200),
    sha256: text(200),
    mapsApiKey: text(500),
    googleServicesJson: text(50000),
    notes: text(5000),
};
const FIELD_KEYS = Object.keys(fieldsShape);
const body = z.object({
    fields: z.object(fieldsShape).partial().strict().optional(),
    custom: z.array(z.object({ label: text(80).min(1), value: text(5000).min(1) }).strict()).max(40).optional(),
}).strict();

const ok = (res, data = null, message = 'OK') => res.status(200).json({ success: true, message, data });
const noStore = (res) => res.set('Cache-Control', 'no-store');

const appOf = (id) => {
    const app = APPS.find((a) => a.id === id);
    if (!app) throw ApiError.notFound('No such app');
    return app;
};

const parse = (input) => {
    const r = body.safeParse(input ?? {});
    if (!r.success) {
        const issue = r.error.issues[0];
        throw ApiError.badRequest(`${issue.path.length ? `${issue.path.join('.')}: ` : ''}${issue.message}`);
    }
    const { fields = {}, custom } = r.data;
    if (fields.googleServicesJson) {
        let json = null;
        try { json = JSON.parse(fields.googleServicesJson); } catch { /* reported below */ }
        if (!json?.project_info) throw ApiError.badRequest('That is not a google-services.json file');
    }
    if (custom && new Set(custom.map((c) => c.label.toLowerCase())).size !== custom.length) throw ApiError.badRequest('Two extra keys have the same name');
    return { fields, custom };
};

/** What the page shows. A value that cannot be decrypted is named in `unreadable`, never shown as empty without saying so. */
const view = (app, doc) => {
    const unreadable = [];
    const read = (label, stored) => {
        if (!stored) return '';
        const value = decrypt(stored);
        if (value === null) unreadable.push(label);
        return value ?? '';
    };
    return {
        ...app,
        fields: Object.fromEntries(FIELD_KEYS.map((k) => [k, read(k, doc?.fields?.[k])])),
        custom: (doc?.custom || []).map((c) => ({ label: c.label, value: read(c.label, c.value) })),
        unreadable,
        historyCount: doc?.history?.length || 0,
        updatedAt: doc?.updatedAt || null,
    };
};

const save = async (id, { fields, custom }, by) => {
    const doc = await AppVault.findById(id).lean();
    const at = new Date();
    const set = {};
    const unset = {};
    const old = [];
    const changed = [];
    const same = (stored, value) => Boolean(stored) && decrypt(stored) === value;

    for (const [key, value] of Object.entries(fields)) {
        const stored = doc?.fields?.[key];
        // An unreadable value arrives back as empty: leave it where it is.
        if (value ? same(stored, value) : !stored || decrypt(stored) === null) continue;
        if (value) set[`fields.${key}`] = encrypt(value);
        else unset[`fields.${key}`] = 1;
        if (stored) old.push({ label: key, value: stored, at, by });
        changed.push(key);
    }

    if (custom) {
        const before = new Map((doc?.custom || []).map((c) => [c.label, c.value]));
        const next = custom.map((c) => ({ label: c.label, value: same(before.get(c.label), c.value) ? before.get(c.label) : encrypt(c.value) }));
        const after = new Map(next.map((c) => [c.label, c.value]));
        // An unreadable extra key is not on the page to be sent back, so it is kept as it is.
        for (const [label, stored] of before) {
            if (!after.has(label) && decrypt(stored) === null) next.push({ label, value: stored });
        }
        const kept = new Map(next.map((c) => [c.label, c.value]));
        const gone = [...before].filter(([label, stored]) => kept.get(label) !== stored);
        const added = next.filter((c) => before.get(c.label) !== c.value);
        if (gone.length || added.length) {
            set.custom = next;
            old.push(...gone.map(([label, value]) => ({ label, value, at, by })));
            changed.push(...new Set([...gone.map(([label]) => label), ...added.map((c) => c.label)]));
        }
    }

    if (!changed.length) return changed;
    await AppVault.updateOne(
        { _id: id },
        {
            $set: { ...set, updatedBy: by },
            ...(Object.keys(unset).length ? { $unset: unset } : {}),
            ...(old.length ? { $push: { history: { $each: old } } } : {}),
        },
        { upsert: true },
    );
    return changed;
};

export const createAppVaultRouter = () => {
    const router = express.Router();

    router.get('/', asyncHandler(async (req, res) => {
        const docs = await AppVault.find({}).lean();
        await recordAudit(req, 'developer.app_keys_view', { entity: 'app_vault' });
        noStore(res);
        return ok(res, { apps: APPS.map((app) => view(app, docs.find((d) => d._id === app.id))), canSave: hasEncryptionKey() });
    }));

    router.put('/:app', asyncHandler(async (req, res) => {
        const app = appOf(req.params.app);
        const changed = await save(app.id, parse(req.body), req.admin.name || req.admin.id);
        if (changed.length) await recordAudit(req, 'developer.app_keys_update', { entity: 'app_vault', entityId: app.id, meta: { changed } });
        noStore(res);
        return ok(res, { changed, app: view(app, await AppVault.findById(app.id).lean()) }, changed.length ? 'Saved' : 'Nothing changed');
    }));

    router.get('/:app/history', asyncHandler(async (req, res) => {
        const app = appOf(req.params.app);
        const doc = await AppVault.findById(app.id).lean();
        await recordAudit(req, 'developer.app_keys_history', { entity: 'app_vault', entityId: app.id });
        noStore(res);
        const history = (doc?.history || []).map((h) => ({ label: h.label, value: decrypt(h.value), at: h.at, by: h.by })).reverse();
        return ok(res, { history });
    }));

    return router;
};
