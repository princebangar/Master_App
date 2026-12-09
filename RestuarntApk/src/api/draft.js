import { publicApi } from './client';

/**
 * A sign-up form kept on the SERVER while the partner fills it (Backend core/registrationDrafts), so closing or reinstalling the app does not lose it.
 * `app` is the form: 'restaurant' | 'seller' | 'worker'. The code step hands out a `draftToken` for a new number; it carries the verified phone, so no phone
 * is sent here. Every call is best effort: callers ignore a failure and the form simply works from the phone's memory, as before.
 */
const head = token => ({ 'x-draft-token': token });
const base = app => `/registration-drafts/${app}`;

/** The saved draft { step, data, files: { field: { ref, url } } } or null. */
export const fetchDraft = async (app, token) => (await publicApi(base(app), { headers: head(token) }))?.draft || null;

/** Save the typed values and the step the partner is moving to. */
export const saveDraft = (app, token, step, data) => publicApi(base(app), { method: 'PUT', headers: head(token), body: { step, data } });

/** Upload one picked photo ({ uri, fileName, type }) into the draft. Resolves { ref, url }: `ref` is what the sign-up request sends instead of the file. */
export function uploadDraftPhoto(app, token, field, photo) {
  const fd = new FormData();
  fd.append('field', field);
  fd.append('file', { uri: photo.uri, name: photo.fileName || `${field}.jpg`, type: photo.type || 'image/jpeg' });
  return publicApi(`${base(app)}/photo`, { method: 'POST', headers: head(token), body: fd, form: true });
}

export const removeDraftPhoto = (app, token, field) => publicApi(`${base(app)}/photo/${field}`, { method: 'DELETE', headers: head(token) });
