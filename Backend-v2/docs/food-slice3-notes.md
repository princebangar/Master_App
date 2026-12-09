# Food slice 3: admin panel API and landing / CMS

Contract: the Frontend (`Frontend/src/services/api/index.js` `adminAPI`, `supportAPI`, `platformSettingsAPI`, `Food/pages/admin`, `LandingPage`). Paths are under `/api/v1`.
Code: `src/verticals/food/domains/admin/` (routes), `src/verticals/food/domains/landing/` (CMS / landing), and new core parts
`core/identity` (admin accounts, permissions, password hashing), `core/audit`, `core/content` (CMS models, HTML cleaning),
`core/notifications/mailer.js`. Slice 2's `core/auth/sessions`, `core/wallet/payout`, `core/support/tickets` and
`core/notifications/inbox` are reused, not duplicated.

## Rules every admin route follows
- Behind `auth.authenticate` -> role ADMIN/SUPER_ADMIN -> `loadAdmin` (re-reads the account on EVERY request: deactivate, demote or change a password and the old token stops working at once) -> `need('<resource>', 'read'|'write')`. Resources and the `resource.read|write` format are the ones the panel already uses (`foodAdminAccess.js`). `tests/admin.guards.http.test.js` walks every registered route and proves: no token = 401, no permission = 403, read-only = 403 on every write.
- Levels: `platform_superadmin` (token role SUPER_ADMIN), `food_superadmin`, `subadmin` (only its permissions, and only inside its `food_zone_ids` when set: restaurants, orders, dishes, add-ons, dining and zones are all zone-filtered).
- Every state-changing action writes an `audit_logs` row (who, what, record, before/after, ip, request id). Secret-looking keys are redacted, long values cut. Read at `GET /food/admin/audit-logs`.
- Input: zod on every body; query values are only used as strings/numbers/ObjectIds (never as objects), search text is regex-escaped, page size is capped (orders 100, lists 1000), ids must be 24-hex.
- Decisions (approve, reject, cancel, toggle, withdrawal steps) are single conditional updates: a double click or two admins at once change the state once, the second gets `changed: false`, and only one audit row exists.
- Money: entered in rupees, accepted only as a number or a plain decimal string with at most two decimals (no `[100]`, `'1e3'`, NaN), turned into integer paise, applied through keyed wallet/ledger writes (replay-safe), and guarded against double clicks by `Idempotency-Key` or, without it, an identical body from the same admin within 10 s.
- Secrets (Razorpay, SMS, mail password, Maps server key) are stored in `platform_profile` / third-party settings with `select:false`, returned only as bullets + last 4 characters, ignored when re-saved masked, changed only by a super admin, and never written to the audit log.

## Endpoints covered

