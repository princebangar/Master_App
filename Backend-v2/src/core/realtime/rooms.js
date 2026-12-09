/**
 * Room names, in one place. A socket is put into its rooms by the server from the verified token, never from anything
 * the client sends; the join-* events a client emits can only ask for rooms this file would have given it anyway.
 *
 *   user:<id> restaurant:<id> rider:<id> driver:<id> worker:<id>   one account (rider = food delivery partner, driver = taxi driver, worker = home-services worker)
 *   role:<ROLE>                            everyone of a role (broadcasts)
 *   order:<mongoId>                        the people of one order (customer, restaurant, assigned rider, admins)
 *   order-alias:<order_id>                 same, for clients that track by the display id ("ORD-...")
 *   admin                                  every signed-in admin
 *   admin:orders | admin:support           admins who may read that section
 *   admin:orders:zone:<zoneId>             zone-limited sub-admins get their zones only
 */
export const rooms = Object.freeze({
    user: (id) => `user:${id}`,
    restaurant: (id) => `restaurant:${id}`,
    rider: (id) => `rider:${id}`,
    driver: (id) => `driver:${id}`,
    worker: (id) => `worker:${id}`,
    role: (role) => `role:${role}`,
    order: (id) => `order:${id}`,
    orderAlias: (displayId) => `order-alias:${displayId}`,
    admin: 'admin',
    adminSection: (section) => `admin:${section}`,
    adminSectionZone: (section, zoneId) => `admin:${section}:zone:${zoneId}`,
});

/** The room that holds one account of `role`. Admin accounts have no personal room. */
export const accountRoom = (role, id) => ({
    USER: rooms.user, CUSTOMER: rooms.user, RESTAURANT: rooms.restaurant, DELIVERY_PARTNER: rooms.rider, RIDER: rooms.rider, DRIVER: rooms.driver, WORKER: rooms.worker,
}[String(role).toUpperCase()]?.(id) ?? null);

export const ADMIN_SECTIONS = Object.freeze(['orders', 'support', 'sv_support']);
