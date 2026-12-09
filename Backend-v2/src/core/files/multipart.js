import mongoSanitize from 'mongo-sanitize';
import xssClean from 'xss-clean';
import { ApiError } from '../../platform/errors/ApiError.js';

/**
 * A small, strict multipart/form-data reader for uploads (forms with a few files, not streaming gigabytes).
 *
 * The body is collected with a hard byte ceiling (a client that keeps sending is cut off, not buffered), then split on the
 * boundary. Every limit is checked, and a malformed body is a 400, never a crash:
 *   maxBytes      the whole body
 *   maxFileBytes  one file
 *   maxFiles      number of files
 *   maxFields     number of text fields
 *   maxFieldBytes one text field
 * Field names are kept exactly as sent (`documents[drivingLicense][number]` stays one key). A field sent more than once
 * becomes an array, so `menuImages` repeated works. File names are never used for storage, only reported.
 */
const readBody = (req, maxBytes) => new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) return reject(new ApiError(413, 'The upload is too large', { expose: true }));
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) { req.destroy(); return reject(new ApiError(413, 'The upload is too large', { expose: true })); }
        chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', () => reject(ApiError.badRequest('The upload was interrupted')));
});

const boundaryOf = (contentType) => {
    const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
    const b = (m?.[1] || m?.[2] || '').trim();
    return b && b.length <= 200 ? b : null;
};

const parseDisposition = (header) => {
    const name = /\bname="([^"]*)"/i.exec(header)?.[1];
    const filename = /\bfilename="([^"]*)"/i.exec(header)?.[1];
    return { name, filename };
};

export const parseMultipart = async (req, { maxBytes = 25 * 1024 * 1024, maxFileBytes = 10 * 1024 * 1024, maxFiles = 20, maxFields = 100, maxFieldBytes = 20_000 } = {}) => {
    const boundary = boundaryOf(req.headers['content-type']);
    if (!boundary) throw ApiError.badRequest('Malformed upload');
    const body = await readBody(req, maxBytes);
    const delimiter = Buffer.from(`--${boundary}`);
    const fields = {};
    const files = [];
    let fieldCount = 0;

    let pos = body.indexOf(delimiter);
    if (pos < 0) throw ApiError.badRequest('Malformed upload');
    while (pos >= 0) {
        let start = pos + delimiter.length;
        if (body.slice(start, start + 2).toString() === '--') break; // closing delimiter
        if (body.slice(start, start + 2).toString() !== '\r\n') throw ApiError.badRequest('Malformed upload');
        start += 2;
        const next = body.indexOf(delimiter, start);
        if (next < 0) throw ApiError.badRequest('Malformed upload');
        const part = body.slice(start, next - 2); // drop the CRLF that precedes the next delimiter
        pos = next;

        const headerEnd = part.indexOf('\r\n\r\n');
        if (headerEnd < 0) throw ApiError.badRequest('Malformed upload');
        const headers = part.slice(0, headerEnd).toString('utf8');
        const content = part.slice(headerEnd + 4);
        const disp = /^content-disposition:([^\r\n]*)/im.exec(headers)?.[1];
        if (!disp) throw ApiError.badRequest('Malformed upload');
        const { name, filename } = parseDisposition(disp);
        if (!name || name.length > 200) throw ApiError.badRequest('Malformed upload');

        if (filename !== undefined) {
            if (!filename && !content.length) continue; // an empty file input
            if (files.length >= maxFiles) throw ApiError.badRequest(`At most ${maxFiles} files can be sent at once`);
            if (content.length > maxFileBytes) throw new ApiError(413, `Each file can be at most ${Math.floor(maxFileBytes / 1024 / 1024)} MB`, { expose: true });
            const mime = /^content-type:\s*([^\r\n;]+)/im.exec(headers)?.[1]?.trim().toLowerCase() || 'application/octet-stream';
            files.push({ field: name, filename: filename.slice(0, 200), mime, size: content.length, buffer: content });
        } else {
            fieldCount += 1;
            if (fieldCount > maxFields) throw ApiError.badRequest('Too many fields');
            if (content.length > maxFieldBytes) throw ApiError.badRequest(`Field ${name} is too long`);
            if (['__proto__', 'constructor', 'prototype'].includes(name)) continue;
            const value = content.toString('utf8');
            if (Object.hasOwn(fields, name)) fields[name] = [].concat(fields[name], value);
            else fields[name] = value;
        }
    }
    return { fields, files };
};

/**
 * Express middleware: a multipart request gets `req.body` (its text fields) and `req.files`; anything else (JSON) passes
 * through untouched with `req.files = []`. The text fields get the same cleaning a JSON body gets in app.js (operator keys
 * removed, markup escaped), because the global body cleaners run before this one has read the form.
 */
const xss = xssClean();
export const multipartBody = (limits = {}) => async (req, res, next) => {
    req.files = [];
    if (!/^multipart\/form-data/i.test(req.headers['content-type'] || '')) return next();
    try {
        const { fields, files } = await parseMultipart(req, limits);
        req.body = mongoSanitize({ ...fields });
        req.files = files;
        xss(req, res, next);
    } catch (err) {
        next(err);
    }
};