Auth (public or admin-token only)
- `POST /food/auth/admin/login` -> `{ accessToken, refreshToken, user }` (5 wrong passwords lock 15 min; wrong password and unknown email look the same)
- `POST /food/auth/admin/signup` (needs a one-time invitation code, sent as `inviteCode` or the panel's `otp` field; email-bound, 3-day expiry, single use even under a race; access comes from the invitation, never from the request)
- `POST /auth/admin/forgot-password/request-otp`, `POST /auth/admin/forgot-password/reset` (6-digit code, 10 min, 5 tries, ends all sessions)
- `GET /food/auth/me`, `POST /food/auth/refresh-token` (slice 2's session store: a good refresh token gives a new access token; logout, password change and deactivation revoke it), `POST /food/auth/logout`: answer for ADMIN tokens and fall through (`next('router')`) for every other role, so slice 2 can mount the same paths for riders/restaurants/customers
- `PATCH /auth/admin/profile`, `POST /auth/admin/change-password`

Admin accounts (`/food/admin/admin-management`): `GET permissions`, `GET assignable-zones`, `GET|POST admins`, `GET|PATCH|DELETE admins/:id`, `POST invites`. No self-edit/delete, only accounts below your own level, no granting what you do not hold.

Dashboard and search: `GET /food/admin/dashboard-stats` (period, zoneId), `GET sidebar-badges` (`counts`), `GET global-search`.

Restaurants: `GET restaurants` (+ `?status`, `search`, `zoneId`), `GET restaurants/pending`, `GET restaurants/:id`, `GET restaurants/:id/insights`, `POST restaurants`, `PATCH restaurants/:id`, `PATCH :id/approve|reject|status|location`, `PUT :id/portal-password`, `GET|PUT :id/service-radius`, `GET|PUT service-radius/settings`, `GET|PUT :id/free-delivery`, `GET|PUT :id/bogo-offer`, `GET|PUT :id/freebie-offer`, `restaurant-commissions` (bootstrap, list, get, create, patch, toggle, delete; percentage only, kept in step with `restaurants.commissionPercent`), `restaurants/reviews`, `restaurants/complaints` (+PATCH; tickets whose category says restaurant/complaint).

Menu: `categories` (list, create, patch, toggle, approve, reject, make-global, delete; two levels), `foods` (list, create, patch, delete, `pending-approvals`, approve, reject, `bulk-approve`), `item-extras` (list, patch, approve, reject, delete).

Orders: `GET orders` (tabs: pending, accepted, processing, food-on-the-way, delivered, canceled, restaurant-cancelled, payment-failed, refunded, offline-payments; search; dates; cancelledBy), `GET orders/:id`, `GET orders/export` (CSV, formula-safe, 5000 row cap), `PATCH orders/:id/status`, `POST orders/:id/cancel`, `POST orders/:id/refund`, `GET orders/:id/rider-candidates`, `PATCH orders/:id/assign-rider`, `PATCH orders/:id/unassign-rider`. `DELETE orders/:id` answers 409: orders are financial records.

Delivery partners: `delivery/join-requests`, `delivery/partners` (list), `delivery/:id`, `PATCH delivery/:id/approve|reject|capabilities`, `PATCH|DELETE delivery/partners/:id` (delete = soft remove, blocked while a delivery is live, `?force=1` when money is on the account), `delivery/wallets`, `delivery/withdrawals` (+PATCH approve/process/reject through core/wallet/payout), `POST delivery/bonus`, `delivery/bonus-transactions`, `delivery/earnings`, `GET|POST delivery/cash-limit-settlements` (a rider handing in cash), `delivery/commission-rules` (CRUD + status, bands cannot overlap), `delivery/zone-surge`, `delivery/reviews`, `delivery/support-tickets` (+stats, PATCH), `GET|PATCH delivery-cash-limit` (Master setting `finance.cashLimit`), `GET|PUT delivery-emergency-help`.

Customers: `GET customers`, `GET customers/:id`, `PATCH customers/:id/status` (also ends their sessions), `PATCH customers/:id/cod-block`.

Offers: `GET|POST deals` (coupons), `PATCH deals/:id/cart-visibility`, `PATCH deals/:id/status`, `DELETE deals/:id`.

Zones: `GET|POST zones`, `GET zones/detect?lat&lng`, `GET|PATCH|DELETE zones/:id` (polygon needs 3+ points that enclose an area and do not cross; circle needs centre+radius; a zone with restaurants cannot be deleted).

Pricing and fees: `GET|PUT fee-settings` (delivery fee, platform fee, GST, free-delivery rule, COD limit, packaging), `GET|PATCH monetization-mode` (super admin), `GET|PUT referral-settings`, `GET|PUT restaurant-withdrawal-setting`.

Business / platform settings: `GET|PATCH business-settings` (JSON, or the panel's multipart `data` + logo files), public `GET business-settings/public`, `GET|PATCH map-settings`, `/platform/settings/profile` (GET, PATCH, `POST profile/test/:kind` = format check only), `/platform/settings/catalogue|resolve|:key/explain|:key (PUT)|cache/invalidate|zones/:module`.

Finance: `GET|PATCH withdrawals` (restaurants), `GET finance/ledger`, `GET finance/summary` (also checks debits = credits), `GET finance/accounts/:account/:id`, `GET reports/restaurants|transactions|tax|tax/:id`, `GET audit-logs`.

Support and safety: `GET|PATCH support-tickets`, `GET|PATCH contact-messages`, `GET safety-emergency-reports` + `PUT :id/status|priority` + `DELETE`.

Notifications: `GET|POST notifications/broadcast`, `DELETE notifications/broadcast/:id` (one inbox row per recipient, retry-safe, 100k cap), `GET notifications/fssai-expired`.

Dining: `dining/categories` (CRUD), `dining/restaurants` (list, `PATCH` settings + categories).

CMS and landing: `GET|PUT /food/admin/pages-social-media/:key` (terms, privacy, privacy_restaurant, privacy_delivery, about, refund, shipping, cancellation, help_support, any other snake_case key), public `GET /food/pages/:key`, public `GET /common/landing-page/settings`, admin `GET|PATCH /admin/landing-page/settings` (hero, links, contact, FAQs, policy HTML), `/food/showcase-items` (banners; `landing/categories`, `landing/explore-more`, `home-promotion`, `landing/settings`, `multiple`, `:id/link-restaurants`; visitors see only live items, the panel sees all), `GET|PATCH /food/hero-banners/landing/settings`. Stored HTML is cleaned (`core/content/sanitizeHtml`: scripts, handlers, javascript:/data: URLs, iframes, svg, forms, comments removed).

## Not supported, and why
- Restaurant document change reviews (`restaurants/document-reviews`, `:id/document-review/approve|reject`): the restaurant side that creates a `documentReview` is slice 2.
- `restaurants/:id/menu` (embedded legacy menu sections) and `restaurants/:id/combos` CRUD: combos are dishes with `isCombo` (use `foods`); the legacy embedded menu is not carried forward.
- `price-adjustments*`, `foods/:id/standing-adjustment` (global formulation pricing): a separate pricing engine that does not exist yet.
- Medical / pharmacy (`medical/*`, `prescriptions*`, `drug-licences*`): other vertical.
- `delivery/earning-extras*`, `earning-extra-history*`, `earning-extra-completions/check` (rider incentive programme): no incentive engine yet. `delivery/:id/capabilities` accepts and ignores the value (food only).
- Platform-wide admin accounts (`/platform/admins*`), home-content, master coupons/orders/users/support inbox, app services, referral overview, platform P&L, commission overview, incentive rules, petpooja settings / sync logs, feedback-experiences: cross-vertical or integration screens; not food slice work. `platform/settings` profile/registry routes ARE covered.
- Refund request queue (`getRefundRequests` / `processRefund` do not exist in the Frontend api layer): refunds are issued directly with `POST orders/:id/refund`; there is no customer-initiated refund request flow yet.
- Support chat in real time: tickets support one admin reply plus status; sockets belong to the notifications/realtime slice.
- Push notifications: a broadcast is stored and delivered to each recipient's in-app inbox; FCM sending is a TODO (no sender exists).
- Restaurant commission of type "amount": settlement only applies percentages, so it is refused instead of saved and ignored.
- Business-settings logos work with multipart (`data` + `logo|favicon|restaurantLogo|deliveryPartnerLogo`); showcase items accept one image (`file|image|files`) or an `imageUrl`.

## Cross-slice facts
- Restaurant portal passwords set here are **scrypt** hashes (`core/identity/password.js`, `scrypt$N$r$p$salt$hash`). The model comment says bcrypt but no bcrypt package is installed; the restaurant web-login in slice 2 must verify with `verifyPassword`. Legacy bcrypt hashes cannot be verified here.
- Rider/restaurant/customer accounts rejected or deactivated here lose access through the existing account resolvers (15 s cache).
- `PlatformProfile` gained `brand.restaurantLogoUrl`, `brand.deliveryPartnerLogoUrl`, `business.region`; `FoodRestaurant.diningSettings` gained `categoryIds`, `primaryCategoryId`; `food.module.js` got one import, one spread of `createAdminMounts(...)` at the head of the mounts, an `xssExempt` list and an `admin` option for injecting a mailer in tests.
- Mounts added: `/v1/food/auth/admin`, `/v1/auth/admin`, `/v1/food/auth/me|refresh-token|logout`, `/v1/food/admin`, `/v1/food/admin/business-settings/public`, `/v1/platform`, `/v1/common/landing-page`, `/v1/admin/landing-page`, `/v1/food/pages`, `/v1/food/showcase-items`, `/v1/food/hero-banners`. If slice 2 mounts the same exact path as one of these, the registry refuses to boot (by design); share the path by mounting a router there that calls `next('router')` for roles it does not own, as the admin ones do.

## Response shapes not pinned down line by line
Verified against the page code: login/me, dashboard-stats, orders list/detail, restaurants list, restaurant commissions, categories, foods/pending-approvals (`requests`, `hasMore`), item-extras (`addons`), customers (`customers`/`users`, `user`), delivery lists/wallets/withdrawals/cash settlements (`pagination.pages`), zones (`zones`), fee-settings (`feeSettings`), business/map settings, broadcast (`items`), support tickets (`tickets`), contact messages (`reviews`), dining, pages-social-media, landing settings, showcase items (`banners`/`categories`/`items`). Taken from the API layer only (page not traced): reports/tax detail, finance views, safety reports, rider-candidates, restaurant insights.

## TODO
- Field-level encryption for the stored integration secrets (today: `select:false`, masked, super-admin only, never audited).
- A real mail transport behind `core/notifications/mailer` (forgot-password codes are generated but the default mailer sends nothing and logs a warning without the code).
- FCM push for broadcasts; sockets for live order alerts.
- Per-rider cash limit overrides in the wallets list (today the platform/food value is used).
- Admin-controlled cancellation fees (still `TODO(product)` in `refundPolicy.js`).
- A first-admin command for production (`scripts/seedAdmin.js` is dev-only; in production create the first super admin from a shell, then invite the rest).
