# Admin-configurable cancellation and refund policy

## What it is

One validated, versioned setting, `orders.cancellationPolicy` (core/settings registry), decides who may cancel an order, when,
and what it costs. It is applied in ONE place: `refundPolicy.evaluateCancellation` (pure) called from
`orderLifecycle.cancelOrder`. Customer cancel, restaurant reject, admin cancel and the stale-order sweep all go through it, and
so does the customer's quote. The **default policy reproduces the old fixed behaviour exactly** (no fee, food kept while
cooking, no cancel once packed), so nothing changes until an admin edits it.

Restaurant, admin and system cancels ignore the policy: full refund, to where it came from (or the wallet if `refundDestination`
is `wallet`).

## Policy fields (stored in integer paise; the panel talks rupees)

| Field | Default | Meaning |
|---|---|---|
| `customerCancelStates` | pending_payment, created, confirmed, preparing | statuses a customer may cancel from (`pending_payment` and `created` are always in; a packed order or one the rider has can NEVER be allowed: that is the engine rule in `orderStatus.js`) |
| `allowAfterAccept` / `afterAcceptWindowMinutes` / `stopWhenPreparing` | true / null (no limit) / false | the three knobs the existing "Order cancellation" page edits (window counted from the restaurant accepting) |
| `freeWindowMinutes` | 0 | minutes after placing in which a customer cancel is free (no fee, food not kept); the last instant is still free |
| `feePercent`, `feeFlat` (rupees) / `feeFlatPaise`, `feeCap` / `feeCapPaise` | 0, 0, none | fee = flat + percent of order total, capped |
| `feeStates` | confirmed, preparing | statuses a fee is charged in (default: only after the restaurant accepted) |
| `restaurantCompensationPercent` | 100 | % of the food value (items + GST) the restaurant is paid when the customer cancels while preparing |
| `compensationBornBy` | customer | `customer` (taken from the refund) or `platform` (customer keeps the money, platform pays the restaurant) |
| `riderAssignedDeliveryFee` | refund | `refund` or `retain` the delivery fee when a rider has accepted the order |
| `refundDestination` | original | `original` method or customer `wallet` |

Order of deduction when the paid amount is too small: restaurant compensation, then retained delivery fee, then the fee. Percentages
are applied to rupee amounts and rounded with `round2`, then converted to paise; a deduction is never more than was paid.

## Endpoints

Admin (all under `/api/v1`):

- `GET /food/admin/order-cancellation` (needs `settings.read`). The page's shape: `{ allowAfterAccept, windowMinutes, stopWhenPreparing, overriddenByMaster, inForce }` plus `policy` (everything, rupees), `effectivePolicy`, `version`, `windowUnlimited`.
- `PUT /food/admin/order-cancellation` (needs `settings.write` AND an all-zones admin). The page's body `{ allowAfterAccept, stopWhenPreparing, windowMinutes }` works unchanged; any other policy field may be sent, unsent fields keep their value. Optional `version` (refuses with 409 `POLICY_CHANGED` if the policy changed since), optional `reason`. Unknown fields, out-of-range numbers, NaN, objects/arrays/booleans for numbers, `delivered`/`picked_up`/packed in the state list, rupee+paise together, flat fee above cap: all 400, nothing saved.
- `GET /food/admin/order-cancellation/history` (audit rows).
- `GET /platform/settings/cancellation/overview` (the Master > Cancellation Policy page was calling a route that did not exist) and the existing generic `GET/PUT /platform/settings/:key[/explain]` now also work for `orders.cancellationPolicy`. The Master page's three keys (`orders.cancelAfterAccept`, `cancelWindowMinutes`, `cancelStopWhenPreparing`) are laid over the policy when set (that is what `overriddenByMaster` reports).
- Every change writes an audit row (`cancellation_policy.update`, or `settings.set` through the generic route) with before and after.

Customer:

- `GET /food/orders/:id/cancel-quote` returns `{ quote: { allowed, code, message, until, freeUntil, free, paid, fee, restaurantCompensation, deliveryFeeKept, totalDeduction, refundAmount, refundDestination, policyVersion } }`. Show it BEFORE the confirm.
- `GET /food/orders/:id` now carries the same object as `order.cancellation` (the customer app already reads `order.cancellation.allowed` / `.until` for its countdown), plus `cancellationPolicyVersion`, and after a cancel `cancellationCharges` (rupees).
- `PATCH /food/orders/:id/cancel` response gains `charges` next to the existing `refund`; a refused cancel is 409 with `CANNOT_CANCEL` or `CANCEL_WINDOW_CLOSED`.

## How it stays correct

