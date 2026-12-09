import express from 'express';
import { defineModule } from '../../platform/modules/defineModule.js';
import { asyncHandler } from '../../platform/http/asyncHandler.js';
import { sendResponse } from '../../platform/http/response.js';
import { ApiError } from '../../platform/errors/ApiError.js';
import { config as defaultConfig } from '../../platform/config/env.js';
import { multipartBody } from './multipart.js';
import { fileStorage } from './storage.js';
import sharp from 'sharp';

/** The limits every upload route uses; one place so a route cannot forget one. */
export const uploadLimits = (config = defaultConfig) => ({
    maxFileBytes: config.upload.maxMb * 1024 * 1024,
    maxFiles: config.upload.maxFiles,
    maxBytes: config.upload.maxMb * 1024 * 1024 * Math.min(config.upload.maxFiles, 5) + 1024 * 1024,
});

/** Used by routes that take a file: the first file sent under any of `fields`, or a clear 400. */
export const requireFile = (req, fields = ['file']) => {
    const f = (req.files || []).find((x) => fields.includes(x.field));
    if (!f) throw ApiError.badRequest('A file is required');
    return f;
};

export const createFilesModule = ({ storage = fileStorage, config = defaultConfig } = {}) =>
    defineModule({
        name: 'files',
        mounts: ({ auth, limiters }) => {
            // POST /api/v1/uploads/image   (any signed-in account)  multipart: file, optional folder
            const uploads = express.Router();
            uploads.post('/image', limiters.sensitiveActionRateLimiter, multipartBody(uploadLimits(config)), asyncHandler(async (req, res) => {
                const file = requireFile(req);
                const folder = typeof req.body?.folder === 'string' ? req.body.folder : 'misc';
                // the customer app's home backdrops are full-screen pictures: kept in high definition
                const hd = /^platform\/customer-app(\/|$)/i.test(folder.trim());
                const stored = await storage.put({ buffer: file.buffer, folder, hd, allow: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] });
                return sendResponse(res, 201, 'Uploaded', { url: stored.url, publicId: stored.key, mime: stored.mime, size: stored.size });
            }));

            // POST /api/v1/uploads/document   a photo OR a PDF (documents kept rather than shown). Kept off /image so PDFs
            // cannot end up as avatars and menu photos. Same limits, same response shape as /image.
            uploads.post('/document', limiters.sensitiveActionRateLimiter, multipartBody(uploadLimits(config)), asyncHandler(async (req, res) => {
                const file = requireFile(req);
                const stored = await storage.put({ buffer: file.buffer, folder: typeof req.body?.folder === 'string' ? req.body.folder : 'documents', allow: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'] });
                return sendResponse(res, 201, 'Uploaded', { url: stored.url, publicId: stored.key, mime: stored.mime, mimeType: stored.mime, size: stored.size });
            }));

            // POST /api/v1/uploads/audio   an alert sound (mp3, wav or ogg), at most 2 MB. Same response shape as /image.
            const AUDIO_MAX = 2 * 1024 * 1024;
            uploads.post('/audio', limiters.sensitiveActionRateLimiter, multipartBody({ ...uploadLimits(config), maxFileBytes: AUDIO_MAX, maxFiles: 1, maxBytes: AUDIO_MAX + 1024 * 1024 }), asyncHandler(async (req, res) => {
                const file = requireFile(req);
                const stored = await storage.put({ buffer: file.buffer, folder: typeof req.body?.folder === 'string' ? req.body.folder : 'sounds', allow: ['audio/mpeg', 'audio/wav', 'audio/ogg'] });
                return sendResponse(res, 201, 'Uploaded', { url: stored.url, publicId: stored.key, mime: stored.mime, size: stored.size });
            }));

            // GET /api/v1/files/public/...   GET /api/v1/files/private?key&exp&sig
            const files = express.Router();
            const send = (res, { buffer, type }, cache) => {
                res.set({ 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': cache, 'Content-Security-Policy': "default-src 'none'; sandbox" });
                res.send(buffer);
            };
            files.get('/private', asyncHandler(async (req, res) => send(res, await storage.readPrivate(req.query), 'private, no-store')));
            // ?w=<pixels> gives a copy no wider than that (64 to 1600), as WebP: the phone decodes an 800 px picture far faster than the 2000 px
            // original it is shown from. The copies are kept in memory (the most recent 120); the original file is never changed.
            const resized = new Map();
            const RESIZE_KEEP = 120;
            files.get(/^\/(public\/.+)$/, asyncHandler(async (req, res) => {
                const file = await storage.readPublic(req.params[0]);
                const w = Math.round(Number(req.query.w));
                if (!(w >= 64 && w <= 1600) || !/^image\/(webp|jpeg|png)$/.test(file.type || '')) return send(res, file, 'public, max-age=86400, immutable');
                const key = `${req.params[0]}|${w}`;
                let out = resized.get(key);
                if (!out) {
                    try {
                        out = { buffer: await sharp(file.buffer).resize({ width: w, withoutEnlargement: true }).webp({ quality: 80 }).toBuffer(), type: 'image/webp' };
                    } catch {
                        return send(res, file, 'public, max-age=86400, immutable'); // not a picture sharp can read: the original
                    }
                    resized.set(key, out);
                    if (resized.size > RESIZE_KEEP) resized.delete(resized.keys().next().value);
                }
                return send(res, out, 'public, max-age=86400, immutable');
            }));

            return [
                { path: '/v1/uploads', handlers: [auth.authenticate, uploads] },
                { path: '/v1/files', handlers: [files] },
            ];
        },
    });

export const filesModule = createFilesModule();
