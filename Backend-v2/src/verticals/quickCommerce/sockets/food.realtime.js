import { pushTokens, modelTokenSource } from '../../../core/notifications/push.js';
import { QCSeller } from '../domains/restaurants/restaurant.model.js';
import { QCDeliveryPartner } from '../domains/delivery/deliveryPartner.model.js';
import { createQCSockets } from './food.sockets.js';

/**
 * How food plugs into realtime and push:
 *   - the device-token sources for its two account types (customers' live in core), so push can reach them and prune dead tokens
 *   - the socket handlers, attached by the API process (the module's `attachSockets`)
 */
export const registerQCPushTokens = (registry = pushTokens) => {
    registry.register('RESTAURANT', modelTokenSource(QCSeller, ['fcmTokens', 'fcmTokenMobile']), 'qc');
    registry.register('DELIVERY_PARTNER', modelTokenSource(QCDeliveryPartner, ['fcmTokens']), 'qc');
};

/** The module manifest's `attachSockets(rt)`; returns a function that undoes it. */
export const attachQCSockets = (rt) => {
    const sockets = createQCSockets({ bus: rt.bus });
    rt.onConnection(sockets.onConnection);
    const stop = sockets.onRiderReleased(rt.io);
    return () => stop();
};
