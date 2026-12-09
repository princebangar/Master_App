import { useCallback, useRef } from 'react';
import { removeDraftPhoto, uploadDraftPhoto } from '../api/draft';
import { imageUri } from './imageUri';

/**
 * Helpers the three sign-up forms share to keep their half-filled state on the server (api/draft.js). Photos are not part of the saved text:
 * each goes up when picked and comes back as `files`. A restored photo is { uri: a link to show, ref, ... }; `ref` is what the sign-up request sends.
 */

/** Only the plain values (text, yes/no, numbers) of a form: photos (objects) are not saved as text. */
export const plainFields = f => {
  const out = {};
  Object.keys(f || {}).forEach(k => { const t = typeof f[k]; if (t === 'string' || t === 'boolean' || (t === 'number' && Number.isFinite(f[k]))) out[k] = f[k]; });
  return out;
};

/** `base` is an empty form; a saved value is laid over it only where the type matches (so a bad draft cannot break the form). */
export function mergeDraft(base, data) {
  const out = { ...base };
  Object.keys(base).forEach(k => {
    const v = data ? data[k] : undefined;
    if (v === undefined || v === null) return;
    const b = base[k];
    if ((typeof b === 'string' && typeof v === 'string') || (typeof b === 'boolean' && typeof v === 'boolean') || ((b === null || typeof b === 'number') && typeof v === 'number')) out[k] = v;
  });
  return out;
}

/** A saved photo as the form's photo value, or null. */
export const assetFromDraft = (draft, field) => {
  const f = draft?.files?.[field];
  return f?.ref && f?.url ? { uri: imageUri(f.url), ref: f.ref, fileName: `${field}.jpg`, type: 'image/jpeg' } : null;
};

/** The multipart part for a photo: its saved `ref` when it is already on the server, else the file itself. */
export const appendPhoto = (fd, key, a, fileName) => {
  if (!a) return;
  if (a.ref) fd.append(key, a.ref);
  else if (a.uri) fd.append(key, { uri: a.uri, name: a.fileName || fileName || `${key}.jpg`, type: a.type || 'image/jpeg' });
};

/**
 * `send(field, asset, apply)`: uploads a just-picked photo to the draft and calls `apply(assetWithRef)` when it is stored. With no token (nothing
 * to save to), or if the upload fails, nothing happens and the photo stays on the phone to be sent with the form, as before.
 */
export function useDraftPhotos(app, token) {
  const seq = useRef({});
  return useCallback((field, asset, apply) => {
    const n = (seq.current[field] || 0) + 1;
    seq.current[field] = n;
    if (!token) return;
    if (!asset) { removeDraftPhoto(app, token, field).catch(() => {}); return; }
    uploadDraftPhoto(app, token, field, asset)
      .then(r => { if (seq.current[field] === n && r?.ref) apply({ ...asset, ref: r.ref }); })
      .catch(() => { /* kept on the phone, sent with the form */ });
  }, [app, token]);
}
