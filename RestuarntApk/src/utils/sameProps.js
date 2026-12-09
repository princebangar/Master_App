/**
 * "Did anything the user can SEE change?" for React.memo on form pieces (a text field, a photo box).
 * Functions are treated as equal: the forms' handlers only call stable setters (`set('name', t)`), so an older copy does the same thing.
 * React elements (an icon passed as `left` / `right`) are compared by reference; plain objects and arrays by their contents.
 */
const isElement = v => !!v && typeof v === 'object' && '$$typeof' in v;

export const sameValue = (a, b) => {
  if (a === b) return true;
  if (typeof a === 'function' && typeof b === 'function') return true;
  if (isElement(a) || isElement(b)) return false;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) return false;
    return ka.every(k => sameValue(a[k], b[k]));
  }
  return false;
};

export const sameProps = (prev, next) => {
  const keys = Object.keys(prev);
  if (keys.length !== Object.keys(next).length) return false;
  return keys.every(k => sameValue(prev[k], next[k]));
};
