# Realtime (Socket.IO) and push (FCM) for food

Everything below works with Redis off (single instance, in-process). With `REDIS_ENABLED=true` and a connected client the
Socket.IO redis adapter is installed so events reach sockets on any API instance.

## Where things live

| Piece | File |
|---|---|
| Event publisher (the only thing services call) | `src/core/realtime/events.js` |
| Event -> socket event/room mapping | `src/core/realtime/dispatcher.js`, `rooms.js`, `orderCopy.js` |
| Socket sign-in (reuses `verifyAccessToken` + `auth.checkAccount`, admin re-read like `loadAdmin`) | `src/core/realtime/socketAuth.js` |
| Generic Socket.IO server (origins, limits, redis adapter, shutdown) | `src/platform/realtime/socketServer.js` |
| Wiring into the API process | `apps/api/realtime.js` (called from `apps/api/server.js`) |
| Food socket handlers (join-*, update-location, resync) | `src/verticals/food/sockets/food.sockets.js`, `food.realtime.js` |
| Rider location rules (validate, throttle) | `src/core/tracking/riderLocation.js`, `src/verticals/food/sockets/riderLocation.service.js` |
| FCM transport (env credentials, fake-able) | `src/core/notifications/fcm.js` |
| Push sender, outbox, retries, token pruning, message shape | `src/core/notifications/push.js` |
| Event -> push rules per role | `src/core/notifications/pushRules.js` |
| Process hook: rules on start, retry sweep job `realtime:push-outbox` (15 s) | `src/core/realtime/realtime.module.js` (registered in `src/registry.js`) |

## Connecting (matches what the apps do)

Default namespace, path `/socket.io/`, same port as the API. Token in `auth: { token }` (customer, restaurant, admin apps),
`?token=` (rider app also sends it) or an `Authorization: Bearer` header. Access tokens only.

Refused with `connect_error` message `unauthorized` (no/bad/expired token, unknown or deactivated account, admin signed out),
`forbidden` (unapproved rider, deactivated admin, unsupported role), `unavailable` (account lookup failed). `err.data = { code, status }`.

Origin: the same rule as the HTTP CORS (`CORS_ALLOWED_ORIGINS`, host suffixes, localhost outside production, no Origin allowed),
applied to polling preflight AND to the websocket upgrade (`allowRequest`).

Limits (env overrides in brackets, all optional): 300 connect attempts / minute / IP (`SOCKET_CONNECTS_PER_MINUTE_PER_IP`),
20 sockets / account (`SOCKET_MAX_PER_ACCOUNT`), 60 events / 10 s / socket (`SOCKET_EVENTS_PER_WINDOW`, `SOCKET_EVENT_WINDOW_MS`;
excess is dropped with `rate_limited`, 5 violations disconnect), 16 KB per packet (`SOCKET_MAX_PAYLOAD_BYTES`), 8 KB JSON per
event (`SOCKET_MAX_EVENT_BYTES`), no binary attachments.

On connect the server puts the socket in its rooms from the token and emits `realtime-ready { role, rooms }`:

| Account | Rooms |
|---|---|
| customer | `user:<id>`, `role:USER` |
| restaurant | `restaurant:<id>`, `role:RESTAURANT` |
| rider | `rider:<id>`, `role:DELIVERY_PARTNER` |
| admin | `admin`, `role:ADMIN`, `admin:orders` / `admin:support` if the admin may read them; a zone-limited sub-admin gets `admin:orders:zone:<zoneId>` per zone instead |
| per order | `order:<mongoId>` or `order-alias:<order_id>` after `join-tracking` (customer, restaurant, assigned rider, admins in zone) |

## Events the client sends

| Event | Who | Reply |
|---|---|---|
| `join-restaurant <id>` | restaurant (own id only) | `restaurant-room-joined {room, restaurantId}` |
| `join-delivery <riderId or orderId>` | rider | `delivery-room-joined` (own id, or an order they hold) |
| `join-tracking <orderId>` / `leave-tracking` | order's customer, its restaurant, its assigned rider, admins | `tracking-joined {orderId, orderMongoId}`; `join_denied {event}` otherwise (same answer for a missing order) |
| `join-admin-orders` | admin who may read orders | `admin-orders-joined` |
| `update-location {orderId?, lat, lng, heading, speed, accuracy, timestamp}` | assigned rider | ack `{ok, reason?}`; `location_rejected {reason}` for invalid/not assigned |
| `resync` | rider | re-sends open offers as `new_order_available`, then `resync_complete {offers}` |

