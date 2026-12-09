# Customer sign-in, profile and wallet top-up

Paths, bodies and answers match what `Frontend/src/services/api` (authAPI, userAPI), the user auth pages, Profile, EditProfile and Wallet read. All under `/api/v1`.

## Sign-in (no separate sign-up: the first correct code creates the account)

| Call | Body | Answer (`data`) |
|---|---|---|
| `POST /food/auth/user/request-otp` (also `/auth/unified/request-otp`) | `{ phone }` | `{ phone, expiresInSeconds, resendAfterSeconds }`. Same answer for known and unknown numbers (no account enumeration) |
| `POST /food/auth/user/verify-otp` (also `/auth/unified/verify-otp`) | `{ phone, otp, name?, ref?, fcmToken?, platform? }` | `{ accessToken, refreshToken, user, isNewUser, needsNamePrompt }` |
| `POST /food/auth/refresh-token` | `{ refreshToken }` | `{ accessToken, refreshToken }` (the refresh token is not rotated, same as the other roles) |
| `POST /food/auth/logout` | `{ refreshToken, fcmToken? }` | `null`. Revokes the session, removes that device token |
| `GET /food/auth/me` | | `{ user }` |

Phone is compared as its last 10 digits (`+91`, spaces and a leading 0 are the same person). Name from verify is kept only when the account has none; the app sets it afterwards with `PATCH /food/user/profile`. `ref` is a referral code (recorded as `referredBy` if it is a real active customer's code; reward payout is not part of this slice).

Refresh, logout and `/me` share their paths with the restaurant, rider and admin routers; each router handles its own roles and passes the rest on (`next('router')`).

Blocked (`isActive:false`) customers get 401 "account is deactivated" at verify (no session issued), 401 at refresh, and 401 on every request (the auth middleware already re-checks; the admin block also revokes sessions). Deleted accounts behave the same.

## Profile (`/food/user/profile`, USER token)

- `GET` -> `{ user }`; `PATCH { name, email, phone, dateOfBirth, anniversary, gender, profileImage }` -> `{ user }`. Only those fields are editable; role, isActive, wallet, push tokens are unreachable from a body. A `phone` equal to the current number is accepted (the edit form always sends it); a different one is a 400 `PHONE_CHANGE_NEEDS_OTP`.
- Phone change: `POST /profile/phone/request-otp { phone }` (code goes to the NEW number), `POST /profile/phone/verify-otp { phone, otp }` -> `{ user }`. Taken numbers are 409.
- `POST /profile/profile-image` multipart field `file` -> `{ profileImage, user }`. Content-sniffed JPG/PNG/WebP/GIF only. `profileImage` in a PATCH must be a link this server issued (or the current value or empty).
- `DELETE /profile` -> `{ deleted:true }`. Refused (409) while an order is in progress (`ORDER_IN_PROGRESS`) or the wallet holds money (`WALLET_BALANCE`). Otherwise the account is anonymised (`deletedAt`, `isActive:false`, phone replaced by `deleted:<id>`, name/email/image/tokens/addresses cleared), every session is revoked, and the number can sign up again as a new customer.
- Push tokens: `POST /fcm-tokens/save`, `POST /fcm-tokens/mobile/save`, `DELETE /fcm-tokens/remove/:token` now also accept USER tokens (stored on `fcmTokens` / `fcmTokenMobile`, max 10, de-duplicated). Login with `fcmToken` also stores it.

## Wallet (`/food/user/wallet`)

- `GET /wallet` -> `{ wallet: { balance, referralEarnings, transactions[] } }` (newest first; each `{ id, type, amount, status, title, description, metadata, razorpayOrderId, razorpayPaymentId, createdAt }`; reference keys and signatures are never returned).
- `GET /wallet/transactions?page&limit` -> `{ transactions, pagination }`.
- `POST /wallet/topup/order { amount }` -> `{ razorpay: { key, orderId, amount (paise), currency }, amount }`. Amount: number or plain decimal string, Rs 1 to Rs 50,000, at most 2 decimals. The amount is stored with the gateway order (`wallet_topups`, integer paise).
- `POST /wallet/topup/verify { razorpayOrderId, razorpayPaymentId, razorpaySignature, amount? }` -> `{ wallet: { balance }, amount, balance, alreadyCredited }`. The `amount` the app sends is ignored. Credited only if the order is this customer's, the signature matches, and the gateway itself reports the payment `captured` for that order and the stored paise (not `authorized`).

Once-only: wallet move keyed `topup:<paymentId>` (existing `customerWallet.credit`), unique index on a payment id across wallets (a payment on another wallet is 409), ledger posting `wallet-topup:<paymentId>` (gateway debit, customer credit, integer paise). Parallel and repeated verifies credit once. A different payment id on an already paid order is 409.

## One-time codes (dev fixed code, production rules)

- `OTP_FIXED_CODE` (1234 in `.env`) is used by every flow that goes through `core/otp` (customer, restaurant, restaurant web login, rider, partner phone change, customer phone change) when set and not production. `config.otp.fixedCode` is already dropped in production by `env.js` (boot also refuses it); `otp.js` additionally checks `!config.isProd` itself.
- Production without a real SMS sender: `defaultSender` throws 503 and no usable code is left behind.
- 4 to 6 digit codes validate everywhere. Tightened: a code must be digits only (a string or number); arrays, objects and `"1234; junk"` are 400s.
- Admin forgot-password is an email flow with its own 6-digit code. Unchanged for the page; the reset route now accepts 4 to 6 digits and, in dev only, the fixed code, but only for an account that really requested a reset.

## Not done / decisions to confirm

- No SMS provider exists in the platform. Production customer login will answer 503 until a sender is wired into `createOtpService({ sender })`.
- Deleting is refused with wallet balance > 0 (product decision: strand no money). Change in `customerProfile.service.js` if you would rather forfeit or pay out.
- Email is not unique across customers and is not verified.
- `/food/user/fee-settings`, `/food/user/referrals/*` and referral rewards on first sign-up are not built here.
- Top-up orders that are never paid stay in `wallet_topups` as `created`; no reconciliation job for a paid-but-never-verified payment (a webhook handler for `payment.captured` of wallet top-ups would close this).
