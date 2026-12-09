import { getPushService } from './push.js';
import { logger } from '../../platform/logger/logger.js';

/**
 * A one-off push + inbox row to one partner about their own account: an admin decision on a rider, a withdrawal that moved, the outlet
 * switched to "not accepting orders". Best effort: it never fails the admin action it describes (a problem is only logged).
 *   tellAccount('DELIVERY_PARTNER', riderId, { title, message, link, kind, key })
 * `key` makes the dedupe key (same key twice = one push); `kind` goes to the app as data.type; `data` is extra data for the app (`partner`: which
 * partner sign-in a tap on the notification opens when nobody is signed in).
 */
export const tellAccount = async (type, id, { title, message, link = '', kind = 'account', key = '', data = {} }, { push = getPushService } = {}) => {
    if (!id || !title) return null;
    try {
        return await push().deliver({ type, id: String(id) }, {
            title, message: String(message || '').slice(0, 200), link, category: 'account',
            dedupeKey: `account:${kind}:${String(id)}:${key || Date.now()}`, data: { ...data, type: kind },
        });
    } catch (err) {
        logger.error(`account notice (${kind}) to ${type}:${id} failed: ${err.message}`);
        return null;
    }
};

/** Words for a withdrawal that moved: the person told is the owner of the wallet. */
export const payoutWords = (action, { amountPaise = 0, reason = '', reference = '' } = {}) => {
    const rs = `Rs ${Math.round((Number(amountPaise) || 0) / 100)}`;
    return {
        approve: ['Withdrawal approved', `Your withdrawal of ${rs} was approved and will be paid out soon.`],
        process: ['Withdrawal paid', `Your withdrawal of ${rs} was paid${reference ? ` (reference ${reference})` : ''}.`],
        reject: ['Withdrawal rejected', `Your withdrawal of ${rs} was rejected${reason ? `: ${reason}` : ''}. The amount is back in your wallet.`],
    }[action] || null;
};