All of them accept an optional ack callback. Rooms are never taken from client input; the join-* events only confirm what the token already grants.

## Events the server sends

| Event | To | When / payload |
|---|---|---|
| `new_order` + `play_notification_sound` | `restaurant:<id>` | order becomes visible (paid, or COD/wallet placed). `{orderId (display), orderMongoId, _id, items, itemCount, total, pricing, paymentMethod, paymentStatus, restaurantName?, customerName, createdAt}` |
| `admin_new_order` + `play_notification_sound` | `admin:orders` (+ zone room) | same payload |
| `order_status_update` | customer, restaurant, assigned rider, order room, admins | every committed status change: `{orderId, orderMongoId, orderStatus, status, previousStatus, note, title, message, deliveryState.currentPhase, riderId, at}`. Also fired (same status) with `note:'rider assigned'` when a rider accepts. The pending_payment -> created step goes to the customer and admins only |
| `order_cancelled`, `order_ready` | `rider:<id>` | cancelled under them / ready for pickup |
| `new_order_available` + `play_notification_sound` | each offered `rider:<id>` | offer written: `{orderId, orderMongoId, restaurantName, restaurantLocation, total, paymentMethod, expiresAt, dispatch:{status:'unassigned'}}` |
| `order_claimed {reason:'taken'}` | the other offered riders | someone accepted |
| `order_offer_expired` and `order_claimed {reason:'expired'}` | the rider whose offer timed out | sweep expired it (the app clears alerts on `order_claimed`) |
| `delivery_drop_otp {orderId, orderMongoId, otp, message}` | `user:<id>` only | rider marks reached-drop |
| `location-update {orderId, orderMongoId, lat, lng, heading, bearing, speed, timestamp, riderId}` | `order:<id>` (orderId = mongo id) and `order-alias:<order_id>` (orderId = display id), so the id the client joined with is echoed | accepted rider location |
| `rider_location_update` | `admin:orders` (+ zone) | same position for the admin monitor |
| `payment_confirmed`, `refund_processed` | `user:<id>` + order room | after the payment/refund is recorded |
| `support_ticket_created` | `admin:support` | new ticket |
| `support_reply` | the owner's room | staff reply saved |
| `admin_notification {title, message, broadcastId}` | `role:<ROLE>` rooms (ALL/CUSTOMERS/RESTAURANTS/DELIVERY) or the named accounts (CUSTOM) | admin broadcast (the apps refresh their inbox on it) |
| `admin_badges_changed {keys}` | admins of the section | keys use the `/admin/sidebar-badges` names (`orders`, `offlinePayments`, `userSupportTickets`, `deliverySupportTickets`); a hint to refetch |
| `server_shutting_down` | everyone | graceful shutdown |

## When events are emitted (never for something that did not commit)

- Order status: `engines/commerce/orders/transition.js` calls `announceTransition` only after the conditional `findOneAndUpdate` has
  matched. A refused or repeated transition (`changed: false`) announces nothing.
- New order / payment confirmed: the lifecycle's `afterConfirmedPayment` hook (now defaulting to `announceOrderPlaced`).
- Refund: at the end of `finish()` in `refundPayment`, after the order row and the ledger are written.
- Dispatch: offers after the `$push` of `offeredTo` succeeded; accept after the winning update; release after it; expiry in the sweep.
- Support: after the ticket is saved / the reply is written.
- Inside a Mongo transaction use `events.buffer()`: `flush()` after the commit, `discard()` on rollback. Nothing in the code base
  wraps these changes in a multi-document transaction today (each is one conditional update), so the transition path publishes directly.
- Each subscriber sees events in publish order, one at a time. `publish` never throws and never waits.

## Push (FCM)

