/**
 * Turning the sign-up form into what the server keeps as a draft, and back. Photos are not part of `data`: they go up one by one when picked
 * (api/draft.js) and come back as `files`. A restored photo is { uri: a link to show, ref, ... }; `ref` is what the sign-up request sends.
 */
const TEXT = [
  'name', 'email', 'dob', 'gender', 'state', 'city', 'address', 'emergencyName', 'emergencyPhone', 'deliveryType',
  'vehicleType', 'vehicleNumber', 'vehicleName', 'vehicleColor', 'drivingLicenseNumber', 'licenceExpiry', 'aadharNumber', 'ref',
];
export const PHOTO_KEYS = ['profilePhoto', 'aadharPhoto', 'drivingLicensePhoto', 'rcPhoto', 'vehicleFrontPhoto', 'vehicleBackPhoto'];

export function draftData(form, services) {
  const data = { services: Array.isArray(services) ? services : [] };
  TEXT.forEach(k => { data[k] = typeof form[k] === 'string' ? form[k] : ''; });
  data.acceptTerms = Boolean(form.acceptTerms);
  data.acceptBackground = Boolean(form.acceptBackground);
  data.bank = { ...(form.bank || {}) };
  return data;
}

/** `base` is an empty form; what the draft has is laid over it. */
export function formFromDraft(base, draft) {
  const d = draft?.data || {};
  const form = { ...base };
  TEXT.forEach(k => { if (typeof d[k] === 'string' && d[k]) form[k] = d[k]; });
  form.acceptTerms = d.acceptTerms === true;
  form.acceptBackground = d.acceptBackground === true;
  form.bank = { ...base.bank, ...(d.bank && typeof d.bank === 'object' ? d.bank : {}) };
  PHOTO_KEYS.forEach(k => {
    const f = draft?.files?.[k];
    if (f?.ref && f?.url) form[k] = { uri: f.url, ref: f.ref, name: `${k}.jpg`, type: 'image/jpeg' };
  });
  return form;
}
