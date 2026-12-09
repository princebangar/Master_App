import { getPushService } from '../../../../../core/notifications/push.js';
import { logger } from '../../../../../platform/logger/logger.js';

/**
 * Tell a store owner what the admin decided about something they sent: a store, or a change to a store. One inbox row (the bell in the app)
 * and one push to the owner's phones. It never fails the admin's decision: a problem here is only logged.
 */
const WHAT = {
    store: { noun: 'Store', link: '/outlets', fresh: (n) => `${n} is approved. Open it from My stores and start taking orders.` },
    'store-changes': { noun: 'Store changes', link: '/outlets', fresh: (n) => `Your changes to ${n} are now live.` },
    documents: { noun: 'Documents', link: '/documents', fresh: (n) => `${n} are approved and now on file.` },
    product: { noun: 'Product', link: '/inventory', fresh: (n) => `${n} is now live in your store.`, edit: (n) => `${n} is updated in your store.` },
    category: { noun: 'Category', link: '/inventory', fresh: (n) => `${n} is now live in your store.`, edit: (n) => `${n} is updated in your store.` },
    zone: { noun: 'Zone', link: '/zones', fresh: (n) => `${n} is approved. Your store can serve from it now.`, edit: (n) => `${n} is updated.` },
};

export const tellOwner = async (restaurantId, kind, { approved, name = '', reason = '', edit = false, entityId = '', ownerName = '' }, { push = getPushService } = {}) => {
    const w = WHAT[kind];
    if (!w || !restaurantId) return;
    const noun = edit && kind !== 'store-changes' ? `${w.noun} changes` : w.noun;
    const label = name || w.noun;
    try {
        await push().deliver({ type: 'RESTAURANT', id: restaurantId }, {
            // the application itself names the partner type (a phone can hold more than one kind of partner account)
            title: kind === 'store' && !edit ? (approved ? 'Approved as a Grocery Partner' : 'Grocery Partner application not approved') : approved ? `${noun} approved` : `${noun} not approved`,
            message: approved ? (kind === 'store' && !edit ? `Hi ${ownerName || 'there'}, ${label} is approved as a Grocery Partner. ${w.fresh(label).replace(`${label} is approved. `, '')}` : edit && w.edit ? w.edit(label) : w.fresh(label)) : kind === 'store' && !edit ? `Hi ${ownerName || 'there'}, your Grocery Partner application for ${label} was not approved${reason ? `. Reason: ${reason}` : ''}. Tap to fix it and send it again.` : `${label}${reason ? `: ${reason}` : '.'}`,
            link: w.link, category: 'approval', dedupeKey: `approval:${kind}:${entityId || restaurantId}:${approved ? 'yes' : 'no'}:${Date.now()}`,
            data: { type: `${kind.replace('-', '_')}_${approved ? 'approved' : 'rejected'}`, id: String(entityId || restaurantId), partner: 'grocery' },
        });
    } catch (err) {
        logger.error(`owner notice failed for ${restaurantId}: ${err.message}`);
    }
};
