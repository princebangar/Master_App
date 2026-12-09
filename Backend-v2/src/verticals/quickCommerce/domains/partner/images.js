import { ApiError } from '../../../../platform/errors/ApiError.js';
import { fileStorage, keyFromReference } from '../../../../core/files/storage.js';

/**
 * Turning "the image the app sent" into what gets stored, for restaurant and rider screens.
 *
 * The app sends one of: a file in the multipart body, a link this server gave out earlier (an upload made just before
 * saving the form), or the value it was shown (unchanged). Anything else (an outside address, a script, a link to
 * somebody else's private document) is a 400, so a profile can never point at content this server did not vet.
 *
 * What is stored: a PUBLIC image as its full link (what the customer app renders); a PRIVATE document as its storage key
 * (it leaves the server only as a short-lived signed link).
 */
const IMAGES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const DOCUMENTS = [...IMAGES, 'application/pdf'];

const asText = (v) => (typeof v === 'string' ? v.trim() : typeof v?.url === 'string' ? v.url.trim() : '');

export const createImageResolver = ({ storage = fileStorage } = {}) => {
    const valueOf = (key, visibility) => (visibility === 'private' ? key : storage.publicUrl(key));

    const fromFile = async (file, { visibility, folder }) => {
        const stored = await storage.put({ buffer: file.buffer, folder, visibility, allow: visibility === 'private' ? DOCUMENTS : IMAGES });
        return valueOf(stored.key, visibility);
    };

    const fromReference = (ref, { visibility, current = [] }) => {
        const text = asText(ref);
        if (!text) return '';
        if (current.includes(text)) return text; // unchanged, including values older than this server (outside links)
        const key = keyFromReference(text, storage);
        if (!key || !key.startsWith(`${visibility}/`)) throw ApiError.badRequest('That image was not uploaded through the app. Please upload it again.', { code: 'BAD_IMAGE' });
        if (current.includes(key)) return key;
        return valueOf(key, visibility);
    };

    /** The file sent under `field`, else the reference, else '' (nothing sent). */
    const one = async ({ files = [], field, ref, visibility = 'public', folder = 'misc', current = [] }) => {
        const file = files.find((f) => f.field === field);
        if (file) return fromFile(file, { visibility, folder });
        return fromReference(ref, { visibility, current });
    };

    /** A list: every file sent under `field` plus every reference, de-duplicated, at most `max`. */
    const many = async ({ files = [], field, refs, visibility = 'public', folder = 'misc', current = [], max = 10 }) => {
        const out = [];
        for (const f of files.filter((x) => x.field === field)) out.push(await fromFile(f, { visibility, folder }));
        let list = refs;
        if (typeof list === 'string') {
            try { const parsed = JSON.parse(list); list = Array.isArray(parsed) ? parsed : [list]; } catch { list = [list]; }
        }
        for (const r of [].concat(list ?? [])) {
            const v = fromReference(r, { visibility, current });
            if (v) out.push(v);
        }
        const unique = [...new Set(out)];
        if (unique.length > max) throw ApiError.badRequest(`At most ${max} images are allowed here`);
        return unique;
    };

    return { one, many, fromFile, fromReference };
};

export const images = createImageResolver();
