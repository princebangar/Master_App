import express from 'express';
import { pushTokens } from '../../../../../core/notifications/push.js';
import { TaxiDriver } from './driver.model.js';
import { accountStatusOf } from './driver.shared.js';
import { createTemplates } from './driver.templates.js';
import { createDocumentStore } from './driver.documents.js';
import { createDriverLifecycle } from './driver.lifecycle.js';
import { createDriverAuth } from './driver.auth.service.js';
import { createDriverSelf } from './driver.self.service.js';
import { createDriverAdmin } from './driver.admin.service.js';
import { createDriverAuthRouter, createDriverSelfRouter } from './driver.self.routes.js';
import { createDriversAdminRouter, createNeededDocumentsRouter, createDriverRatingsRouter } from './driver.admin.routes.js';

/**
 * Taxi drivers (Slice 2A): sign-in/onboarding/profile for the driver app (`selfRouter`, mounted at /v1/taxi/drivers next to the
 * public catalog reads) and the admin driver management (`adminMounts`, full mount objects under /v1/taxi/admin/...).
 *
 * `driverDeps` is the seam for tests and other deployments: { otp, now, sessions, storage } replace the real OTP service,
 * clock, session store and file storage. It is read when the app is built.
 */
export const driverDeps = {};

/** How a DRIVER token's account is looked up on every request: { vertical: 'taxi', status } or null (a deleted account is gone). */
export const driverAccountResolver = async (id) => accountStatusOf(await TaxiDriver.findById(id).select('status approve deletedAt').lean());

/** Registers the DRIVER role's device tokens with the push service (the two token fields are single strings, as the old backend had them). */
export const registerDriverPush = () => {
    pushTokens.register('DRIVER', {
        async get(ids) {
            const rows = await TaxiDriver.find({ _id: { $in: ids } }).select('fcmTokenWeb fcmTokenMobile').lean();
            return new Map(rows.map((r) => [String(r._id), [...new Set([r.fcmTokenWeb, r.fcmTokenMobile].filter((t) => typeof t === 'string' && t))]]));
        },
        async prune(id, tokens) {
            await TaxiDriver.updateOne({ _id: id, fcmTokenWeb: { $in: tokens } }, { $set: { fcmTokenWeb: '' } });
            await TaxiDriver.updateOne({ _id: id, fcmTokenMobile: { $in: tokens } }, { $set: { fcmTokenMobile: '' } });
        },
    });
};

export const createDriverMounts = ({ auth, limiters, deps = driverDeps }) => {
    const clock = deps.now ? { now: deps.now } : {};
    const storage = deps.storage ? { storage: deps.storage } : {};
    const sessions = deps.sessions ? { sessions: deps.sessions } : {};
    const templates = createTemplates();
    const documents = createDocumentStore({ ...clock, ...storage });
    const lifecycle = createDriverLifecycle({ invalidate: auth.invalidate, ...clock, ...sessions });
    const driverAuth = createDriverAuth({ ...clock, ...sessions, ...(deps.otp ? { otp: deps.otp } : {}), documents, templates });
    const self = createDriverSelf({ lifecycle, templates, documents, ...clock, ...storage });
    const admin = createDriverAdmin({ lifecycle, templates, documents, ...clock, ...storage, ...sessions });

    const selfRouter = express.Router();
    selfRouter.use(createDriverAuthRouter({ auth, limiters, driverAuth, templates }));
    selfRouter.use(createDriverSelfRouter({ auth, limiters, self }));

    return {
        selfRouter,
        adminMounts: [
            { path: '/v1/taxi/admin/drivers', handlers: [createDriversAdminRouter({ auth, admin })] },
            { path: '/v1/taxi/admin/owner-management/driver-needed-document', handlers: [createNeededDocumentsRouter({ auth, templates })] },
            { path: '/v1/taxi/admin/driver-ratings', handlers: [createDriverRatingsRouter({ auth, admin })] },
        ],
        // Exposed so a later slice can wrap the go-online rule (Slice 4 adds the wallet-balance block) without a second copy.
        self, lifecycle,
    };
};
