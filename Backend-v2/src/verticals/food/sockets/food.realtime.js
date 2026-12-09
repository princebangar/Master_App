import { pushTokens, modelTokenSource } from '../../../core/notifications/push.js';
import { AdminAccount } from '../../../core/identity/admin.model.js';
import { FoodRestaurant } from '../domains/restaurants/restaurant.model.js';
import { FoodDeliveryPartner } from '../domains/delivery/deliveryPartner.model.js';
import { createFoodSockets } from './food.sockets.js';

/**
 * How food plugs into realtime and push:
 *   - the device-token sources for its two account types (customers' live in core), so push can reach them and prune dead tokens
 *   - the socket handlers, attached by the API process (the module's `attachSockets`)
 */
export const registerFoodPushTokens = (registry = pushTokens) => {
    registry.register('ADMIN', modelTokenSource(AdminAccount, ['fcmTokens']));
    registry.register('RESTAURANT', modelTokenSource(FoodRestaurant, ['fcmTokens', 'fcmTokenMobile']));
    registry.register('DELIVERY_PARTNER', modelTokenSource(FoodDeliveryPartner, ['fcmTokens']));
};

/** The module manifest's `attachSockets(rt)`; returns a function that undoes it. */
export const attachFoodSockets = (rt) => {
    const sockets = createFoodSockets({ bus: rt.bus });
    rt.onConnection(sockets.onConnection);
    const stop = sockets.onRiderReleased(rt.io);
    return () => stop();
};
