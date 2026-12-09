/**
 * What the rider reads when something fails. The server's own sentence is shown when it is one a person can act on ("That code is not right",
 * "Finish your current delivery first"); the technical ones are turned into plain words:
 *   no connection / timeout   the message api/client.js already wrote (it says to check the internet)
 *   401                       the session ended: sign in again
 *   413                       the photo is too big
 *   429                       too many tries: wait a minute
 *   5xx, "Request failed (500)"  our side broke, not the rider's: try again in a moment
 *   "ownerEmail: Invalid"     a validation path in front of the text: shown as "Owner email: Invalid"
 */
const sentence = s => s.charAt(0).toUpperCase() + s.slice(1);
const label = path => {
  const last = String(path).split(/[.\[\]]+/).filter(Boolean).pop() || '';
  return sentence(last.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase());
};

export function errorText(e, fallback = 'Something went wrong. Please try again.') {
  if (!e) return fallback;
  const status = e.status;
  const msg = String(e.message || '').trim();
  if (status === 0) return msg || 'Cannot reach the server. Check your internet connection.';
  if (status === 401) return 'Your session has expired. Please sign in again.';
  if (status === 413) return 'That file is too large. Choose a smaller photo.';
  if (status === 429) return 'Too many attempts. Please wait a minute and try again.';
  if (status >= 500) return 'Something went wrong on our side. Please try again in a moment.';
  if (!msg || /^Request failed \(\d+\)\.?$/.test(msg)) return fallback;
  // "documents.bankDetails.ifscCode: IFSC looks wrong" -> a sentence on its own is kept as it is; a bare word gets the field name in front.
  const m = msg.match(/^([A-Za-z][A-Za-z0-9_.\[\]-]*):\s+(.+)$/);
  if (m) {
    const [, path, rest] = m;
    if (/^validation failed\.?$/i.test(rest)) return 'Please check the details you entered and try again.';
    const short = rest.split(' ').length <= 3;
    const looksLikePath = path.includes('.') || path.includes('_') || /[a-z][A-Z]/.test(path) || (short && /^[a-z][a-z0-9]*$/.test(path));
    if (looksLikePath) return rest.split(' ').length >= 4 ? sentence(rest) : `${label(path)}: ${rest}`;
  }
  return msg;
}
