import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need } from '../../../../core/identity/adminGuard.js';
import { can } from '../../../../core/identity/permissions.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { mapSettings } from '../../../../core/settings/mapSettings.js';
import { ThirdPartySetting } from '../../../../core/settings/thirdParty.model.js';
import { saveFirebaseServiceAccount, clearFirebaseServiceAccount, describeFirebaseServiceAccount } from '../../../../core/settings/firebaseAccount.js';
import { ok, parse } from './settings.kit.js';
import { categoryOf } from './settings.schemas.js';

/**
 * Admin routes of the Taxi settings pages (all behind admin sign-in; mounted in settings.mounts.js).
 *
 *   /admin/general-settings/:category   GET / PATCH   general, customize, transport-ride, bid-ride, wallet, tip
 *   /admin/integration-settings/map     GET / PATCH   Google Maps keys (reuses core/settings/mapSettings)
 *   /admin/integration-settings/firebase GET / PATCH  Firebase web config + service account (service account is write-only)
 *   /admin/upload-image                 POST          one inline image -> a stored file URL
 *
 * Permissions: wallet and tip are `taxi_finance`; everything else here is `taxi_settings`. Credentials (a map server
 * key, the Firebase service account) can only be changed by a platform or taxi super admin, and are never sent back
 * whole: the server key is masked, the service account is returned without its private key.
 */
const isPlainObject = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** Only a platform or taxi super admin may change credentials. */
const needTaxiOwner = (req, _res, next) => (['platform_superadmin', 'taxi_superadmin'].includes(req.admin?.adminLevel)
    ? next()
    : next(ApiError.forbidden('Only a super admin can change credentials')));

export const createGeneralSettingsRouter = ({ service }) => {
    const r = express.Router();
    const gate = (action) => (req, res, next) => {
        const cat = categoryOf(req.params.category);
        if (!cat) return next(ApiError.notFound('Unknown settings category'));
        return need(cat.resource, action)(req, res, next);
    };

    r.get('/:category', gate('read'), asyncHandler(async (req, res) => {
        ok(res, { settings: await service.readCategory(req.params.category) });
    }));

    // The panel sends { settings: {...} }; a bare object is accepted too (the old API did).
    r.patch('/:category', gate('write'), asyncHandler(async (req, res) => {
        const body = isPlainObject(req.body) ? req.body : {};
        if (body.settings !== undefined && !isPlainObject(body.settings)) throw ApiError.badRequest('settings must be an object');
        const input = isPlainObject(body.settings) ? body.settings : body;
        const result = await service.writeCategory(req.params.category, input);
        await recordAudit(req, `taxi.settings.${req.params.category}_update`, {
            entity: 'taxi_settings', entityId: req.params.category, before: result.before, after: result.after,
            meta: { fields: result.changed, ignored: result.ignored },
        });
        ok(res, { settings: result.settings, ...(result.ignored.length ? { ignoredKeys: result.ignored } : {}) }, 'Saved');
    }));
    return r;
};

// ---------------------------------------------------------------------------------------------- integrations
const text = (max) => z.string().trim().max(max);
const mapBody = z.object({
    google_map_key_for_web_apps: text(200).optional(),
    google_map_key_for_distance_matrix: text(200).optional(),
    map_type: z.string().trim().max(30).regex(/^[a-z0-9_-]*$/i, 'must be a map style id').optional(),
});

const mapView = async () => {
    const s = await mapSettings.getMapApiSettings();
    return {
        google_map_key_for_web_apps: s.google_map_key_for_web_apps,
        google_map_key_for_distance_matrix: s.google_map_key_for_distance_matrix, // masked
        hasServerKey: s.hasServerKey,
        map_type: s.map_type || '',
        source: s.source,
    };
};

const FIREBASE_FIELDS = ['firebase_database_url', 'firebase_api_key', 'firebase_auth_domain', 'firebase_project_id', 'firebase_storage_bucket', 'firebase_messaging_sender_id', 'firebase_app_id', 'firebase_vapid_key'];
const firebaseBody = z.object({
    ...Object.fromEntries(FIREBASE_FIELDS.map((k) => [k, text(300).optional()])),
    firebase_database_url: text(300).refine((s) => s === '' || /^https:\/\/[^\s]+$/i.test(s), 'must be an https:// link').optional(),
    firebase_json_name: text(160).optional(),
    firebase_service_account: z.string().max(30_000).optional(),
    remove_service_account: z.boolean().optional(),
});

/** True when the panel sent a real key (not the redacted copy it was shown, which has no private key and must not overwrite the saved one). Throws 400 for junk. */
const carriesNewKey = (raw) => {
    let a;
    try { a = JSON.parse(raw); } catch { throw ApiError.badRequest('The service account is not valid JSON'); }
    return Boolean(a && typeof a === 'object' && a.private_key);
};

/**
 * The service account lives in the PLATFORM profile (core/settings/firebaseAccount.js), one for the whole platform, because that is
 * what the push transport reads. A service account saved by an earlier build in this panel's own collection is moved over the first
 * time the settings are read or changed (idempotent, and the plain copy is removed).
 */
