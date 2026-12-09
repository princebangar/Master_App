import express from 'express';
import { defineModule } from '../../platform/modules/defineModule.js';
import { asyncHandler } from '../../platform/http/asyncHandler.js';
import { sendResponse } from '../../platform/http/response.js';
import { ApiError } from '../../platform/errors/ApiError.js';
import { multipartBody } from '../files/multipart.js';
import { uploadLimits } from '../files/files.module.js';
import { DRAFT_APPS, readDraftToken, registrationDrafts } from './registrationDrafts.js';

/**
 * /api/v1/registration-drafts/:app   (no sign-in: the `x-draft-token` header, given by the code step, carries the verified phone)
 *   GET     the saved draft, or { draft: null }
 *   PUT     { step, data }  save the typed values of the step just finished
 *   POST    /photo  multipart: field, file   upload one photo into the draft
 *   DELETE  /photo/:field  take one photo out of the draft
 *   DELETE  start over (the draft and its photos are removed)
 */
export const createRegistrationDraftsRouter = ({ limiters, drafts = registrationDrafts } = {}) => {
    const router = express.Router();
    const send = (res, message, data, status = 200) => sendResponse(res, status, message, data);
    const guard = limiters?.registrationRateLimiter ? [limiters.registrationRateLimiter] : [];

    // :app must be a form this server knows; the phone comes from the token, never from the request.
    router.param('app', (req, _res, next, app) => (DRAFT_APPS[app] ? next() : next(ApiError.notFound('Unknown sign-up form'))));
    const phoneOf = (req) => readDraftToken(req.get('x-draft-token'), req.params.app);

    router.get('/:app', ...guard, asyncHandler(async (req, res) => send(res, 'Draft fetched', { draft: await drafts.get(req.params.app, phoneOf(req)) })));
    router.put('/:app', ...guard, asyncHandler(async (req, res) => send(res, 'Draft saved', { draft: await drafts.save(req.params.app, phoneOf(req), req.body || {}) })));
    router.post('/:app/photo', ...guard, multipartBody(uploadLimits()), asyncHandler(async (req, res) => {
        const phone = phoneOf(req);
        const field = typeof req.body?.field === 'string' ? req.body.field : '';
        const file = (req.files || []).find((f) => f.field === 'file') || (req.files || [])[0];
        return send(res, 'Photo saved', { field, ...(await drafts.attachFile(req.params.app, phone, field, file)) }, 201);
    }));
    router.delete('/:app/photo/:field', ...guard, asyncHandler(async (req, res) => send(res, 'Photo removed', await drafts.removeFile(req.params.app, phoneOf(req), req.params.field))));
    router.delete('/:app', ...guard, asyncHandler(async (req, res) => send(res, 'Draft removed', await drafts.clear(req.params.app, phoneOf(req), { removeFiles: true }))));
    return router;
};

export const createRegistrationDraftsModule = (deps = {}) =>
    defineModule({
        name: 'registrationDrafts',
        mounts: ({ limiters }) => [{ path: '/v1/registration-drafts', handlers: [createRegistrationDraftsRouter({ limiters, ...deps })] }],
    });

export const registrationDraftsModule = createRegistrationDraftsModule();
