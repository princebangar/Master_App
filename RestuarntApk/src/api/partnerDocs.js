import { useEffect, useState } from 'react';
import { publicApi } from './client';

/**
 * The documents a restaurant (`food`) or a store (`qc`) uploads at sign-up: the admin's list (Settings > Partner documents).
 * Each row: { key, label, required, askNumber, numberLabel, askExpiry, foodOnly }. `pan`, `gst` and `fssai` are built in; any other key is a
 * document the admin added, sent as `doc_<key>` (photo), `doc_<key>_number` and `doc_<key>_expiry`.
 */
const PATHS = { food: '/food/restaurant/documents-config', qc: '/qc/partner/documents-config' };

/** What the server asks for when the admin has not changed anything: used until the list arrives (or if it cannot be loaded). */
export const DEFAULT_DOCS = [
  { key: 'pan', label: 'PAN card', required: true, askNumber: true, numberLabel: 'PAN number', askExpiry: false, foodOnly: false },
  { key: 'gst', label: 'GST certificate', required: false, askNumber: true, numberLabel: 'GST number', askExpiry: false, foodOnly: false },
  { key: 'fssai', label: 'FSSAI licence', required: true, askNumber: true, numberLabel: 'FSSAI number', askExpiry: true, foodOnly: true },
];
export const BUILTIN_DOCS = ['pan', 'gst', 'fssai'];

const cache = {};
const pending = {};

export const loadPartnerDocs = kind => {
  pending[kind] = publicApi(PATHS[kind])
    .then(d => { cache[kind] = Array.isArray(d?.documents) ? d.documents : DEFAULT_DOCS; return cache[kind]; })
    .finally(() => { pending[kind] = null; });
  return pending[kind];
};
/** The last list that came back for this kind (null before the first one). */
export const peekPartnerDocs = kind => cache[kind] || null;
/** Start loading now (the sign-in screen does this), so the sign-up form already has the list when it opens. */
export const prefetchPartnerDocs = kind => { if (!cache[kind] && !pending[kind]) loadPartnerDocs(kind).catch(() => {}); };

/** The list for a form: shown at once (the last one, or the defaults), refreshed once in the background. */
export function usePartnerDocs(kind) {
  const [docs, setDocs] = useState(() => peekPartnerDocs(kind) || DEFAULT_DOCS);
  useEffect(() => {
    let alive = true;
    loadPartnerDocs(kind).then(d => { if (alive) setDocs(prev => (JSON.stringify(prev) === JSON.stringify(d) ? prev : d)); }).catch(() => {});
    return () => { alive = false; };
  }, [kind]);
  return docs;
}