const adoptLegacyServiceAccount = async (doc) => {
    const legacy = doc?.firebase?.firebase_service_account;
    if (!legacy || await describeFirebaseServiceAccount()) return doc;
    try { await saveFirebaseServiceAccount(legacy); } catch { return doc; } // junk stays where it is; the panel shows "no service account"
    return ThirdPartySetting.findOneAndUpdate({ scope: 'default' }, { $unset: { 'firebase.firebase_service_account': '' } }, { new: true }).lean();
};

const firebaseView = (doc, sa) => {
    const f = doc?.firebase || {};
    return {
        ...Object.fromEntries(FIREBASE_FIELDS.map((k) => [k, f[k] || ''])),
        firebase_json_name: f.firebase_json_name || '',
        firebase_service_account: sa ? JSON.stringify(sa) : '',
        hasServiceAccount: Boolean(sa),
    };
};

export const createIntegrationSettingsRouter = () => {
    const r = express.Router();

    r.get('/map', need('taxi_settings'), asyncHandler(async (_req, res) => ok(res, { settings: await mapView() })));
    r.patch('/map', need('taxi_settings', 'write'), needTaxiOwner, asyncHandler(async (req, res) => {
        const b = parse(mapBody, isPlainObject(req.body?.settings) ? req.body.settings : req.body);
        await mapSettings.saveGoogleMapsApiKey(b.google_map_key_for_web_apps, { distanceMatrixKey: b.google_map_key_for_distance_matrix, mapType: b.map_type });
        await recordAudit(req, 'taxi.settings.map_update', { entity: 'taxi_settings', entityId: 'map', meta: { fields: Object.keys(b) } });
        ok(res, { settings: await mapView() }, 'Saved');
    }));

    r.get('/firebase', need('taxi_settings'), asyncHandler(async (_req, res) => {
        const doc = await adoptLegacyServiceAccount(await ThirdPartySetting.findOne({ scope: 'default' }).lean());
        ok(res, { settings: firebaseView(doc, await describeFirebaseServiceAccount()) });
    }));
    r.patch('/firebase', need('taxi_settings', 'write'), needTaxiOwner, asyncHandler(async (req, res) => {
        const b = parse(firebaseBody, isPlainObject(req.body?.settings) ? req.body.settings : req.body);
        const set = {};
        for (const k of [...FIREBASE_FIELDS, 'firebase_json_name']) if (b[k] !== undefined) set[`firebase.${k}`] = b[k];
        const changed = Object.keys(set).map((k) => k.replace('firebase.', ''));
        let touchedAccount = false;
        if (b.remove_service_account) {
            await clearFirebaseServiceAccount();
            touchedAccount = true; changed.push('firebase_service_account');
        } else if (b.firebase_service_account && carriesNewKey(b.firebase_service_account)) {
            await saveFirebaseServiceAccount(b.firebase_service_account); // validates; a bad key is a 400 and nothing is stored
            touchedAccount = true; changed.push('firebase_service_account');
        }
        if (!changed.length) throw ApiError.badRequest('Nothing to update');
        // A copy left in this panel's own collection (older build) is removed whenever the account is replaced or removed.
        const update = { ...(Object.keys(set).length ? { $set: set } : {}), ...(touchedAccount ? { $unset: { 'firebase.firebase_service_account': '' } } : {}) };
        const doc = Object.keys(update).length
            ? await ThirdPartySetting.findOneAndUpdate({ scope: 'default' }, update, { upsert: true, new: true, setDefaultsOnInsert: false }).lean()
            : await ThirdPartySetting.findOne({ scope: 'default' }).lean();
        await recordAudit(req, 'taxi.settings.firebase_update', { entity: 'taxi_settings', entityId: 'firebase', meta: { fields: changed } });
        const adopted = await adoptLegacyServiceAccount(doc);
        ok(res, { settings: firebaseView(adopted, await describeFirebaseServiceAccount()) }, 'Saved');
    }));
    return r;
};

// ---------------------------------------------------------------------------------------------- one inline image
export const createUploadImageRouter = ({ service }) => {
    const r = express.Router();
    r.post('/', (req, res, next) => (['taxi_cms', 'taxi_settings', 'taxi_pricing', 'taxi_fleet'].some((x) => can(req.admin, x, 'write')) ? next() : next(ApiError.forbidden('You do not have write access to upload images'))), asyncHandler(async (req, res) => {
        const image = req.body?.image;
        if (typeof image !== 'string' || !image.startsWith('data:image/')) throw ApiError.badRequest('image must be an inline PNG, JPG, WebP or GIF image');
        const folder = typeof req.body?.folder === 'string' && /^[a-z0-9_-]{1,40}$/i.test(req.body.folder) ? req.body.folder : 'taxi';
        const url = await service.inlineToUrl(image, folder);
        ok(res, { url }, 'Image uploaded successfully', 201);
    }));
    return r;
};
