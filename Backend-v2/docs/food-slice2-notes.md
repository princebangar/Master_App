# Food slice 2: restaurant partner and rider, everyday work

Contract: the Frontend (`Frontend/src/services/api/index.js` and `auth.js`, `modules/Food` restaurant pages, `modules/DeliveryV2`). Paths are under `/api/v1`.
Money: the restaurant and rider wallets, payouts and the cash deposit are integer paise (core/ledger + core/wallet); the app sees rupees with two decimals.

## Frontend endpoints covered

Sign-in (no token), `/food/auth`
- `POST /restaurant/request-otp`, `POST /restaurant/verify-otp` (answers `needsRegistration`, `pendingApproval` (+`isRejected`, `rejectionReason`), or `{ accessToken, refreshToken, user, restaurant }`)
- `POST /restaurant/web-login/request-otp | resend-otp | verify-otp` (email + password, then a code to the phone on file, with a signed `ticket`)
- `POST /delivery/request-otp`, `POST /delivery/verify-otp` (same three outcomes; `deliveryPartner` carries the form back for a rejected rider)
- `POST /refresh-token` -> `{ accessToken, refreshToken }` (the refresh token is NOT rotated: the app keeps only the new access token), `POST /logout`, `GET /me` (restaurant: `{ user, restaurant }`, rider: `{ user }`). Admin and customer tokens pass through to their own handlers on the same paths.
- `POST /fcm-tokens/save | mobile/save`, `DELETE /fcm-tokens/remove/:token`

Restaurant, `/food/restaurant` (sign-up routes need no token, the rest RESTAURANT)
- Sign-up: `POST /register` (multipart, needs a phone proven by a code a moment ago), `POST /upload-attachment` (folders `pan|gst|fssai|documents|kyc|bank` are stored privately)
- Profile: `GET /current`, `PATCH /profile`, `DELETE /profile/account`, `POST /profile/phone/request-otp | verify`, `POST /profile/profile-image | menu-image | cover-images | menu-images`
- Operations: `PATCH /availability`, `PATCH /dining-settings`, `GET|PUT /outlet-timings`, `GET|PUT /service-radius`, `GET|PUT /tax-settings`, `GET /commission`, `GET|PUT /documents`
- Menu: `GET|POST /categories`, `PATCH|DELETE /categories/:id`, `GET /menu`, `POST /foods`, `PATCH|DELETE /foods/:id`, `GET|POST /item-extras`, `PATCH|DELETE /item-extras/:id`
- Offers: `GET|POST /my-deals`, `PATCH /my-deals/:id/status`, `DELETE /my-deals/:id`, `GET|PUT /bogo-offer`, `GET|PUT /freebie-offer`
- Money: `GET /finance`, `POST /withdraw`, `GET /withdrawals`, `GET /earnings/daily`
- Feedback and help: `GET /reviews`, `GET /complaints`, `GET /restaurants/:id/reviews` (public), `GET|POST /support/tickets`, `GET /support/tickets/:id`
- Notifications (all three roles): `GET /food/notifications/inbox`, `PATCH /food/notifications/:id/read`, `DELETE /food/notifications/:id`, `DELETE /food/notifications/inbox/all`

Rider, `/food/delivery` (sign-up needs no token, the rest an approved food DELIVERY_PARTNER)
- `POST /register` (multipart, bracket fields like `documents[drivingLicense][number]` understood)
- `GET /profile`, `PATCH /profile`, `PATCH /profile/details`, `PATCH /profile/bank-details` (JSON or multipart), `POST /profile/photo-base64`, `DELETE /profile/account`, `GET /referrals/stats`
- `GET /wallet` (`?type=withdrawal|deposit|payment|bonus&limit=` filters the transactions), `POST /wallet/withdraw`, `POST /wallet/deposit/order`, `POST /wallet/deposit/verify`
- `GET /earnings`, `GET /trip-history`, `GET /pocket-details`, `GET /cash-limit`, `GET /emergency-help`, `GET /earning-extras/active`
- `GET|POST /support-tickets`, `GET /support-tickets/:id`
- QR cash payment: `POST /orders/:id/collect/qr`, `GET /orders/:id/payment-status`, `POST /orders/:id/collect/cash` (takes the link back first), `PATCH /orders/:id/complete` (refused while a QR payment is open); webhook event `payment_link.paid` on the existing `/payments/webhook`.

Files, any signed-in account: `POST /uploads/image` (multipart `file`, `folder`) -> `{ url, publicId }`; `GET /files/public/...`; `GET /files/private?key&exp&sig` (signed, 10 minutes).

