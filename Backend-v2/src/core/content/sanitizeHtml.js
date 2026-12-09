/**
 * Cleans the HTML an admin types into a CMS page (terms, privacy, about, landing text) before it is stored, because the
 * apps render it as HTML. It is NOT a general sanitiser; it removes what runs code or loads other pages:
 *   - script, style, iframe, object, embed, link, meta, base, form, svg and math elements (with their contents);
 *   - every `on...=` event attribute;
 *   - `javascript:`, `vbscript:` and `data:` (except data:image) URLs in href/src/action/formaction;
 *   - HTML comments and CDATA (a common place to hide a payload).
 * Plain formatting (p, h1-h6, ul, li, b, i, a, img, table, br ...) is kept. Run twice, the result is the same.
 */
const DANGEROUS_BLOCKS = /<\s*(script|style|iframe|object|embed|noscript|template|svg|math|form|link|meta|base|frameset|frame|applet)\b[\s\S]*?<\s*\/\s*\1\s*>/gi;
const DANGEROUS_OPEN = /<\s*\/?\s*(script|style|iframe|object|embed|noscript|template|svg|math|form|link|meta|base|frameset|frame|applet)\b[^>]*>/gi;
const COMMENTS = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\?[\s\S]*?\?>/g;
const EVENT_ATTRS = /(?<=[\s"'/])on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const URL_ATTRS = /(\s(?:href|src|action|formaction|xlink:href|background|poster)\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;

const safeUrl = (raw) => {
    const url = String(raw ?? '').replace(/[\u0000- \u007f-\u009f]+/g, '').toLowerCase();
    if (/^(javascript|vbscript|livescript|mocha):/.test(url)) return false;
    if (/^data:/.test(url) && !/^data:image\/(png|jpe?g|gif|webp);/.test(url)) return false;
    return true;
};

export const sanitizeHtml = (input) => {
    let html = String(input ?? '');
    let prev;
    do {
        prev = html;
        html = html.replace(COMMENTS, '').replace(DANGEROUS_BLOCKS, '').replace(DANGEROUS_OPEN, '').replace(EVENT_ATTRS, '');
    } while (html !== prev);
    html = html.replace(URL_ATTRS, (m, head, dq, sq, bare) => (safeUrl(dq ?? sq ?? bare) ? m : `${head}"#"`));
    // A tag that is broken open (`<img src=x onerror=...` with no `>`) must not survive into the next element.
    html = html.replace(/<(?![a-zA-Z/])/g, '&lt;');
    return html;
};
