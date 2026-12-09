import crypto from 'node:crypto';
import sharp from 'sharp';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ApiError } from '../../platform/errors/ApiError.js';
import { config as defaultConfig } from '../../platform/config/env.js';
import { safeSignatureEqual, hmacSha256Hex } from '../../platform/util/safeCompare.js';
import { cloudinaryStore, warnFallback } from './cloudinary.js';

/**
 * File storage for uploads: product photos, logos, and identity documents.
 *
 * WHAT IS ACCEPTED is decided from the file's own first bytes, never from the name or the Content-Type the client
 * claimed: JPEG, PNG, WebP, GIF and PDF. An SVG or HTML file is refused outright (it can carry script that runs when
 * someone opens its link), and so is anything else. The stored name is random with the extension of the DETECTED type,
 * and the folder is reduced to safe path words, so a client cannot choose where a file lands or what it is called.
 *
 * PUBLIC vs PRIVATE. Photos shown in the apps are public. Identity documents (Aadhaar, PAN, licence, bank proof) go to
 * the private area: they have no permanent link; `signedUrl(key)` makes a link that stops working after a few minutes,
 * and `readPrivate` serves a file only for a link with a valid signature.
 *
 * IMAGES ARE STORED AS WEBP. A JPEG, PNG, GIF or WebP upload is re-encoded to WebP (rotated upright from its EXIF tag, metadata
 * stripped, animation kept for GIFs) before it is written, so every picture in every app is small and the same format.
 * `allow` still checks the type the client SENT; a file that claims to be an image but cannot be decoded is refused.
 * PDFs are stored as they are.
 *
 * Storage is the local disk under the fixed upload folder (config.upload.root, see platform/config/env.js). When the developer panel
 * (Image Storage) chooses Cloudinary, new PUBLIC pictures go there instead (see cloudinary.js): their key is public/cdn/<folder>/<name>.webp
 * and their link points at Cloudinary. Private documents, PDFs and sounds always stay on the disk, and a Cloudinary failure falls back to the disk.
 */
