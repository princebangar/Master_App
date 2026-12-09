# Food slice 1: the money path

Contract: the Frontend (`Frontend/src/services/api/index.js`, Food and DeliveryV2 modules). Paths are under `/api/v1/food`.
Money: the customer's bill stays rupees + `round2` (core/pricing); everything new in the ledger and the earnings wallets is integer paise.

## Frontend endpoints covered

Customer, signed in as USER
- `POST /orders/calculate` (already existed)
- `POST /orders` (idempotent: `Idempotency-Key`, or the same body from the same customer within 10 s) -> `{ order, razorpay }`
- `POST /orders/verify-payment` -> `{ order, payment: { paymentId } }`
- `GET /orders` -> `{ data: [...], meta: { total, page, limit, totalPages } }` (the app normalises this to `orders` + `pagination`)
- `GET /orders/:id` (includes the handover code while the order is live, rider name/phone once accepted, live rider location)
- `PATCH /orders/:id/cancel`, `PATCH /orders/:id/instructions`, `PATCH /orders/:id/ratings`

Payment gateway
- `POST /payments/webhook` (no sign-in; HMAC over the raw body): `payment.captured`, `order.paid`, `payment.failed`, `refund.processed`; other events are acknowledged and ignored.

Public browsing (no sign-in), under `/restaurant`
- `GET /restaurant/restaurants`, `/restaurant/restaurants/:idOrSlug`, `/:idOrSlug/menu`, `/:idOrSlug/outlet-timings`, `/:idOrSlug/item-extras`
- `GET /restaurant/deals` (live coupons, `data.allOffers`)
- `GET /search/unified` (restaurants and dishes, `matchType: restaurant|food`)
- `GET /restaurant/categories/public` (already existed)

Restaurant, signed in as RESTAURANT
- `GET /restaurant/orders`, `GET /restaurant/orders/:id`, `PATCH /restaurant/orders/:id/status`
  (`preparing` on a new order = accept and start; `ready_for_pickup`; `cancelled_by_restaurant` = reject with full refund)

Rider, signed in as an approved food DELIVERY_PARTNER
- `PATCH /delivery/availability` (online/offline + location)
- `GET /delivery/orders/available`, `GET /delivery/orders/current`, `GET /delivery/orders/:id`
- `PATCH /delivery/orders/:id/accept|reject|reached-pickup|confirm-pickup|reached-drop|complete|status`
- `POST /delivery/orders/:id/verify-drop-otp`, `POST /delivery/orders/:id/collect/cash`, `GET /delivery/orders/:id/payment-status`
- `GET /delivery/wallet`, `/delivery/earnings`, `/delivery/trip-history`

## Rules worth knowing
- Order status table: `engines/commerce/orders/orderStatus.js`; every change is one conditional update (`transitionOrder`).
- Placing: the cart is priced again from the live menu at that moment. If the app sends a `pricing.total` that differs by more than 50 paise: 409 `PRICE_CHANGED` with the new total.
- Cash and wallet orders are live at once; online orders are `pending_payment` (hidden from the restaurant and the customer's list) until the payment is verified or the webhook arrives. Whichever comes first wins; the other does nothing. The amount captured must equal the total.
- Payment after cancel: if the money arrives for an order that was cancelled, it is refunded in full, once.
- Coupon use: counted when the order is real (cash/wallet at placement, online on payment) and given back on any cancellation, once.
- Cancel/refund: the restaurant, admin or system always refund in full. The customer is refunded in full before the kitchen starts; while it is `preparing` the food (items + GST) is not refunded; after `ready_for_pickup` the customer cannot cancel. Refunds go to the wallet or back through the gateway and are capped at what was captured.
- Dispatch: when the restaurant accepts, up to 3 nearby on-duty riders are offered the order; the first accept wins (one conditional update). Declines and 60 s timeouts offer the next riders; nobody is offered twice. A rider holds one delivery at a time.
- Delivery: needs the customer's 4-digit code (5 tries). Cash is collected before completing and joins the rider's cash-in-hand.
- Settlement on delivery (idempotent, also swept by a job): restaurant = food (+GST if prices exclude it) (+packaging if the restaurant's) - restaurant-funded discount - commission (`commissionPercent` on the restaurant, default none); rider = stamped `riderTotalPayout` (incl. tip); platform = the remainder, which can be negative.
- Jobs: dispatch sweep (15 s), settlement backlog (60 s), expire stale orders (unpaid online 30 min, unanswered 15 min).

## Not supported (and why)
- Cart sync: the apps keep the cart on the device and send it with the order; no server cart exists in the frontend contract.
- `razorpay_qr` payment method and `POST /delivery/orders/:id/collect/qr` (payment-link collection): needs a payment-link integration; answers 501 for the rider route, 400 for the method.
- `POST /delivery/wallet/withdraw`, `/wallet/deposit/order`, `/wallet/deposit/verify` (501), and `GET /delivery/pocket-details|emergency-help|cash-limit|earning-extras/active`: payouts/cash-deposit and admin-configured rider content are a separate slice.
- Rider account endpoints (OTP login, register, profile, bank details, support tickets) and restaurant account/menu/finance endpoints: auth and onboarding slices.
- `PATCH /restaurant/orders/:id/prescription`, `POST /restaurant/orders/:id/resend-notification`: pharmacy and notification slices.
- `GET /food/user/wallet`, top-up and referral endpoints: the customer wallet slice. This slice only pays from and refunds to that wallet.
- Post-delivery refunds (support/admin) and admin order endpoints: admin slice. The refund helper is ready; the policy and screens are not.
- Realtime sockets and push notifications: orders expose everything a poll needs (`GET /orders/:id`); sockets and FCM come with the notifications slice.
- Restaurant `slug`s are derived from the name (no stored slug field), so two restaurants with the same name share a slug; use the id.

## Frontend response shapes not fully pinned down
- `GET /delivery/orders/available` returns `{ data, orders, meta }`; the rider screens were not traced line by line.
- Restaurant detail/menu item shapes follow the fields stored on the existing models; the apps tolerate missing fields.
- Ordering by distance in the restaurant list is not done server-side (distance is returned when `lat`/`lng` are sent).
