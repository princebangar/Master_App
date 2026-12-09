import { getPushService } from '../../../../../core/notifications/push.js';
import { logger } from '../../../../../platform/logger/logger.js';

/**
 * Tell a restaurant owner what the admin decided about something they sent: an outlet, a change to an outlet, an item, a category or an add-on.
 * One inbox row (the bell in the app) and one push to the owner's phones. It never fails the admin's decision: a problem here is only logged.
 */
const WHAT = {
    zone: { noun: 'Zone', link: '/zones', fresh: (n) => `${n} is approved. You can place outlets in it now.`, edit: (n) => `${n} is updated.` },
    outlet: { noun: 'Outlet', link: '/outlets', fresh: (n) => `${n} is approved. Open it from My outlets and start taking orders.` },
    'outlet-changes': { noun: 'Outlet changes', link: '/outlets', fresh: (n) => `Your changes to ${n} are now live.` },
    dish: { noun: 'Item', link: '/inventory', fresh: (n) => `${n} is now live on your menu.`, edit: (n) => `${n} is updated on your menu.` },
    category: { noun: 'Category', link: '/inventory', fresh: (n) => `${n} is now live on your menu.`, edit: (n) => `${n} is updated on your menu.` },
    documents: { noun: 'Documents', link: '/documents', fresh: (n) => `${n} are approved and now on file.` },
    addon: { noun: 'Add-on', link: '/inventory', fresh: (n) => `${n} can now be added to your items.`, edit: (n) => `${n} is updated.` },
};

export const tellOwner = async (restaurantId, kind, { approved, name = '', reason = '', edit = false, entityId = '', ownerName = '' }, { push = getPushService } = {}) => {
    const w = WHAT[kind];
    if (!w || !restaurantId) return;
    const noun = edit && kind !== 'outlet-changes' ? `${w.noun} changes` : w.noun;
    const label = name || w.noun;
    try {
        await push().deliver({ type: 'RESTAURANT', id: restaurantId }, {
            // the application itself names the partner type (a phone can hold more than one kind of partner account)
            title: kind === 'outlet' && !edit ? (approved ? 'Approved as a Restaurant Partner' : 'Restaurant Partner application not approved') : approved ? `${noun} approved` : `${noun} not approved`,
            message: approved ? (kind === 'outlet' && !edit ? `Hi ${ownerName || 'there'}, ${label} is approved as a Restaurant Partner. ${w.fresh(label).replace(`${label} is approved. `, '')}` : edit && w.edit ? w.edit(label) : w.fresh(label)) : kind === 'outlet' && !edit ? `Hi ${ownerName || 'there'}, your Restaurant Partner application for ${label} was not approved${reason ? `. Reason: ${reason}` : ''}. Tap to fix it and send it again.` : `${label}${reason ? `: ${reason}` : '.'}`,
            link: w.link, category: 'approval', dedupeKey: `approval:${kind}:${entityId || restaurantId}:${approved ? 'yes' : 'no'}:${Date.now()}`,
            data: { type: `${kind}_${approved ? 'approved' : 'rejected'}`, id: String(entityId || restaurantId), partner: 'restaurant' },
        });
    } catch (err) {
        logger.error(`owner notice failed for ${restaurantId}: ${err.message}`);
    }
};