Credentials only from the environment: `FIREBASE_SERVICE_ACCOUNT_JSON` (raw or base64 JSON) or `FIREBASE_SERVICE_ACCOUNT_PATH`
(`GOOGLE_APPLICATION_CREDENTIALS` as a fallback). `PUSH_ENABLED=false` switches it off. Without credentials (and always when
`NODE_ENV=test`) the transport is log-only: nothing is queued and the inbox row is still written. Invalid JSON disables push and the
log never contains the value.

Flow: domain event -> `pushRules` -> `deliver()` writes the inbox row (`notify`, deduped by event key) then queues a `push_outbox` job and
sends it in the background -> FCM `sendEach` over every device of the account (web + mobile tokens). Per result:
unregistered/invalid token -> pruned from the owning account; transient (unavailable, quota, network) -> kept and retried by the
`realtime:push-outbox` job with 30 s x 2^n backoff (cap 1 h, 6 attempts, then `dead`), only for the devices still owed; anything
else -> dropped. Jobs are claimed with a lease so two instances never send the same job; finished jobs expire after 7 days.

Message shape (what `firebaseMessaging.js` / `firebase-messaging-sw.js` read): `notification {title, body, imageUrl?}` plus string
`data {title, body, notificationId, category, type, orderId, orderMongoId, targetUrl, link, click_action, image, imageUrl, role}`;
Android/web high priority and a TTL (offers: 60 s).

| Trigger | Audience | targetUrl |
|---|---|---|
| order placed | restaurant | `/restaurant/orders/<mongoId>` |
| order status (confirmed ... delivered, cancelled) | customer; on cancel also the restaurant (unless it cancelled) and the assigned rider | `/orders/<mongoId>`, `/restaurant/orders/<mongoId>`, `/delivery` |
| rider offer | each offered rider | `/delivery` |
| payment confirmed, refund processed | customer | `/orders/<mongoId>` |
| support reply | ticket owner | role home |
| admin broadcast | the broadcast audience (same filter as the inbox rows), 200 accounts per job | none |

Device tokens are read from `fcmTokens` / `fcmTokenMobile` on the customer, restaurant and rider documents, i.e. what
`/v1/fcm-tokens/save|mobile/save` and the verify-otp calls store.

## Endpoints touched

`POST /api/v1/food/admin/notifications/broadcast` now also pushes (and sends `admin_notification`), response gains `broadcast.pushJobs`.
`PATCH /api/v1/food/admin/support-tickets/:id` and `/delivery/support-tickets/:id` with `adminResponse` now notify the owner. No new REST routes.

## Not matched / gaps

- **Admin orders page and rider `useLocationSharing` connect without a token** (`pages/admin/orders/OrdersPage.jsx`, `hooks/useLocationSharing.js`).
  They are refused (by design); the frontend must pass `auth: { token }` like `useAdminDispatchSocket` does. Until then the admin new-order ring
  on that page and socket location sharing from that hook do not work (the rider's other hook, `useDeliveryNotifications`, does send a token).
- `/qc` namespace (quick commerce admin) is not served; only food and the default namespace.
- `manual_assignment_update` is not emitted: this backend has automatic offers only, no manual-assign flow yet.
- Rider position is also stored by `PATCH /food/delivery/availability`, but that REST path does not broadcast. Customers get live
  positions only from the socket `update-location` (the apps also mirror to Firebase RTDB; that is the client's).
- Admin Status Monitor and delivery-boy map read Firebase RTDB, not sockets; `rider_location_update` / `admin_badges_changed` are new events with no
  frontend listener yet (the sidebar still polls every 60 s).
- Support "chat": there is no chat domain yet, so only ticket created / staff reply are live. Customer -> support messages have no endpoint.
- Refund: only refunds made by the app's own refund path announce; a late `refund.processed` webhook that flips a pending refund does not.
- Push `targetUrl` values for customer (`/orders/<id>`) and support are best guesses of the app routes; restaurant/delivery ones follow the hooks.
- Rider location throttle and the per-IP / per-account socket counters are in-process (fine behind sticky sessions; with several instances
  each instance enforces its own budget).
- `apps/worker` does not exist yet; the push retry sweep runs as a module job inside the API process scheduler. It is safe to move to a worker
  (jobs are leased).
- `env.js` was not edited (other agents were in it): FIREBASE_*, PUSH_ENABLED and SOCKET_* are read from `process.env` directly.
