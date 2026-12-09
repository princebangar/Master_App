/**
 * "That request is gone": a silent push that makes the partner / rider app take down its floating card, notification and ring for one request
 * (taken by someone else, cancelled, or answered on another device). No inbox row and no words: the user is shown nothing.
 * `kind` is how the phone knows it: 'order' (key = order id), 'ride' (ride id), 'job' (booking id). Never throws.
 */
export const closeRequest = async (push, type, ids, { kind, key }) => {
    const targets = [...new Set((ids || []).filter(Boolean).map(String))].map((id) => ({ type, id }));
    if (!targets.length || !key) return null;
    try {
        return await push.enqueue?.(targets, { title: '', message: '', dataOnly: true, ttlSeconds: 60, data: { type: 'request_closed', kind, key: String(key) } });
    } catch { return null; }
};