- **Snapshot.** At placing, the effective policy is copied onto the order (`cancellationPolicy: { version, hash, policy }`). Cancellation is judged by that copy, never by today's setting. Orders from before this feature have no snapshot and use the shipped default. The hash also covers the Master keys, which carry no version.
- **Versioning.** The store stamps `version = previous + 1` with a conditional write; the caller cannot set it; concurrent saves: one wins, the other gets 409.
- **Decision and cancel are one update.** `cancellationResult` (integer paise: paid, refund, fee, compensation, retained delivery fee, uncollected, destination, from-status, policy version) is written in the same atomic update that cancels the order. `transitionOrder` got an `onlyFrom` option: if the restaurant moved the order on between the read and the write (customer cancel vs restaurant accept), nothing matches, the cancel re-reads and decides again on the real status. Exactly one winner; only the winner refunds/settles.
- **Money.** Refund goes through the existing reserve-then-move `refundPayment` (new `destination` option; wallet destination credits the customer wallet and posts escrow -> customer). What the cancellation kept is settled once by `settleCancellation`: ledger `cancel:<orderId>` (escrow debit; platform credit for fee + retained delivery fee; restaurant credit for compensation), a separate `cancel-comp:<orderId>` platform -> restaurant posting when the platform bears the compensation, and a keyed restaurant wallet credit. Escrow nets to zero per order. `finishCancellations` (run by `expireStale`) re-drives a cancel whose refund/settlement was cut short by a crash.

## Existing assertions deliberately changed

- `tests/food.journey.http.test.js` 7.2, 7.3, 7.4: the food of order E (customer cancelled while cooking) used to stay in escrow forever, unpaid to the restaurant. Under the default policy (100% of the food, customer-borne) it is now settled to the restaurant at cancellation: restaurant balance is higher by that food, escrow ends at 0. 1.7 and 8.9 (were `test.todo`) are real tests.
- `docs/food-journey-report.md` updated to match.
- Nothing else in the old suites needed to change (the pure refund tests still pass through the kept `cancellationRefund`).

## Files

New: `src/core/settings/cancellationPolicy.js`, `src/verticals/food/domains/orders/cancellationPolicy.service.js`, `src/verticals/food/domains/admin/cancellation.admin.routes.js`, tests `src/core/settings/__tests__/cancellationPolicy.test.js`, `src/verticals/food/domains/orders/__tests__/refundPolicy.test.js`, `tests/food.cancellation.http.test.js`.
Edited (small, surgical): `core/settings/registry.js` (new key), `core/settings/resolver.js` (versioned write, `ifVersion`), `engines/commerce/orders/transition.js` (`onlyFrom`), `engines/commerce/orders/order.model.js` (`cancellationPolicy`, `cancellationResult`), `orders/refundPolicy.js` (rewritten), `orders/orderLifecycle.service.js` (cancelOrder, settleCancellation, finishCancellations, snapshot at createOrder, refund destination), `orders/customerOrders.service.js`, `orders/orders.routes.js`, `admin/admin.routes.js` (mount), `admin/settings.admin.routes.js` (overview, zone guard, 409 mapping), `tests/food.journey.http.test.js`, `docs/food-journey-report.md`.

## Gaps and caveats (honest list)

- **Cash on delivery:** nothing was paid, so a fee or customer-borne compensation cannot be collected; it is recorded as `cancellationResult.uncollectedPaise` and not charged (no debt/blocked-COD mechanism was built). A platform-borne compensation is still paid to the restaurant.
- A retained delivery fee goes to the platform; the rider is NOT paid for the wasted trip from it (no rider payout rule exists for cancelled orders).
- A packed order, or one the rider has, can never be made customer-cancellable (engine rule, `orderStatus.js` test). Not a policy knob.
- The "Order cancellation" page shows 5 when there is no limit (`windowMinutes: stored ?? 5`, and `windowUnlimited: true` is also returned); saving from that page therefore sets 5 minutes. The Master overview returns `windowMinutes: null` for no limit, which that page prints as "null min" (the Frontend was not touched).
- The page edits the global policy only. Vertical/zone overrides of the policy work through the generic route and are honoured at placing (resolved at the restaurant's zone), but no panel screen sets them.
- Clearing the policy override (value null) deletes the row, so the next set restarts at version 1; the hash on the order still tells the two apart.
- The customer app UI to display the fee before the confirm button was not built (Frontend not touched); the data is there.
- `orders.holdSeconds` is in the registry but not implemented by the backend (pre-existing).
- A refund to the wallet for a Razorpay order leaves the money with the platform (a liability to the customer); the ledger records it as escrow -> customer.
- The explicit admin refund route (`POST /orders/:id/refund`) is unchanged: it refunds an explicit amount and ignores the policy.
