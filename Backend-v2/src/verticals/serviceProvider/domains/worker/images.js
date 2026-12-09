import { ApiError } from '../../../../platform/errors/ApiError.js';
import { fileStorage, keyFromReference } from '../../../../core/files/storage.js';

/**
 * Turning "the image the app sent" into what gets stored, for the worker sign-up and profile.
 *
 * The app sends one of: a file in the multipart body, a link this server gave out earlier (an upload made just before
 * saving the form), or the value it was shown (unchanged). Anything else (an outside address, a script, a link to somebody
 * else's private document) is a 400, so a profile can never point at content this server did not vet.
 *
 * Stored: a PUBLIC image as its full link; a PRIVATE document as its storage key (it leaves the server only as a signed link).
 * (The same rule the restaurant and rider screens use; a vertical may not import another vertical, so it is kept here.)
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
        if (current.includes(text)) return text;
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

    return { one, fromFile, fromReference };
};

export const images = createImageResolver();