const SIGNATURES = [
    { type: 'image/jpeg', ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
    { type: 'image/png', ext: 'png', test: (b) => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
    { type: 'image/webp', ext: 'webp', test: (b) => b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WEBP' },
    { type: 'image/gif', ext: 'gif', test: (b) => ['GIF87a', 'GIF89a'].includes(b.slice(0, 6).toString('latin1')) },
    { type: 'application/pdf', ext: 'pdf', test: (b) => b.slice(0, 5).toString('latin1') === '%PDF-' },
    // Alert sounds (admin uploads one for a new order / a ride request). Stored as they are; only served with their own audio type.
    { type: 'audio/mpeg', ext: 'mp3', test: (b) => b.slice(0, 3).toString('latin1') === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) },
    { type: 'audio/wav', ext: 'wav', test: (b) => b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WAVE' },
    { type: 'audio/ogg', ext: 'ogg', test: (b) => b.slice(0, 4).toString('latin1') === 'OggS' },
];

const WEBP_QUALITY = 82;
const MAX_IMAGE_EDGE = 1600; // px, the longest side
/** Re-encode an image to WebP. Throws a 400 when the bytes are not a picture that can be decoded. */
// Full-screen pictures (the home screen backdrops) are stored in high definition: a larger size and a higher quality.
const HD = { maxEdge: 2560, quality: 92 };
const toWebp = async (buffer, kind, { maxEdge = MAX_IMAGE_EDGE, quality = WEBP_QUALITY } = {}) => {
    try {
        return await sharp(buffer, { animated: kind.type === 'image/gif', limitInputPixels: 100_000_000 })
            .rotate()
            .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true }) // a 12 MP phone photo is not needed at full size, and it is slow to download and decode in a list
            .webp({ quality })
            .toBuffer();
    } catch {
        throw ApiError.badRequest('This image could not be read. Try a different photo.', { code: 'FILE_TYPE' });
    }
};

export const detectFileType = (buffer) => (Buffer.isBuffer(buffer) && buffer.length > 12 ? SIGNATURES.find((s) => s.test(buffer)) ?? null : null);

const safeFolder = (folder) => String(folder || 'misc')
    .split(/[\\/]+/).map((p) => p.toLowerCase().replace(/[^a-z0-9_-]/g, '')).filter(Boolean).slice(0, 4).join('/') || 'misc';

const CDN = 'public/cdn/';
/** A folder on the disk may not look like the Cloudinary marker. */
const diskFolder = (folder) => {
    const f = safeFolder(folder);
    return /^cdn(\/|$)/.test(f) ? `local-${f}` : f;
};

export const createFileStorage = ({ config = defaultConfig, root = config.upload.root, publicBaseUrl = config.upload.publicBaseUrl, now = Date.now, linkTtlMs = 10 * 60_000, cloud = null } = {}) => {
    const base = path.resolve(root);
    const secret = () => config.auth.refreshSecret;
    const abs = (key) => {
        const full = path.resolve(base, key);
        if (full !== base && !full.startsWith(base + path.sep)) throw ApiError.badRequest('Invalid file path');
        return full;
    };

    /** @returns {{ key, url, mime, size }} url is permanent for public files; private files have no url (use signedUrl). */
    const put = async ({ buffer, folder = 'misc', visibility = 'public', allow = null, hd = false }) => {
        const kind = detectFileType(buffer);
        if (!kind || (allow && !allow.includes(kind.type))) {
            throw ApiError.badRequest(allow ? 'This file type is not allowed here' : 'Only JPG, PNG, WebP, GIF, PDF or MP3/WAV/OGG files can be uploaded', { code: 'FILE_TYPE' });
        }
        const isImage = kind.type.startsWith('image/');
        const body = isImage ? await toWebp(buffer, kind, hd ? HD : undefined) : buffer;
        const stored = isImage ? SIGNATURES.find((x) => x.type === 'image/webp') : kind;
        const name = crypto.randomBytes(16).toString('hex');
        if (cloud && isImage && visibility !== 'private' && (await cloud.enabled())) {
            const id = `${safeFolder(folder).replace(/^cdn(\/|$)/, 'x-cdn$1')}/${name}`;
            try {
                await cloud.upload(body, id);
                const cdnKey = `${CDN}${id}.webp`;
                return { key: cdnKey, url: publicUrl(cdnKey), mime: stored.type, size: body.length };
            } catch (err) {
                warnFallback(err); // the picture is kept on this server instead of failing the upload
            }
        }
        const key = `${visibility === 'private' ? 'private' : 'public'}/${diskFolder(folder)}/${name}.${stored.ext}`;
        const target = abs(key);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, body, { flag: 'wx' });
        return { key, url: visibility === 'private' ? null : publicUrl(key), mime: stored.type, size: body.length };
    };

    const publicUrl = (key) => (cloud && String(key).startsWith(CDN) && cloud.url(key)) || `${publicBaseUrl}/api/v1/files/${key}`;

    /** The key of one of our Cloudinary pictures from its link, or null (another account's picture is not ours). */
    const cloudKey = (u) => {
        const name = cloud?.cloudName();
        if (!name || u.hostname !== 'res.cloudinary.com') return null;
        const m = /^\/([^/]+)\/image\/upload\/(?:v\d+\/)?([a-z0-9_/-]+\/[a-f0-9]{32})\.webp$/.exec(u.pathname);
        return m && m[1] === name ? `${CDN}${m[2]}.webp` : null;
    };

    const sign = (key, exp) => hmacSha256Hex(secret(), `${key}|${exp}`);

    /** A link to a private file that works for a few minutes. `key` is what put() returned. */
    const signedUrl = (key, ttlMs = linkTtlMs) => {
        if (typeof key !== 'string' || !key.startsWith('private/')) return null;
        const exp = now() + ttlMs;
        return `${publicBaseUrl}/api/v1/files/private?key=${encodeURIComponent(key)}&exp=${exp}&sig=${sign(key, exp)}`;
    };

    /** Is `sig` the signature this server made for (key, exp)? Says nothing about expiry. */
    const checkSignature = (key, exp, sig) => {
        const e = Number(exp);
        return typeof key === 'string' && key.startsWith('private/') && Number.isFinite(e) && safeSignatureEqual(sign(key, e), String(sig || ''));
    };

    const readPrivate = async ({ key, exp, sig }) => {
        if (!checkSignature(key, exp, sig) || Number(exp) < now()) throw ApiError.forbidden('This link is invalid or has expired');
        try {
            const buffer = await fs.readFile(abs(key));
            return { buffer, type: detectFileType(buffer)?.type || 'application/octet-stream' };
        } catch (err) {
            if (err.code === 'ENOENT') throw ApiError.notFound('File not found');
            throw err;
        }
    };

    /** A public file by its key (public/<folder>/<name>.<ext>); only keys this module could have written are served. */
    const readPublic = async (key) => {
        if (!/^public\/[a-z0-9_/-]+\/[a-f0-9]{32}\.(jpg|png|webp|gif|pdf|mp3|wav|ogg)$/.test(String(key))) throw ApiError.notFound('File not found');
        try {
            const buffer = await fs.readFile(abs(key));
            return { buffer, type: detectFileType(buffer)?.type || 'application/octet-stream' };
        } catch (err) {
            if (err.code === 'ENOENT') throw ApiError.notFound('File not found');
            throw err;
        }
    };

    const remove = async (key) => {
        if (String(key).startsWith(CDN)) {
            if (cloud) await cloud.destroy(String(key).slice(CDN.length).replace(/\.webp$/, ''));
            return;
        }
        await fs.rm(abs(key), { force: true });
    };

    return { put, publicUrl, cloudKey, signedUrl, checkSignature, readPrivate, readPublic, remove, root: base };
};

export const fileStorage = createFileStorage({ cloud: cloudinaryStore });

/** Where a stored private key sits in a response: the owner gets a short-lived link instead of the key. */
export const privateLink = (key, storage = fileStorage) => (key && String(key).startsWith('private/') ? storage.signedUrl(key) : key || null);

/**
 * Turn what a client sends back as "the uploaded file" (a link we handed out, or a private key) into the storage key,
 * or null when it is anything else. This is what stops an app from attaching an arbitrary outside address (a tracking
 * pixel, a phishing page) as a restaurant photo or an identity document.
 */
export const keyFromReference = (value, storage = fileStorage) => {
    const raw = typeof value === 'string' ? value.trim() : typeof value?.url === 'string' ? value.url.trim() : '';
    if (!raw || raw.length > 2000) return null;
    if (/^private\/[a-z0-9_/-]+\/[a-f0-9]{32}\.(jpg|png|webp|gif|pdf|mp3|wav|ogg)$/.test(raw)) return raw;
    let u;
    try { u = new URL(raw, 'http://local.invalid'); } catch { return null; }
    const cdn = storage.cloudKey?.(u);
    if (cdn) return cdn;
    const m = /^\/api\/v1\/files\/(public\/[a-z0-9_/-]+\/[a-f0-9]{32}\.(?:jpg|png|webp|gif|pdf|mp3|wav|ogg))$/.exec(u.pathname);
    if (m) return m[1];
    if (u.pathname === '/api/v1/files/private') {
        const key = u.searchParams.get('key');
        return storage.checkSignature(key, u.searchParams.get('exp'), u.searchParams.get('sig')) ? key : null;
    }
    return null;
};
