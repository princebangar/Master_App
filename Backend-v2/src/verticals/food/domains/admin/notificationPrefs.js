import { readConfig } from './adminConfig.model.js';
import { setPushPreferences } from '../../../../core/notifications/preferences.js';
import { CHANNEL_KEYS } from '../../../../core/notifications/pushRules.js';

/**
 * The notifications the backend really sends (core/notifications/pushRules.js), as the admin's Notification Channels page
 * lists them, and the customer order-status words the Firebase Notification page edits.
 *
 * Only PUSH (and the in-app inbox row that goes with it) is sent for these events: the system sends no SMS or e-mail for
 * them (SMS is used for sign-in codes only). Two are locked on, because switching them off would stop orders moving:
 * the restaurant's new-order alert and the rider's delivery request.
 *
 * Stored in food_admin_config: `notificationChannels` = { [channelKey]: { push: boolean } },
 * `pushTemplates` = { [orderStatus]: { enabled, title, message } }.
 */
export const CHANNELS = Object.freeze([
    { key: CHANNEL_KEYS.CUSTOMER_ORDER_STATUS, audience: 'customer', topic: 'Order status updates', description: 'Confirmed, preparing, out for delivery, delivered, cancelled.' },
    { key: CHANNEL_KEYS.CUSTOMER_RIDER_ASSIGNED, audience: 'customer', topic: 'Rider assigned', description: 'When a delivery partner accepts the order.' },
    { key: CHANNEL_KEYS.CUSTOMER_PAYMENT, audience: 'customer', topic: 'Payment received', description: 'When an online payment for an order is confirmed.' },
    { key: CHANNEL_KEYS.CUSTOMER_REFUND, audience: 'customer', topic: 'Refund processed', description: 'When a refund for an order is processed.' },
    { key: CHANNEL_KEYS.CUSTOMER_SUPPORT, audience: 'customer', topic: 'Support replies', description: 'When support answers a ticket.' },
    { key: CHANNEL_KEYS.CUSTOMER_CHAT, audience: 'customer', topic: 'Chat messages', description: 'A message from the rider, the restaurant or support.' },
    { key: CHANNEL_KEYS.RESTAURANT_NEW_ORDER, audience: 'restaurant', topic: 'New order received', description: 'A new order to accept.', locked: true },
    { key: CHANNEL_KEYS.RESTAURANT_ORDER_CANCELLED, audience: 'restaurant', topic: 'Order cancelled', description: 'The customer or an admin cancelled an order.' },
    { key: CHANNEL_KEYS.RESTAURANT_SUPPORT, audience: 'restaurant', topic: 'Support replies', description: 'When support answers a ticket.' },
    { key: CHANNEL_KEYS.RESTAURANT_CHAT, audience: 'restaurant', topic: 'Chat messages', description: 'A message from the customer, the rider or support.' },
    { key: CHANNEL_KEYS.RIDER_NEW_OFFER, audience: 'rider', topic: 'New delivery request', description: 'An order offered to the rider.', locked: true },
    { key: CHANNEL_KEYS.RIDER_ORDER_CANCELLED, audience: 'rider', topic: 'Order cancelled', description: 'An order the rider was delivering was cancelled.' },
    { key: CHANNEL_KEYS.RIDER_SUPPORT, audience: 'rider', topic: 'Support replies', description: 'When support answers a ticket.' },
    { key: CHANNEL_KEYS.RIDER_CHAT, audience: 'rider', topic: 'Chat messages', description: 'A message from the customer, the restaurant or support.' },
]);
export const CHANNEL_BY_KEY = new Map(CHANNELS.map((c) => [c.key, c]));

/** The customer order statuses that send a push, with the words used when the admin wrote none. */
export const TEMPLATE_STATUSES = Object.freeze([
    { status: 'confirmed', label: 'Order confirmed', title: 'Order confirmed', message: 'The restaurant accepted your order.' },
    { status: 'preparing', label: 'Order being prepared', title: 'Preparing your order', message: 'The kitchen has started on your food.' },
    { status: 'ready_for_pickup', label: 'Order ready', title: 'Your order is ready', message: 'Your food is packed and waiting for the rider.' },
    { status: 'reached_pickup', label: 'Rider at the restaurant', title: 'Rider at the restaurant', message: 'Your rider has reached the restaurant.' },
    { status: 'picked_up', label: 'Out for delivery', title: 'Out for delivery', message: 'Your rider has picked up your order.' },
    { status: 'reached_drop', label: 'Rider has arrived', title: 'Your rider has arrived', message: 'Your rider is at your door.' },
    { status: 'delivered', label: 'Order delivered', title: 'Order delivered', message: 'Enjoy your meal!' },
    { status: 'cancelled_by_user', label: 'Cancelled by the customer', title: 'Order cancelled', message: 'Your order was cancelled.' },
    { status: 'cancelled_by_restaurant', label: 'Cancelled by the restaurant', title: 'Order cancelled', message: 'The restaurant could not take your order.' },
    { status: 'cancelled_by_admin', label: 'Cancelled by support', title: 'Order cancelled', message: 'Your order was cancelled.' },
]);
export const TEMPLATE_BY_STATUS = new Map(TEMPLATE_STATUSES.map((t) => [t.status, t]));

const TTL_MS = 15_000;
let cache = null;
export const invalidateNotificationPrefs = () => { cache = null; };
const load = async () => {
    if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
    const [channels, templates] = await Promise.all([readConfig('notificationChannels', {}), readConfig('pushTemplates', {})]);
    cache = { at: Date.now(), value: { channels: channels || {}, templates: templates || {} } };
    return cache.value;
};

export const channelsView = async () => {
    const { channels } = await load();
    return CHANNELS.map((c) => ({ ...c, locked: Boolean(c.locked), push: c.locked ? true : channels[c.key]?.push !== false, sms: null, mail: null }));
};

export const templatesView = async () => {
    const { templates } = await load();
    return TEMPLATE_STATUSES.map((t) => {
        const saved = templates[t.status] || {};
        return { status: t.status, label: t.label, enabled: saved.enabled !== false, title: saved.title || '', message: saved.message || '', defaultTitle: t.title, defaultMessage: t.message };
    });
};

/** Registered once by the food module: the push rules ask these two questions. */
export const registerFoodNotificationPrefs = () => setPushPreferences({
    allowed: async (key) => {
        if (CHANNEL_BY_KEY.get(key)?.locked) return true;
        const { channels } = await load();
        return channels[key]?.push !== false;
    },
    template: async (status) => {
        const { templates } = await load();
        const t = templates[status];
        if (!t) return null;
        return { enabled: t.enabled !== false, title: t.title || '', message: t.message || '' };
    },
});
