import { logger } from '../../platform/logger/logger.js';

/**
 * What the admin chose about notifications, as the push rules see it. Core knows nothing about where a vertical keeps
 * these choices: a vertical registers a provider at start-up (food reads its admin config), and with none registered
 * everything is on and the built-in words are used.
 *
 *   allowed(channelKey)  -> false only when the admin switched that notification off
 *   template(status)     -> { enabled, title, message } the admin wrote for a customer order status, or null
 *
 * Never throws and never blocks a push on a settings problem: a failed lookup means "on, default words".
 */
let provider = null;

export const setPushPreferences = (p) => { provider = p || null; };

export const pushAllowed = async (channelKey) => {
    if (!provider?.allowed || !channelKey) return true;
    try { return (await provider.allowed(channelKey)) !== false; } catch (err) {
        logger.error(`push preference lookup failed for ${channelKey}: ${err.message}`);
        return true;
    }
};

export const pushTemplate = async (status) => {
    if (!provider?.template) return null;
    try { return (await provider.template(status)) || null; } catch (err) {
        logger.error(`push template lookup failed for ${status}: ${err.message}`);
        return null;
    }
};

/** `{orderId}` and `{reason}` in an admin-written line. Unknown placeholders are left as typed. */
export const fillTemplate = (text, values = {}) => String(text || '').replace(/\{(\w+)\}/g, (m, k) => (values[k] !== undefined && values[k] !== null ? String(values[k]) : m));
