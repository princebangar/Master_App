import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../platform/http/asyncHandler.js';
import { ApiError } from '../../platform/errors/ApiError.js';
import { config } from '../../platform/config/env.js';
import { recordAudit } from '../audit/audit.js';
import { cloudinaryStore, credentials, getProvider, setProvider, PROVIDERS } from './cloudinary.js';

/**
 * Developer panel > Image Storage (mounted inside /developer):
 *
 *   GET  /developer/image-storage        where new pictures go, whether the Cloudinary keys are complete, the local folder
 *   PUT  /developer/image-storage        { provider: 'local' | 'cloudinary' }
 *   POST /developer/image-storage/test   asks Cloudinary whether the saved keys work
 *
 * Switching only changes where NEW uploads go; pictures already stored keep working from where they are.
 */
const body = z.object({ provider: z.enum(PROVIDERS) }).strict();
const ok = (res, data = null, message = 'OK') => res.status(200).json({ success: true, message, data });

const state = async () => {
    await cloudinaryStore.enabled(); // brings the saved keys into process.env
    const c = credentials();
    return {
        provider: await getProvider(),
        cloudinaryConfigured: Boolean(c),
        cloudName: c?.cloud || '',
        nodeEnv: config.nodeEnv,
        localUploadDir: config.upload.root,
        maxUploadMb: config.upload.maxMb,
        maxFiles: config.upload.maxFiles,
    };
};

export const createImageStorageRouter = () => {
    const router = express.Router();

    router.get('/', asyncHandler(async (_req, res) => {
        res.set('Cache-Control', 'no-store');
        return ok(res, await state());
    }));

    router.put('/', asyncHandler(async (req, res) => {
        const parsed = body.safeParse(req.body ?? {});
        if (!parsed.success) throw ApiError.badRequest('provider must be "local" or "cloudinary"');
        const { provider } = parsed.data;
        const before = await state();
        if (provider === 'cloudinary') {
            if (!before.cloudinaryConfigured) throw ApiError.badRequest('Cloudinary is not set up: save the cloud name, API key and API secret under Environment & Keys first');
            try { await cloudinaryStore.ping(); } catch (err) { throw ApiError.badRequest(`Cloudinary did not accept the saved keys (${err.message})`); }
        }
        await setProvider(provider, req.admin.name || req.admin.id);
        if (before.provider !== provider) await recordAudit(req, 'developer.image_storage', { entity: 'upload_settings', entityId: 'upload', before: { provider: before.provider }, after: { provider } });
        return ok(res, await state(), provider === 'cloudinary' ? 'New pictures will go to Cloudinary' : 'New pictures will be saved on this server');
    }));

    router.post('/test', asyncHandler(async (_req, res) => {
        try {
            await cloudinaryStore.ping();
        } catch (err) {
            throw ApiError.badRequest(err.message);
        }
        return ok(res, { cloudName: credentials()?.cloud || '' }, 'Cloudinary accepted the saved keys');
    }));

    return router;
};
