import { publicApi } from './client';

/**
 * The sign-up form kept on the SERVER while the rider fills it (Backend core/registrationDrafts), so closing or reinstalling the app does not lose it.
 * The code step hands out a `draftToken` for a new number; it carries the verified phone, so no phone is sent here. Every call is best effort:
 * the callers ignore a failure and the form simply works from the phone's memory, as before.
 */
const BASE = '/registration-drafts/rider';
const head = token => ({ 'x-draft-token': token });

/** The saved draft { step, data, files: { field: { ref, url } } } or null. */
export const fetchDraft = async token => (await publicApi(BASE, { headers: head(token) }))?.draft || null;

/** Save the typed values and the step the rider is moving to. */
export const saveDraft = (token, step, data) => publicApi(BASE, { method: 'PUT', headers: head(token), body: { step, data } });

/** Upload one picked photo into the draft. Resolves { ref, url }: `ref` is what the sign-up request sends back instead of the file. */
export function uploadDraftPhoto(token, field, photo) {
  const fd = new FormData();
  fd.append('field', field);
  fd.append('file', { uri: photo.uri, name: photo.name || `${field}.jpg`, type: photo.type || 'image/jpeg' });
  return publicApi(`${BASE}/photo`, { method: 'POST', headers: head(token), body: fd, form: true });
}

export const removeDraftPhoto = (token, field) => publicApi(`${BASE}/photo/${field}`, { method: 'DELETE', headers: head(token) });
