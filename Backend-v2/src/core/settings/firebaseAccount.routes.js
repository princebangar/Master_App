import { asyncHandler } from '../../platform/http/asyncHandler.js';
import { need, needSuper } from '../identity/adminGuard.js';
import { recordAudit } from '../audit/audit.js';
import { loadServiceAccount } from '../notifications/fcm.js';
import { credentials } from './credentials.js';
import { saveFirebaseServiceAccount, clearFirebaseServiceAccount, describeFirebaseServiceAccount } from './firebaseAccount.js';

/**
 * Master > Platform settings > Payments & messages > Push notifications: the one Firebase service account for the whole platform.
 * It used to be editable only in the Taxi panel, which is gone when Taxi is switched off.
 *
 *   GET    /profile/firebase   what is saved here and what push really uses (the saved one, else the server's .env file)
 *   PUT    /profile/firebase   { serviceAccount: "<the JSON text>" }  validates and saves (super admin)
 *   DELETE /profile/firebase   removes the saved one; push falls back to the .env file (super admin)
 *
 * Never returns or logs the private key: only the project id and the client email.
 */
const whoIs = (a) => (a?.project_id ? { project_id: String(a.project_id), client_email: String(a.client_email || '') } : null);

export const firebaseAccountView = async () => {
    const saved = whoIs(await describeFirebaseServiceAccount());
    if (saved) return { saved, inUse: { source: 'master', ...saved } };
    let fromEnv = null;
    try { fromEnv = whoIs(loadServiceAccount(process.env)); } catch { /* a broken .env value reads as none */ }
    return { saved: null, inUse: fromEnv ? { source: 'env', ...fromEnv } : { source: 'none' } };
};

export const addFirebaseAccountRoutes = (r, { ok }) => {
    r.get('/profile/firebase', need('settings'), asyncHandler(async (_req, res) => ok(res, await firebaseAccountView())));

    r.put('/profile/firebase', need('settings', 'write'), needSuper, asyncHandler(async (req, res) => {
        await saveFirebaseServiceAccount(req.body?.serviceAccount); // the JSON text or object; a bad value is a 400 and nothing is stored
        await recordAudit(req, 'settings.firebase_service_account', { entity: 'settings', entityId: 'platform-profile', meta: { action: 'saved' } });
        ok(res, await firebaseAccountView(), 'Saved. Push notifications use this account from now on.');
    }));

    r.delete('/profile/firebase', need('settings', 'write'), needSuper, asyncHandler(async (req, res) => {
        await clearFirebaseServiceAccount();
        credentials.invalidateCache();
        await recordAudit(req, 'settings.firebase_service_account', { entity: 'settings', entityId: 'platform-profile', meta: { action: 'removed' } });
        ok(res, await firebaseAccountView(), 'Removed. Push notifications now use the server\'s configuration file.');
    }));
};
