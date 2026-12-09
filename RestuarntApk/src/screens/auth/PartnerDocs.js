import React from 'react';
import { FileText } from 'lucide-react-native';
import { FastField as Field } from './ui';
import { FastPhotoPick as PhotoPick } from '../../components/PhotoPick';
import DateField from '../../components/DateField';
import { FormSection as Section } from './FormKit';
import { BUILTIN_DOCS } from '../../api/partnerDocs';
import { assetFromDraft } from '../../utils/registerDraft';

/** Pieces the restaurant and store sign-up forms share for the admin's document list (api/partnerDocs.js). */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DOC_TEXT = /^doc_[a-z0-9_]{1,40}_(number|expiry)$/;
const DOC_FILE = /^doc_[A-Za-z0-9_-]{1,40}$/;

/** The admin's row for a built-in document (pan / gst / fssai), or null when it is switched off. */
export const docRule = (docs, key) => docs.find(d => d.key === key) || null;

/** The documents the admin added (not PAN/GST/FSSAI). `sellsFood` false drops the food-only ones. */
export const extraDocs = (docs, { sellsFood = true } = {}) => docs.filter(d => !BUILTIN_DOCS.includes(d.key) && (sellsFood || !d.foodOnly));

/** Adds the errors of the added documents to `e`. A document that is optional is still checked once the partner starts filling it. */
export function checkExtraDocs(list, f, e) {
  list.forEach(d => {
    const photo = f[`doc_${d.key}`];
    const number = String(f[`doc_${d.key}_number`] || '').trim();
    const expiry = String(f[`doc_${d.key}_expiry`] || '').trim();
    const started = !!photo || !!number || !!expiry;
    if (!d.required && !started) return;
    if (!photo) e[`doc_${d.key}`] = `Add a photo of the ${d.label}.`;
    if (d.askNumber && number.length < 2) e[`doc_${d.key}_number`] = `Enter the ${d.numberLabel || `${d.label} number`}.`;
    if (d.askExpiry && (!DATE.test(expiry) || !(Date.parse(expiry) > Date.now()))) e[`doc_${d.key}_expiry`] = 'Select the expiry date (a future date).';
  });
  return e;
}

/** One card per added document: its number (if asked), its expiry (if asked) and its photo. */
export function ExtraDocSections({ list, f, errors, set, pick }) {
  return list.map(d => {
    const k = `doc_${d.key}`;
    return (
      <Section key={d.key} Icon={FileText} title={d.label} sub={d.required ? 'Required.' : 'Optional. Add it if you have it.'}>
        {d.askNumber && (
          <Field
            required={d.required}
            label={d.numberLabel || `${d.label} number`}
            placeholder={`Enter the ${(d.numberLabel || `${d.label} number`).toLowerCase()}`}
            value={f[`${k}_number`] || ''}
            onChangeText={t => set(`${k}_number`, t.slice(0, 60))}
            autoCapitalize="characters"
            error={errors[`${k}_number`]}
          />
        )}
        {d.askExpiry && (
          <DateField required={d.required} label="Expiry date" placeholder="Select the expiry date" value={f[`${k}_expiry`] || ''} onChange={v => set(`${k}_expiry`, v)} error={errors[`${k}_expiry`]} />
        )}
        <PhotoPick required={d.required} label={`${d.label} photo`} value={f[k] || null} error={errors[k]} onPick={src => pick(k, src)} />
      </Section>
    );
  });
}

/** The added documents' typed values and photos from a saved half-filled form, laid over `out`. */
export function restoreExtraDocs(draft, out) {
  Object.keys(draft?.data || {}).forEach(k => { if (DOC_TEXT.test(k) && typeof draft.data[k] === 'string') out[k] = draft.data[k]; });
  Object.keys(draft?.files || {}).forEach(k => { if (DOC_FILE.test(k)) { const a = assetFromDraft(draft, k); if (a) out[k] = a; } });
  return out;
}

/** Every added document of the form, for sending: [field, value] pairs of text, and [field, asset] pairs of photos. Only the ones still on the admin's list. */
export function extraDocParts(list, f) {
  const texts = [];
  const photos = [];
  list.forEach(d => {
    const k = `doc_${d.key}`;
    if (!f[k]) return; // an optional document left empty is not sent
    photos.push([k, f[k]]);
    const number = String(f[`${k}_number`] || '').trim();
    const expiry = String(f[`${k}_expiry`] || '').trim();
    if (d.askNumber && number) texts.push([`${k}_number`, number]);
    if (d.askExpiry && expiry) texts.push([`${k}_expiry`, expiry]);
  });
  return { texts, photos };
}
