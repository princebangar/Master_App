# Food journey report (end to end, public HTTP API only)

Test: `tests/food.journey.http.test.js`. One app, one in-memory replica set, steps run in order and share state. The only
things created straight in the database are the super admin account and the fake payment gateway. Every other actor (admin,
restaurant owner, riders, customer) acts through the same routes the apps call. One clock hook (`now`) is moved forward 25 h
before the withdrawals so the 24 h bank-change hold after sign-up can pass.

## Steps

| # | Step | Result |
|---|------|--------|
| 1.1 | Admin login route, /me | PASS |
| 1.2 | Zone create + detect | PASS |
| 1.3 | Fee settings (platform fee, GST, platform-fee GST, COD limit, free-delivery rule), delivery pay band | PASS |
| 1.4 | Business settings (+ public view), platform service radius, restaurant-withdrawal setting | PASS |
| 1.5 | Rider cash limit | PASS |
| 1.6 | Platform coupon | PASS |
| 1.7 | Cancellation policy set by the admin | PASS: admin reads/sets the policy (`/food/admin/order-cancellation`), versioned and audited; see `docs/cancellation-policy-notes.md` |
| 2.1-2.3 | Restaurant: OTP, document + photo upload, register, pending (no tokens, hidden), shown in admin pending list | PASS |
| 2.4-2.5 | Admin approves + sets commission; owner signs in by OTP | PASS |
| 2.6-2.9 | Timings, service radius (platform ceiling holds), profile + photo, category, add-on, dishes with sizes, open/close, own coupon | PASS |
| 3 | Admin approves pending category, add-on, dishes; customers see the menu only after | PASS |
| 4 | Two riders: OTP, documents, pending, admin approves, bank details, go on duty with location | PASS |
| 5.0 | Customer sign-in by OTP | NOT SUPPORTED (`test.todo`): no customer login route exists. The customer row + token are created directly (documented workaround) |
| 5.1-5.4 | Address in zone, browse, search, deals, quote priced from settings, coupon quote, bad coupon reason, forged total refused | PASS |
| 6.2 | Order A cash + platform coupon, full trip (accept, reached-pickup, confirm-pickup, reached-drop, customer OTP, collect cash, complete), status progress seen by customer, rating once | PASS |
| 6.3 | Order B online (verify): customer cancels before accept, full gateway refund once | PASS |
| 6.5 | Order C online paid by webhook (+ replay), restaurant coupon, delivered by rider 2 | PASS |
| 6.6 | Order D: restaurant rejects, full refund | PASS |
| 6.7 | Order E: customer cancels while cooking, refund = total minus food | PASS |
| 6.8 | Order F cash: rider hands back, not offered again, other rider delivers | PASS |
| 6.9 | Rider cash limit blocks new cash work, lifts after cash is handed in | PASS (after fix, see bug 1) |
| (c) | Wallet order / wallet top-up | NOT SUPPORTED (`test.todo` 8.10): no customer wallet top-up route |
| 7.1-7.3 | Settlement per order in integer paise, commission at the percentage in force, restaurant wallet = food - commission, rider wallets, platform share, whole ledger balanced, cash account nets to 0 | PASS |
| 7.4 | Escrow empty once every online order is delivered or refunded (the food of a cancelled-while-cooking order is now settled to the restaurant) | PASS |
| 7.5 | Each coupon used exactly once, not given twice | PASS |
| 7.6 | Restaurant + rider withdrawals, admin processes one and rejects one, balances and ledger consistent, admin minimum applies | PASS (after fix, see bug 2) |
| 7.7-7.9 | Admin orders tabs (delivered / canceled / restaurant-cancelled), detail without secrets, dashboard, transactions report, customer totals, sidebar badges, audit log | PASS |
| 8.1-8.8 | Platform fee, GST, delivery band, free-delivery (global + per restaurant override), restaurant radius, COD limit, coupon pause, accepting-orders switch and reject/approve each change behaviour | PASS |
| 8.9 | Cancellation policy changes the refund (fee + 50% food charge quoted, taken exactly, later edit does not touch the order) | PASS |

## Real bugs found

1. **Rider cash limit was never enforced.** `finance.cashLimit` is documented as "most platform cash a partner may hold before
   new cash work is refused", but only the display (`/delivery/cash-limit`) and the withdrawal hold-back used it; a rider over the
   limit could keep accepting cash orders. FIXED: `dispatch.accept` refuses a NEW cash order with 409 `CASH_LIMIT_REACHED`
   when the rider's cash in hand is at or over the limit (prepaid orders and a repeat accept of an order already held are fine).
   Unit test: `src/verticals/food/domains/delivery/__tests__/cashLimit.test.js`.
2. **The admin "restaurant withdrawal setting" was a dead switch.** `PUT /food/admin/restaurant-withdrawal-setting` stored
   `restaurant_withdrawal` in `food_admin_config`, which nothing read: the real minimum comes from `finance.minimumWithdrawal`, and
   `isEnabled` was ignored. FIXED: saving a minimum also sets `finance.minimumWithdrawal` (whole rupees, at least 1; schema cap
   now 100000 to match the registry) and a restaurant withdrawal is refused (403 `WITHDRAWALS_DISABLED`) when `isEnabled` is false.
   Unit test: `src/verticals/food/domains/partner/__tests__/withdrawalSetting.test.js`.

## Gaps left (not built)

- Customer OTP sign-in route (no customer login exists at all).
- Customer wallet top-up route (so no wallet order or wallet refund can be driven over HTTP; wallet payment is covered by `tests/food.orders.http.test.js`).

Changed by the cancellation policy work: when a customer cancels while the food is cooking they get everything back except the food (default policy), and that food money is now paid to the restaurant that cooked it instead of staying in escrow (7.2-7.4 updated).

## Files

- Added: `tests/food.journey.http.test.js`, `docs/food-journey-report.md`,
  `src/verticals/food/domains/delivery/__tests__/cashLimit.test.js`, `src/verticals/food/domains/partner/__tests__/withdrawalSetting.test.js`
- Changed: `src/verticals/food/domains/delivery/dispatch.service.js`, `src/verticals/food/domains/admin/settings.admin.routes.js`,
  `src/verticals/food/domains/partner/partnerFinance.service.js`