## Rules worth knowing
- Sign-up is gated: the one-time code for an UNKNOWN number grants a 30-minute single-use "phone proof" that `register` consumes; a form refused for any reason gives it back. Without it anyone could register a shop or rider for a number they do not own. The code (core/otp) is stored hashed, single use, 5 guesses, 30 s between requests, 5 an hour per number.
- Pending/rejected accounts never get tokens. A rejected restaurant or rider signs in to see the reason and can send the form again (same phone and name), which puts it back to `pending`.
- Uploads are judged by their bytes (JPEG, PNG, WebP, GIF, PDF); SVG/HTML are refused. Identity documents (PAN, GST, FSSAI, Aadhaar, licence, UPI QR of a rider) are stored under `private/` and leave the server only as 10-minute signed links. A profile can only point at files this server stored (an outside link is a 400).
- A partner can change only an allow-list of profile fields (no `status`, `commissionPercent`, `rating`, login phone). Changing the payout account holds withdrawals for 24 hours. Compliance documents are not edited in place: a change is kept as a pending `documentReview` and the outlet keeps trading.
- Menu: a new dish, category or add-on is `pending` until an admin approves; changing what a dish IS (name, photo, veg/non-veg, category) re-queues it, a price/stock edit applies at once. Add-on edits wait in `draft` while customers are still charged `published`. Everything is scoped by the token's restaurant id; another restaurant's id is a 404.
- Coupons made here are `restaurantScope: selected`, `createdByRole: RESTAURANT` (the restaurant funds them); codes are unique platform-wide (409); a used coupon can be paused, not deleted.
- Withdrawals (core/wallet/payout.js): exact rupees to paise (no more than 2 decimals, no exponent, no strings like `1e3`), smallest amount is the `finance.minimumWithdrawal` setting (default 100), one request waiting per account (a double tap makes one), the amount leaves the wallet at once and goes back if an admin rejects. A rider's withdrawable balance is the wallet minus the cash still in their hand. `resolvePayout(id, 'approve'|'process'|'reject', ...)` is what the admin screens call; every step is one conditional update and replays do nothing.
- Cash deposit: the gateway decides what was paid (status `captured` and the exact amount); the app's `amount` is ignored; one payment settles one deposit; cash in hand never goes below zero.
- QR: the link is for the order's exact total; a part payment leaves the order pending; paid means method `razorpay_qr`, money in escrow (ledger `gateway -> escrow`), rider cash-in-hand unchanged; switching to cash cancels the link first and refuses cash if it was already paid.
- Sessions: access + refresh tokens in the format the apps already use; refresh tokens are stored hashed (`auth_sessions`), revoked on logout, phone change and account closing. Old refresh tokens issued by the old backend are not known here and will be refused once (the person signs in again).
- The auth middleware remembers an account for 15 s, so a rejected/closed account can use its access token for up to 15 s more.

## Settings added (core/settings registry)
`finance.minimumWithdrawal` (rupees, default 100), `support.emergencyNumbers` (rider emergency screen). Cash limit is the existing `finance.cashLimit`.

## Not supported (and why)
- `PATCH /restaurant/menu` (save the whole menu document), `GET|POST|PUT|DELETE /restaurant/combos`, `/restaurant/bulk-upload` (+ template), `GET /restaurant/analytics`: answer 501. Combos need price-allocation rules that were not specified; bulk upload needs a spreadsheet parser; the old whole-menu save is replaced by the per-dish and per-category endpoints, which the pages that exist now use.
- `PATCH /restaurant/orders/:id/prescription`, `POST .../resend-notification`: pharmacy and notification slices (unchanged from slice 1).
- `POST /delivery/reverify`: 501. A rejected rider cannot hold a token; they apply again from the sign-up form.
- `GET /food/delivery/referrals/stats` returns the count of approved referrals and the reward setting; paying the reward is not built.
- `GET /earning-extras/active` always answers `{ activeOffer: null }`: no incentive programme (hotspots/targets) exists yet.
- `/qc/partner/*` (quick-commerce and medical partner sign-up, `Frontend/src/modules/partner`) belongs to the quick-commerce vertical, not food.
- SMS delivery: no provider is wired. In production `request-otp` answers 503 until a sender is plugged into `core/otp` (`createOtpService({ sender })`); locally set `OTP_FIXED_CODE`. Push (FCM) tokens are stored; nothing sends pushes yet.
- Email/password: only passwords hashed with `core/identity/password.js` (scrypt) verify. Hashes the old backend stored with bcrypt cannot be checked (no bcrypt library); until they are re-set those owners use the phone code.
- Rider phones are matched as the stored 10-digit string; older rows saved with a country prefix would not be found by phone.
- Files are on local disk (`UPLOAD_STORAGE_ROOT`); a bucket needs a storage adapter with the same four functions (`put`, `signedUrl`, `readPrivate`, `readPublic`). Anonymous sign-up uploads are rate-limited and type-checked but never garbage-collected if the form is abandoned.
- Bank account numbers are stored as typed (the owner's screens prefill them); field encryption needs a key-management decision.
- Restaurants cannot delete the platform-owned categories; a category an admin made global (`globalizedAt`) is read-only for the restaurant (`canEdit: false`).

## Response shapes not fully pinned down
- Rider `pocket-details`, `trip-history`, `wallet.transactions` were filled from the field names the pages read (`trip.deliveryEarning`, `tx.amount/status/date`, ...); the pages were not traced line by line.
- `restaurant/finance` follows the fields `HubFinance.jsx` reads (`currentCycle.{start,end,orders,estimatedPayout,netAvailable,minimumWithdrawalAmount}`, `pastCycles.orders`, `restaurant.{name,restaurantId}`); cycles are Monday to Sunday, Indian time.
- Restaurant images come back as `{ url, publicId }` objects (what the pages read) although the model stores plain strings.
- `complaints` is the list of 1-2 star restaurant ratings; there is no separate complaints collection.
- `/restaurant/current` returns the restaurant under `data.restaurant`; `/food/auth/me` returns it as both `data.user` and `data.restaurant`.
