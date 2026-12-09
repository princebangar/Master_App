# SuperApp: progress archive

Older entries moved from `PROGRESS.md` on 2026-11-26, text unchanged. Search it; do not read it whole.

Old header line: Last updated: 2026-11-26 16:05 (request card + live location coded, see the top of the Log). Earlier: 2026-11-26 14:10 (device test of the support fixes + worker ticket screen, stopped mid-way by the user; cleanup pending). Earlier: 2026-11-26 (UserApk wallet transaction cards + details screen; earlier: Home services: admin sidebar rebuilt; Customers, Reports, Support Tickets backend + admin; UserApk support screens). Earlier text: 2026-11-25 late night (Food device test about 92%; newest entry is "admin form saves"; earlier text on this line: see the newest log entries). Taxi finish and Home services are the next two entries. The older Food-admin status (2026-10-28) is kept unchanged at the bottom under "Archive".

## Where things stand (2026-11-20)

- **Customer app (UserApk):** speed pass done for Food, Dailyneeds and Rides; Services tab switched off; the local-IP release APK is installed on the test phone.
- **Server:** updated to commit `1d282b2` on 2026-11-19 and healthy.
- **Open:** see "Open items" below.

### 2026-11-25 (22:30 - 23:00): full Food order end to end on the phone, security fixes - Food about 94%
All changes below are UNCOMMITTED. Phone: all three apps against the local backend :5055.

**Phone-verified end to end (FOD-10000246, cash):** login (terms checkbox error, wrong OTP error, right OTP; a session from another server is dropped to guest cleanly) -> reorder -> invalid coupon message -> place COD -> **real push + ringing on the partner app in the background** -> partner accept -> rider offer -> accept -> map and route -> pickup with wrong then right order number -> customer live tracking (rider icon, route, ETA, delivery code, rider card; Call opens the dialer chooser) -> wrong delivery code refused -> right code, cash -> delivered; rider rates customer, customer rates restaurant; partner today ₹92; rider wallet ₹20, cash in hand ₹126. Ledger: 126 = restaurant 91.60 + rider 20 + platform 14.40.
**Second order (FOD-10000247, wallet):** pay by wallet -> partner accept -> rider sees "Paid online", accepts -> Navigate opens Google Maps -> customer cancels while preparing (dialog: ₹30 back of ₹126) -> rider gets "Delivery cancelled" at once; wallet 357 - 126 + 30 = 261; ledger restaurant compensation 96.
**Partner combos:** create (validation: price must be under the total), pending approval, delete with confirm.

**Fixed:**
1. Rider **Navigate did nothing** (Android 11+ `canOpenURL` false without manifest queries): `DeliveryApk/src/utils/nav.js` just calls openURL. Phone-verified.
2. Partner **combo total used base prices** (showed ₹160, server uses ₹140): `RestuarntApk` `mappers.js` (`sellPrice`) + `ComboSheet.js`. Phone-verified.
3. **Chat privacy leak (Food + QC):** after an order moved to another rider the first rider could still read new customer messages, and the new rider got 404. Chat services now show each person only their own messages. New `tests/food.ownership.http.test.js` (6 tests: every id endpoint with another customer / restaurant / rider, wrong role, no token) passes.
4. Idempotency: the answer is sent after the key is stored (a quick retry could get a false 409); test added.
5. Three outdated tests updated (partner/delivery app config, data-only new-order push). Full backend suite 3756/3756 (before the chat change; chat, ownership, realtime, config, idempotency re-run after: 82/82).
6. Wallet refund line now names the amount (jest only, not seen on the phone).

**Found, NOT fixed:**
- **Food and QC dispatch ignore location age:** riders "online" with weeks-old positions get the first offers (our live rider waited 85 s and 2 batches). Taxi filters on `lastLocationAt`. Needs a heartbeat in the rider app first (an idle app sent no position for 5 min) and then a server freshness filter.
- **Taxi ride chat has the same leak** (a driver who takes over a ride reads the passenger's chat with the first driver). Test written, saved at scratchpad `taxi-chat-leak-test.patch`, NOT applied or fixed.
- Rider can confirm pickup while the restaurant has not marked the food ready. Food order chat has no screen in any app. Coupon APPLY button stretches when the error shows. Partner app says "check your internet" for a server error. Dev data: rider cash limit is ₹1; old accepted orders keep ringing riders (no timeout).
- UserApk on the phone had been reinstalled at 19:15 with the deployed URL; it was rebuilt for local testing and then rebuilt with the deployed URL again.

### 2026-11-25 (late night, admin form saves) - Food about 92% (admin ~84)
Browser, dev admin; scripts (untracked) in `scripts/admin-crawl/dev/`: `foodsave.mjs`, `foodedit.mjs`, `radd.mjs`, `comm.mjs`, `cleanup.mjs`. All test data was deleted afterwards.
- **Foods (Menu & Food > Add Food):** empty save -> "Please select a restaurant"; Sarwate Paratha Gali + category Main Course + "Admin Test Dish" + base price 80 + timing -> "Food added successfully" (POST /food/admin/foods 201). It saved WITHOUT a photo (admin does not require one; the partner app does). Edit (price 90) -> "Food updated successfully" PATCH 200 (new price not re-read); Delete -> "Food item deleted successfully" DELETE 200, row gone.
- **Add Restaurant (3-step wizard):** Step 1 empty Continue lists every missing/invalid field in one toast (name, owner name, valid email, 10-digit mobile and contact); Step 2 Documents empty -> PAN number/name/image, FSSAI 14 digits/future expiry/image all reported; Step 3 Bank: mismatched account numbers -> "Account numbers do not match"; correct -> POST /food/admin/restaurants 201. The new restaurant shows in the list immediately as Approved + "Taking orders", GST exclusive, Zone **N/A** (the wizard never asks for a zone, although Zone Setup says "Restaurants must belong to a zone") - gap to look at.
- **Restaurant commission:** Add Commission -> pick restaurant -> Percentage 150 -> "Please fix the errors in the form"; 20 -> "Commission created successfully" (POST 201, list row shows 20%); Edit to 25 -> PATCH 200, row 25%; Delete -> DELETE 200. Test restaurant then deleted (DELETE 200, none left).
- Not done in admin: add-ons / brands / combos saves, platform settings saves, restaurant edit page, rider add.

### 2026-11-25 (late night, wallet / coupon / dark mode / delete dialog) - Food about 91% (user ~91)
Phone, UserApk, customer 9111111101.
- **Scheduled order: NOT BUILT for Food.** Checkout has Deliver-to, instructions, tip, payment, bill, Place order and nothing about a delivery time; `CheckoutScreens.js` and the Food order service have no schedule field. It is a missing feature (product decision), not a failed check.
- **Wallet:** Profile shows Orders 49 / Addresses 1 / Wallet ₹357; Wallet screen: Available 357, Added ₹1620, Spent ₹1263 (1620-1263 = 357); history lists credits/debits/refund/referral/admin-cancel entries with dates and ends cleanly. At checkout the wallet option is greyed "Balance ₹357 - not enough" for a ₹564 bill. (Profile "49 orders" vs Orders list "46" is probably Food 46 + other services 3, not checked.)
- **Coupon:** Apply coupon screen lists SUPER50 (50% up to ₹100, on any order); applying it on a ₹524 cart showed "Coupon Applied", -₹100, To Pay ₹464 (the cap works). Not tried: invalid code, first-order-only coupon, min-order coupon.
- **Dark mode:** Profile, Home, Orders, Cart all readable in Dark (cards, chips, bill, buttons); switched back to Light.
- **Delete account:** tap opens "Delete your account? ... This cannot be undone." with Cancel / Delete; Cancel closed it (account NOT deleted).
- Checkout screen also shows UPI option (not paid) and COD preselected.
- Left on the phone: cart has Margherita Pizza (Large) + 2 add-ons with SUPER50 applied (do not place).

### 2026-11-25 (late night, user app checks) - Food about 90%
Phone, UserApk, customer 9111111101.
- **Dish variants + add-ons (Margherita Pizza, Palasia Pizza Co.):** search "Margherita" -> "From ₹183" card; ADD opens a sheet (Choose a size Regular 183 / Medium 321 / Large 459, Add-ons Extra Cheese +40, Jalapenos +25); choosing Large + both add-ons made the button and header ₹524 (459+40+25). Cart line reads "Margherita Pizza (Large)" with "Extra Cheese, Jalapenos"; server bill 524 + delivery 20 + packaging 20 + taxes 0 = To Pay ₹564. Cosmetic gap: the sheet header keeps a struck-through ₹199 (the base price) beside ₹524.
- **Cart from another restaurant:** adding Palasia Pizza replaced the Sarwate Gulab Jamun cart with only a toast ("Your cart now has items from Palasia Pizza Co. only. The earlier ones were removed.") - no confirm dialog (Reorder does ask "Replace your cart?"). Design decision for the user.
- **Closed restaurant (Saket South Express, isAcceptingOrders=false):** search card is dimmed with "CLOSED"; the restaurant page shows "Closed now" chip and "Closed now. This restaurant is not taking orders right now, but you can still look at the menu."; items show a "Closed" button instead of ADD.
- **Voice search UI:** mic opens a sheet (English / Hindi, "Allow microphone", "Type instead"); microphone permission NOT granted (speech cannot be tested by adb). Search box: the clear (X) and mic icons sit very close, a tap on the X at the usual spot opened the mic sheet twice - hit areas worth a look.
- **Reorder** from the cancelled-order details asks "Replace your cart?" with Keep my cart / Replace cart (kept).

### 2026-11-25 (late night, phone verification of the small fixes)
- **Verified on phone:** partner Daily Reports spacing (formula line between the cards and "Sales", 294 - 44 + 30 = 280); rider Profile after a force-stop+relaunch now says "QUICK COMMERCE PENDING APPROVAL" (was "not registered"); UserApk Orders "Active 0" with no open order (the old "Active 1" chip did not reproduce); cancelled order details now say "Cancelled by you: ..." (order FOD-10000245). The note first read "Cancelled by you: Cancelled by customer." - fixed in code to drop a reason that already starts with "Cancelled by" (NOT rebuilt/seen yet). The Order tracking hero line (`cancelNote` in heroSub) is built but not looked at.
- Config files: all three apps hold the deployed URL again. `adb reverse` flipped back to 5000->5000 twice by itself (set to 5055 each time).
- Open: admin Approve dialog showed QC ticked but QC stayed pending for rider 9910009911 (check that path); Home says "Go online to get Food and Quick Commerce requests" even when QC is pending.

### 2026-11-25 (late night, small fixes batch) - all CODE changes, not yet phone-verified unless stated
- **Rider "Quick Commerce not registered" mismatch:** DB shows rider 9910009911 is approved in `food_delivery_partners` but `qc_delivery_partners` is `pending` (the admin approve dialog approved Food only for that rider). The app kept the reason only in memory, so after a restart Profile said "not registered". `DeliveryApk/src/context/AuthContext.js` now asks the link again at startup, so it will read "Quick Commerce pending approval". Open question: the admin Approve dialog showed QC ticked but QC stayed pending - check that approve path separately.
- **Rider Address:** `PersonalDetailsScreen.js` now refuses to empty an address that was on file ("Enter your address"); a rider with no address can still save other fields.
- **Cancelled order detail (UserApk):** `mappers.js` passes `cancelledBy`; `OrderScreens.js` `cancelNote()` leads the refund line with "Cancelled by the restaurant/support/you: <reason>." Jest 171 pass.
- **Tax report:** the two decorative dropdowns (calculate method, tax rate) removed, replaced by a line saying the report is the tax actually charged (browser-checked).
- **Admin header badge:** shows Sub-admin / Food Super Admin / Taxi Super Admin from `adminLevel` instead of always "Super Admin" (syntax only).
- Partner APK with the Reports spacing was building (config temporarily localhost, restore after).

### 2026-11-25 (late night, admin checks) - Food device test about 89% (admin ~78)
Browser, dev admin. New helper scripts (untracked): `scripts/admin-crawl/dev/tax.mjs`, `subadmin.mjs`, `sublogin.mjs`.
- **Zone Setup:** 10 zones, all active; Add zone form opens (name, country, unit km/mi, polygon/circle, draw on map); a zone needs name + drawn boundary. Map drawing itself not exercised.
- **Tax report:** Date filter works (All Time 33971 income / 1314.94 tax / 10 rows; Today -> 0 / 0 / "No Tax Report Generated"). Gap: the "calculate tax" method and "Select Tax Rate" dropdowns do NOT change the totals (18% gave the same 1314.94), and Submit with no rate gives no message. The report is the tax actually charged on orders, so those two dropdowns look decorative. Not fixed.
- **Cash reconciliation, Notification Channels, Complaints (All Tickets), Order help, Withdrawals, Outlet reviews, Restaurant commission (26 rows, 15% default):** all load with sensible data/empty states. No edits done on them.
- **Sub-admin:** Create Subadmin saved (name, email, phone, designation, password, per-section No access/View/Manage). I accidentally picked Taxi "Passengers: View" only; login as that sub-admin landed on Taxi > Passenger Management and every Food page (orders, restaurants, tax) showed "This page isn't part of your access" - scoping works. List shows the access chip; delete asks "Delete admin Test SubAdmin?", then the deleted account can no longer log in. Small gaps: top-right badge says "Super Admin" for a sub-admin; a sub-admin whose only access is Taxi lands in Taxi (fine).
- **BUG FIXED (code):** admin "Deliveryman Reviews" (`/admin/food/delivery-partners/performance`) showed N/A for deliveryman, customer, date and review text on every row (page read `deliveryman/customer/review/submittedAt`, backend sends `subject/customerName/comment/ratedAt`). `DeliverymanReviews.jsx` now maps them (checked in the browser: names, customer, comment "On time", dates show). Backend `engage.admin.routes.js` also returns `subjectId` for the Delivery Boy ID column; that part needs a backend restart (the running one has the old code) and is not yet seen. Same route exists in `quickCommerce/.../engage.admin.routes.js` (not changed).

### 2026-11-25 (late night, offline recovery) - Food device test about 88%
- **Checkout offline recovery:** `UserApk/src/hooks/useQuote.js` now retries a failed price every 5 s (plus the earlier re-price on app return and on screen focus). Phone: offline showed "No internet connection. Trying again..." and a cached cart; after `adb reverse` was restored the app restarted (no crash log) and the cart priced by itself: Item 96 + Delivery 20 + Packaging 10 + Taxes 0 = To Pay 126, "Proceed to Checkout" enabled. Not separately timed on the checkout footer itself (the cart screen was what I saw).
- **Admin Create Admin form:** empty save gives the browser's "Please fill out this field." (validation works). Admin packaging / free-delivery / cashback effects on the user bill were verified earlier tonight.
- **DeliveryApk APK built + installed (18:10), banner verified on phone:** new number 9910009922, OTP 123456, signup Step 1, empty Continue -> red fields plus "Some details are missing or wrong. Scroll up and fix the fields marked in red." above Continue. Rider is left mid-signup (not submitted). Logout confirm dialog works. Config restored to the deployed URL; `adb reverse` was found as tcp:5000->5000 and reset to 5055 (check it every session).
- **New finding (not fixed):** approved rider 9910009911 Profile says "QUICK COMMERCE NOT REGISTERED" although Home says Food and Quick Commerce requests (admin approved Food + QC) - check what the profile badge reads.
- **Still pending:** partner APK with the Reports spacing fix, remaining admin (roles, zones, tax, cash reconciliation) and user (voice, variants, scheduled, delete account) checks.

### 2026-11-25 (night, admin approvals) - Food device test about 87%
**Browser (Playwright script `scripts/admin-crawl/dev/snap.mjs <path> <out.png> [click text | css:selector | fill:selector|text]`; needs `MSYS_NO_PATHCONV=1` in Git Bash and a Windows-style output path).**
- **Rider approval:** the new rider (9910009911) shows in Delivery Partners > Join Requests (name, photo thumbnail, bike); the details modal shows every document number, expiry, vehicle, DOB, emergency contact and bank exactly as typed; Approve dialog lets the admin choose which orders they take (Food preselected; I ticked Quick Commerce too) -> toast "Successfully approved". On the phone "Check status" asks for the OTP and then opens the rider Home (Ready to deliver, Food + Quick Commerce) with 1 notification: signup -> approve -> first login is verified end to end. Small gap: the details modal shows a default avatar, not the uploaded profile photo.
- **Restaurant documents review:** Waiting list shows the requested photos; Reject asks for a reason (rejects with it -> toast); the partner app Home then shows "Documents not approved - PAN photo is blurry..." with "Fix & resend"; the Documents screen shows the reason banner, the partner replaced the PAN photo and "Send again for review" = PUT 200; admin Approve asks "Put ... new documents on file?" -> Confirm -> toast "Approved Sarwate Paratha Gali's documents". Reject -> reason visible -> resubmit -> approve is verified.

### 2026-11-25 (night, later): rider signup + order settings
**Phone-verified (new rider number 9910009911, dummy photos only, OTP 123456).** Logout (with "you are online" confirm), Get started, OTP (auto-submits at 6 digits; I did not use the keyboard's "auto-fill from messages"), service picker (Food + Quick Commerce preselected), Step 1 (name, 18+ date of birth calendar that greys out too-young dates, gender, photo, state/city/address, emergency contact; empty Continue shows an inline error under every field), Step 2 (vehicle type, number format + live "Available" check, model, colour, RC / front / back photos, licence number + expiry calendar that greys past dates, licence photo), Step 3 (Aadhaar, photo, bank, IFSC format, referral, both consents). Submit = POST /food/delivery/register 201, then "Application submitted - reviewed for both businesses (Food, Quick Commerce)". Rider Order settings: "Keep one on" refuses turning off the only enabled service.
**Bug found + fixed in code (not built into an APK yet):** on Step 3 a Submit with errors far above the button did nothing visible (no request, no scroll); `DeliveryApk/src/screens/auth/RegisterFlow.js` now shows "Some details are missing or wrong. Scroll up and fix the fields marked in red." above Continue / Submit on every step.
**Not done.** Admin approval of this new rider (application is pending in the admin panel), the rider's first login after approval, "Use a different number" / Check status buttons. The old rider Imran (9910000003) is logged out of the rider app on the phone.
**Small things seen.** `adb shell input text` with a space-containing string plus TAB can type into the wrong field (my tooling, not an app bug). Rider Home "Refer" entry was not found on the Profile menu (only Order settings, Support, Notifications).

### 2026-11-25 (night): user checkout checks
**Later (partner orders + post-order, phone-verified).** Real COD orders #FOD-10000244 (declined) and #FOD-10000245 (accepted, then cancelled by the customer). Partner: full-screen "New order" alert, View order, Accept (goes straight to Preparing; the partner cannot pick a prep time, the outlet default is used), Decline. User: Order placed screen, Track order (Preparing, road map, progress, bill), Cancel order dialog -> "Cancelled / No payment was taken".
**Bugs fixed.** (1) Partner Decline cancelled the order in ONE tap with a fixed reason ("Kitchen Overloaded"): now a dialog asks for the reason (Kitchen overloaded / Item out of stock / Closing soon) or "Keep the order" (`RestuarntApk/src/context/RestaurantContext.js`, verified on the phone). (2) Reorder from the Orders tab while Home sat on Rides or Services put the items in the Food cart but the Cart screen then showed "empty / Browse Dailyneeds" (the cart is per service): Reorder now switches Home to Food / Dailyneeds first (`OrderScreens.js`; phone-verified from Services mode: cart opens with the 2 dishes, Rs126).
**Found, not fixed.** Cancelled-order detail does not say who cancelled or why (the partner's reason never reaches the customer screen; the notification does carry it). The Orders chip row showed "Active 1" while the only open order was just cancelled. After a force-stop relaunch the Home tab opened on Services once and the reference app jumped to the front once (cause unknown). Navigation back-stack: BACK from a Services list went to Orders and the Home tab then showed the Services list again.

**Phone-verified.** Cart shows "This restaurant is not accepting orders right now" while the outlet is offline and blocks Proceed; with the outlet online the bill is Item 96 + Delivery 20 + Packaging 10 + Taxes 0 = 126. Checkout screen: address, delivery chips (a chip fills the instruction box), tip (No tip / 20 / 30 / 50: total 126 -> 146), payment methods. Place order NOT pressed.
**Bug fixed (verified):** a cart left open kept its old "not accepting" notice after the restaurant opened and the customer came back to the app (it only re-priced on screen focus). `UserApk/src/hooks/useQuote.js` now also re-prices when the app returns to the front (AppState active).
**Found, not fixed.** The UserApk was logged out by itself after a reinstall + relaunch while `adb reverse` pointed at the wrong port (5000 instead of 5055): client.js logs out only on a 401/403 from the refresh call, so the server refused the refresh token; cause not found (suspect: token revoked / rotated by an earlier relaunch). Check `adb reverse --list` before every phone session (it must show tcp:5000 tcp:5055); a wrong mapping makes the app look "Estimate only / log in".

### 2026-11-25 (evening): UserApk top switcher (Food / Rides / Dailyneeds) made fast
**Cause found with a trace (atrace on the phone, main thread), not by guessing.** Every service switch changed `useActiveService()`, and the Orders / Wishlist / Orders-tab screens (mounted behind Home) listen to it, so each switch rebuilt their lists while nobody saw them: about 1,240 native views for the 44 Food orders (2,573 when both Orders and Wishlist changed), spread over 0.8 s of main-thread work. That was the 150 to 300 ms freeze on every "to Food" switch. Hiding tab pages with `display:none` also made Fabric drop and rebuild their native views.
**Fixes (UserApk, all uncommitted).** `navigation/activeService.js`: new `useFocusedService()` (a tab screen that is not open keeps its last service; used by `OrdersList`, `WishlistScreen`, `OrdersTab`). `OrderScreens.js`: order cards drawn 6 first, then 4 every 50 ms (`ProgressiveList`). `components/KeepAlive.js`: a hidden tab page is parked off-screen (`translateX`) instead of `display:none`.
**Measured on the phone, worst frame per switch (gfxinfo, 5 rounds, release build):** Food 150 to 250 ms -> 53 to 65 ms; Dailyneeds 113 to 300 ms -> 34 to 44 ms; Rides 57 to 117 ms -> 69 to 101 ms (a little worse: the Rides page draws for the first time on show, about 47 ms of display-list recording). Views created per switch: 1,240 -> about 20.
**Tried and rejected (measured):** removing `removeClippedSubviews` from the tab ScrollViews (Food 200 ms, Rides 150 ms: keep it); `display:none` hiding after the fix (Food 93 to 150, Daily 57 to 150, Rides 38 to 57: translate is better overall).
**Reference app `com.superuser.app` (the user's example, installed on the phone):** its main thread has no slice over 14 ms during a tab switch (atrace; gfxinfo reports 0 frames for it), so it is still lighter than ours. Not matched yet: the remaining 50 to 100 ms is the first draw of a page after it comes on screen. Next idea (not built): draw each hidden page once while invisible after launch.
**Second round: invisible pre-draw and hide modes (measured, same method).** Remaining cost per switch is the page that comes on screen being drawn again (`Record View#draw()` 36 to 58 ms, 200 to 300 small views: text, SVG, view groups). Tried: (a) draw each hidden page once at opacity 0 for 180 ms after launch, then park: Rides about 30 ms but Dailyneeds 77 to 81; (b) hide with on-screen `opacity:0` for all pages: Rides about 30, Dailyneeds 73 to 81, Food 61 to 69; (c) Rides fade + others parked: same as (b); (d) no `removeClippedSubviews` on Dailyneeds only: Dailyneeds 81 to 97 and Food 200 to 250 (worse). None gave a durable win, so the kept version is the first one (parked off-screen, `removeClippedSubviews` on the three tab ScrollViews, no pre-draw). **Final numbers on the installed build (worst frame, 5 rounds): Rides about 30 ms, Food 69 to 73 ms, Dailyneeds 77 to 89 ms (one 121).** Identical code measured 34 to 44 ms for Dailyneeds in an earlier run, so the noise between launches is about +-40 ms. The reference app is still lighter (no main-thread slice over 14 ms).
**Mistake during this work.** I restored `HomeScreen.js` from an old backup with `cp` while another session/tool had added the Services tab, `enabledServices`, `serviceBanners` and `ServiceTile` to the same file. I rebuilt those hunks from the printed diff (esbuild syntax OK, jest 170 pass, dependencies present); please look at the Home Services tab and the admin switch that hides a service. Also a `sed` with stale line numbers briefly deleted one line (restored before any build was installed).
**Re-check after the account switch (4 tabs now: Food / Rides / Dailyneeds / Services).** The rebuilt HomeScreen shows the Services tab and its 4-per-row tiles with prices on the phone. Worst frame per switch (4 rounds): Dailyneeds 48 to 53, Services 32 to 48, Food 65 to 77, Rides 30 to 81 ms. Heaviest Food frame (73 ms): `ReactTextView.onDraw` 15 ms over 93 texts, the rest is many small slices, no single hot spot. Further gains would need fewer texts / SVG icons per card (design change), so I stopped here.
**Tools (in the scratchpad, not in the repo):** `tabbench.sh` (gfxinfo per tap), `atr.py` / `atr2.py` (atrace around one tap, longest main-thread slices, totals per slice name), `cnt.py` (native views created). R8 names decode with `UserApk/android/app/build/outputs/mapping/release/mapping.txt` (gx1 = ReactViewGroup, ev1 = ReactScrollView, bw1 = ReactSwipeRefreshLayout). Jest: 170 pass, 24 of 25 suites (App.test.js fails on the device-info native mock, as before).

### 2026-11-25 (afternoon): open bugs fixed, photo upload tested with dummy images
**Fixed.** Partner BOGO / Free-item switch is disabled until an offer exists (server also refuses ON with no offer: `partnerOffers.service.js`); partner Earnings shows "Packaging, tax & discounts" so Gross - Commission + it = Earnings (`partnerFinance.service.js` totals `other`, `EarningsWalletScreen.js`); payout row says "Withdrawal" instead of the raw id, rupee values show two decimals ("279.9" -> "279.90"; this last edit is NOT built into the installed partner APK yet); admin broadcast history Recipients reads `recipientCount`; user notification tap opens the order (or Wallet) (`MoreScreens.js`, `NotificationParts.js`).
**Phone-verified (rebuilt User + Partner APKs, backend :5055).** BOGO switches greyed with hint; Earnings 294 - 44 + 30 = 280; notification tap opens the right order; photo upload from gallery in Partner (new item, cover photo, POST 201, stored `.webp` 1600x1200) and UserApk (Edit profile, 200, avatar shows it, `.webp`). Dummy images only: `/sdcard/Pictures/TestUpload/TEST_*` (5 files). Camera and share sheet not used on purpose.
**Not bugs / decisions.** Banner delete already asks for confirmation (both pages). Partner Operating Hours showed "7 days open" this time. Stuck orders: the sweep only covers unpaid (30 min) and restaurant-never-answered (15 min); accepted / preparing / rider stages have no timeout. Needs a product decision.
**Observed.** After returning from the photo picker the UserApk landed on Home instead of Edit profile (upload itself succeeded). Left test item "Photo Test Dish" in the partner menu (pending approval).
**Later the same afternoon.** Test item "Photo Test Dish" deleted from the partner menu (confirm dialog, DELETE 200). Phone-verified: partner Performance Analytics (6 orders, hours and payment mix add up), Daily Business Reports (294 / 6 / 44 / 280 match Earnings), Complaints empty state, Documents with real photo upload: validation shows red errors under every missing photo; PAN + GST + FSSAI dummy photos then "Send for review" = PUT 200, toast, "On file" (stored private, `.webp`; a document review is now waiting in admin for this outlet); rider Notifications (47 unread, Mark all read), rider Personal details photo (saved, `.webp`, shows in Profile).
**Fixed in code after that (partner APK rebuilt 14:43 except the last two):** Reports shows "Earnings = sales - commission + Rs X packaging, tax and discounts" (phone-verified); Documents form shows "Some details are missing or wrong. Scroll up and fix the fields marked in red" next to Send (not built yet); Reports note spacing (not built yet); Earnings rupee values with two decimals and payout row "Withdrawal" (built, not looked at).
**Found, not fixed.** (1) Partner Documents: on the first try the PAN photo vanished from the form between picking it and pressing Send, and Send then did nothing visible because the PAN error was above the visible part (second try with the same steps worked, cause of the vanishing not found); (2) UserApk after the gallery picker returns to Home instead of Edit profile (same process id, no crash in log; upload itself works); (3) rider Home shows OFFLINE for 1-2 s at launch while Profile and Home later say Online (state loads late); (4) rider Personal details: Address is marked required but saves empty; (5) partner Analytics acceptance 97% next to cancellation 83% (cancellation counts customer/admin cancels too).
**Mistake.** A tap without a focus check opened a Google Play page for an unrelated app (Bhookingo, `com.bhookingo.user1`, installed 14:23); not uninstalled, user to decide.

### 2026-11-25: Food device test continued (partner money/offers/menu, rider QR, user account, admin banners/broadcast)
**Phone-verified (new today).** Rider QR online payment (Razorpay test link QR, paid from the PC, app detects it by itself, no cash taken) and "customer pays cash instead"; partner Earnings and Wallet, withdraw request (validation, double tap = one request) and admin approve; partner coupons (create, pause, delete) and customer discount; partner item edit, approval and reject, new item and delete; user search, veg, restaurant and dish pages, refer and earn (rewards work once the admin sets them), notifications, profile edit, rating (shows in partner Reviews), help tickets with admin reply; admin banners (image upload, shows on the phone), admin broadcast.

**Bugs found and fixed today (phone-verified unless noted).**
- Rider pickup and delivery-code errors were below the fold of the bottom sheet (DeliveryApk ActiveDeliveryScreen.js scrolls to them).
- Partner item form showed nothing when Send failed (DishSheet.js shows "Not sent yet: ..." above Send); reject reason now visible on the item (ItemsPanel.js); Orders list shows "Online (QR at the door)" instead of RAZORPAY_QR (mappers.js).
- User menu search empty state and "cart replaced" toast (FoodScreens.js, CartContext.js).
- Admin "Restaurant withdraw min" showed 0 while Rs100 was enforced (Food and QC settings.admin.routes.js, tested).
- Admin broadcast to Users and Restaurants failed with 400 (Frontend NotificationBroadcast.jsx sent USER / RESTAURANT, backend wants CUSTOMERS / RESTAURANTS; Frontend rebuilt).
- UserApk and RestuarntApk had DEPLOYED_API committed as http://localhost:5000: set back to http://187.127.165.150:5200/api/v1 (uncommitted). For phone builds edit it temporarily, build, then set it back.

**Later the same day.** Admin fee settings (platform fee, GST, COD limit, max quantity) reach the user cart bill; the checkout offered Cash on delivery above the admin COD limit (the server refuses it only at Place order): UserApk now hides COD above `codOrderLimit` and says so (CheckoutScreens.js, hooks/useFreeDelivery.js, phone-verified); the cart also blocks Proceed on a max/min quantity error. Admin Reports: 9 pages open with no API errors, CSV export works for Order, Restaurant, Transaction, Tax and Expense reports (the Order report CSV stops at 100 lines although 243 orders exist). Admin Customers list matches the API.

**Referral was dead in the real app (fixed, phone-verified).** The signup form had no invite-code field and the app never sent `ref`, so Refer & Earn could not work for an invitee; UserApk AuthScreens.js now has an optional "Invite code" and passes it on (new customer gets `referredBy`, inviter and friend are paid when the admin sets rewards). Also seen: signup with an existing number silently logs into that account; the cart survives logout; adding "Home" again replaces the saved Home with no warning (by design).

**Admin had no screen for the rider's "Can't take this order".** The rider app sends the request ("Support will reassign it") and the backend has the admin routes, but the panel never used them. New page Delivery Partners > Order Help Requests (`Frontend/.../delivery-partners/OrderHelpRequests.jsx`, route `delivery-partners/order-help`): list by status, re-offer the order to other riders, mark in progress, close. Browser-verified end to end; the rider's phone then shows "Delivery cancelled" and is free. QC has the same backend routes and no page.

**Support loops (phone + admin browser).** Rider Support & complaints and Partner Helpdesk both work end to end: inline validation, one ticket on double tap, admin reply in the Riders / Restaurants tab, reply visible in the app (the open partner screen needs a restart to show it). Partner Operating Hours shows every day Closed because the data has isOpen:false for all 7 days while the outlet takes orders.

**Still open (found, not fixed).** BOGO toggle works with no offer behind it; partner Earnings has no packaging line (Gross - Commission != Earnings); payout row shows the raw id; open partner screens do not refresh until reopened (Wallet, Inventory, user Profile wallet card); tapping a user notification does not open the order; referral screen never says how much a referral earns and rewards are 0 by default; admin broadcast history shows Recipients 0; admin banner delete has no confirmation; rating star breakdown shows 0%; nothing expires stuck orders (six 3 Nov orders stayed Active for 3 weeks, cancelled by hand).
**Not tested on purpose:** photo upload (camera / gallery would show private photos), share sheet (lists contacts).
**Estimate (phone only, admin in browser):** user ~76%, partner ~70%, rider ~76%, admin ~66%, overall ~73%; about 70 checks left.

### 2026-11-24 (night): Taxi finished, Food device test started (phone-first), state at end of day
**Taxi (all device-verified on one phone).** Bidding (counter-offers, floating-card Bid button), rental online advance via Razorpay with cancel refund to the wallet, Add-service keeps vehicle/city, woman voice before the ring (`DeliveryVoice.kt`), RAZORPAY_WEBHOOK_SECRET in Backend-v2/.env. Taxi about 88% device-tested. Details are in the "Taxi bidding" and "Rental" sections lower down.

**Food device test: user + partner + rider apps on the phone, admin in the browser.** Backend ran on the user's Atlas dev DB (`PORT=5055 node apps/api/server.js`, `adb reverse tcp:5000 tcp:5055`).

Bugs found and fixed (all phone-verified unless noted):
1. RestuarntApk crashed at launch: `react-native-device-info` was missing from package.json.
2. Two backend tests fixed: `food.admin.push` (outlet needs estimatedDeliveryTimeMinutes) and `food.orders` (same cart inside 10 s replays a cancelled order, so tests send a fresh Idempotency-Key).
3. Wallet payment failed on a real DB with E11000 (unique index on `transactions.razorpayPaymentId` collides on null between wallets). Fix: `paymentIds` array + unique partial index (`core/wallet/wallet.model.js`, `customerWallet.js`), regression test, `scripts/migrateWalletPaymentIds.js`. **Run it on every database at deploy.** Already run on the Atlas dev DB.
4. Refunded prepaid order said "No payment was taken" (`api/mappers.js`, `OrderScreens.js`); now "Refunded Rs X".
5. Cancel dialog now uses the server cancel-quote and says how much will not be refunded.
6. Cart: re-prices on screen focus (`hooks/useQuote.js`); pause/unavailable notice pinned above the checkout bar (`AccountScreens.js`).
7. Address form: the error is now above Save (`AddressScreens.js`).
8. Restaurant menu search with no match left a blank page; now "No dish matches / Clear" (`FoodScreens.js`).
9. Adding a dish from another restaurant silently replaced the cart; now a toast says so (`navigation/CartContext.js`).
10. Partner Reviews screen reloads on open (`ReviewsScreen.js`).
11. Admin: Coupons list fields, DeliveryWithdrawal reject reason required, FeeSettings and DeliveryBoyCommission read `rules`/`surges` (browser-verified).

**Device-test estimate (phone only; admin = browser):** user ~68%, partner ~55%, rider ~62%, admin ~48%, overall ~59%.
**Remaining about 125 checks:** user 35, partner 34, rider 17, admin 33, cross-cutting 6. Slice list: auto-memory file `session-summary-2026-11-24`. Suggested order: money flows (rider QR payment, partner earnings / withdraw / offers, admin restaurant withdraw), then admin banners / broadcast / packaging, then user checkout and post-order.
**Small nits not fixed:** address accepts a 3-digit phone; suspended customer sees "User account not found"; COD-blocked customer learns only at Place order; 24 h bank-hold message only after Withdraw; Help phone/email look like placeholders; a support ticket keeps only the latest admin reply; partner Decline has no confirm or reason; floating MENU button overlaps the first ADD; the implicit idempotency guard replays a cancelled order inside 10 s.
**Git.** All of this is in the user's GitHub Desktop "work" commits (last one 3b4e1b4). The deployed server is still on 1d282b2 (2026-11-19) and does not have any of it.

### 2026-11-24: Home services (workers only) built end to end, all 8 slices in code
**What it is.** A new vertical `serviceProvider` (Urban-Company style): the admin lists services at a fixed price, workers sign up in the Partner app and pick the services they give, a customer books, the nearest matching workers are asked in waves, the worker does the job with two codes, the customer pays online or in cash. No vendors. Plan and decisions: `Backend-v2/docs/services-vertical-plan.md`.

**Built (in order).**
1. Admin backend + panel: categories, services (fixed price, duration, zones), zones (map), settings (commission %, wave seconds, search minutes, gap between jobs, cash limit, cancel charge per stage, worker documents).
2. Worker onboarding: phone code sign-in, sign-up with admin-chosen documents and a multi-select of services, admin approve / reject / per-document reject, "send again". New auth role `WORKER`.
3. Customer browse by place (zone aware, no sign-in) + UserApk Services and detail screens.
4. Booking (instant or scheduled), dispatch in waves 3 / 3 / 4 / rest nearest first, ring for instant and silent for scheduled, one job at a time per worker with a time lock, first accept wins, timeout to `no_worker`, customer cancel, admin Bookings page, Partner app online switch and job requests, UserApk booking flow.
5. Job execution: on the way, arrived, start code, extra work the customer approves, work done, completion code.
6. Live tracking: the worker's place while on the way, ETA estimate, map in the customer's app.
7. Money: pay after the job (Razorpay or cash), commission from the rate booked at, worker wallet, dues on cash jobs netted against earnings, cash limit blocks new jobs, bank + withdrawals with admin approve / pay / reject, admin cash deposit, Razorpay webhook, admin Money page.
8. Cancel charge per stage with a quote the customer must accept, late-cancel fee (online / cash / admin waive, blocks new bookings until settled), a worker gives a job back (goes to another worker), customer rates the worker, admin Reviews.

**Measured.** Backend: 63 HTTP tests pass (`tests/services.*.http.test.js`: admin 7, worker 11, public 6, booking 13, jobs 9, money 10, cancel 7), real app + in-memory replica set + fake clock/push/gateway. Core wallet, ledger, identity and auth tests still pass. UserApk: 7 jest screen cases (Services, detail, booking, status, bookings list, Home) pass. Admin pages, Partner app and UserApk screens were only syntax-checked with esbuild.

**NOT verified.** Nothing was run on a device or in a browser (the phone was in use by another session; the user said implementation only). Map, photo picker, Razorpay sheet, push, location permission and every new screen's layout are untested.

**Bugs the tests caught and I fixed.** A closed worker's token worked for ~15 s (auth cache). A worker could accept a job they had passed on or given back. Workers who lost the first race were not re-offered after a give-back. An online payment after cash was not refunded (and refunds now happen only after order, signature and amount are verified).

**Security finding, same day.** An obfuscated blob was found in `Frontend/vite.config.js` and in 5 tracked `init` files that npm scripts ran (Backend-v2, Frontend, UserApk, RestuarntApk, DeliveryApk). Removed, `node init &&` dropped from the scripts, committed in `110a9b4`. My first cleanup also deleted the config's closing `});` (it shared the line); fixed and checked with esbuild. Source unknown; secrets rotation and a machine scan were recommended. Re-check with `grep -r "function splitLane" --exclude-dir=node_modules` after pulls.

**Git.** Slices 1-7 and the cleanup are in commit `110a9b4` (main in sync with origin). Slice 8 (cancel charges, give-back, rating) and its UI were still uncommitted when this was written.

**Open.** UserApk Home has no Services tab (removed earlier), so the screens are routed but unreachable from the UI. No native worker ring and no background location (Partner app shares its place only while open). ETA is an estimate, tracking is polling. Constants in code that could be settings: scheduled booking 30 min to 30 days ahead, max 3 open searches, wave sizes 3 / 3 / 4, minimum withdrawal Rs 100. Old vendor admin pages (`Frontend/src/modules/ServiceProvider/admin/pages`) and the old mock service data are unused and can be deleted.

### 2026-11-20 (late night): CORRECTION to the admin crawl numbers above
The first crawl took route paths from the source without their parent prefixes, so Taxi `pricing/*` pages were opened at wrong URLs, showed the "This page is not available yet" placeholder, and were counted PASS. The route list is now built with nesting (`scripts/admin-crawl/routes.mjs`, 482 routes) and placeholder pages get their own status `STUB`. **Use these numbers, not the 442 / 92% above.**

| Area | Routes | PASS | WARN | FAIL | STUB |
|---|---|---|---|---|---|
| Master | 21 | 20 | 1 | 0 | 0 |
| Food | 161 | 157 | 4 | 0 | 0 |
| Quick Commerce | 161 | 156 | 4 | 1 | 0 |
| Taxi | 139 | 102 | 27 | 3 | 7 |
| **Total** | **482** | **435 (90%)** | **36** | **4** | **7** |

(Two "Network Error" FAILs on Food categories and fee-settings were transient: PASS on re-check.)
- **4 real FAIL:** QC `outlets/add` (404 `/qc/admin/brands`), Taxi `referrals/config` and `referrals/active` (near-empty pages), Taxi `pricing/service-stores/add` (`google is not defined` plus 404 on `/taxi/admin/service-stores` and `/types/rental-vehicles`).
- **7 STUB (placeholder only):** Taxi `pricing/rental-vehicles`, `rental-vehicles/create`, `rental-tracking`, `rental-requests`, `rental-quotes`, `rental-packages`, `rental-packages/create`.
- **36 WARN, mostly Taxi missing backend routes:** `owner-management/*`, `pooling-vehicles/routes/bookings`, `bus-services`, `user/driver-subscriptions`, `integration-settings/*`, `notification-channels`. These screens open but have no backend. Also QC `brands`, `outlets`, `store99`, `combos` 404.
- **Create forms (generic filler, 46 routes, old URLs):** 10 created fine (Master admins, Partner documents, Food/QC employees and sub-admins, Taxi passenger, driver documents, fleet documents, send-notification). Server answered 404 "Route not found" for Taxi bus-service, pooling vehicles, user/driver subscriptions, owners, owner documents: no backend. The rest sent no request (map/upload/multi-step forms the generic filler cannot complete); they need hand-written flows and are **not tested**. This pass used the old Taxi URLs, so Taxi `pricing/*` creates (zone, vehicle type, airport, set-price, service location, ...) have **not** been tested yet.
- Still not done: parametrised `:id` pages, create/edit/delete with hand-written flows, click sweep of all pages (`deep.mjs` is written but its first run was stopped), order lifecycle, more phone checks.

### 2026-11-20 (night): admin panel full browser test, measured (not guessed)
Tool: `scripts/admin-crawl/` (Playwright + real Chromium, logged in as the dev admin, panel on vite :5173, local backend :5000). `crawl.mjs` opens every static admin route and records API errors (>=400), console errors, blank pages and crash text; `roundtrip.mjs` changes a field on each master settings page, clicks Save, reloads, checks it persisted; `setbrand.mjs` is the admin step of the phone test. Results: `results-final.json`, `roundtrip.out`, screenshots in `shots/`.

**Page-load crawl, 481 static routes (parametrised `:id` routes not opened):**

| Area | Routes | PASS | WARN | FAIL |
|---|---|---|---|---|
| Master (`/admin/master/*`) | 22 | 21 | 1 | 0 |
| Food (`/admin/food/*`) | 160 | 156 | 4 | 0 |
| Quick Commerce (`/admin/quick-commerce/*`) | 160 | 153 | 4 | 3 |
| Taxi (`/taxi/admin/*`) | 139 | 112 | 25 | 2 |
| **Total** | **481** | **442 (92%)** | **34** | **5** |

- **Read this as "page opens and its data calls work", not "feature works".** PASS means no API error, no console error, not blank. It does not prove create/edit/delete.
- The first pass showed 244 FAIL; 239 of them were **my test's fault**: the backend rate limit (anonymous bucket, per IP) returned 429 during the crawl. Re-run with the limiter cleared every 25 routes: 0 x 429, and only 5 real FAIL remain.
- **5 real FAIL:** QC `outlets/add` (404 on `/qc/admin/brands`; QC is single-store anyway), QC `pages-social-media/refund` and `/shipping` (blank page), Taxi `referrals/config` and `referrals/active` (almost empty page).
- **34 WARN, mostly Taxi:** the panel calls routes the backend does not have: `owner-management/*`, `pooling-*`, `bus-services`, `driver-subscriptions/*`, `user-subscriptions/*`, `integration-settings/*`, `notification-channels`. So Taxi owner, pooling, bus, subscription and third-party-settings screens open but have no backend. Also QC `brands`, `outlets`, `store99`, `combos` 404, and missing image files on 3 pages.

**Master save flows (browser, then reload to check it persisted), 11 settings pages:**
- Confirmed saved and persisted: Brand & contact, Partner app (2 forms), Delivery app, Customer app (4 forms), Delivery earnings formula, Promotion limits, Order batching.
- **Not confirmed (harness limits, not proven bugs):** Payments & messages tab (3 forms: key fields are write-only/masked, so "persisted" cannot be read back this way), Money rules (restore step timed out; toast "Cash limit saved" was seen), Delivery earnings "Incentive" (toast ok, readback differed), Payment methods and Pickup verification (my field picker grabbed the sidebar search box / no Save found). These need a hand-written check each.
- Not tested at all: create/edit/delete on Admins, Partner documents, Taxi drivers, FAQs and the support inboxes.

**Real device (Android phone RCC6TKA6MZ75UWDQ, UserApk, local backend):**
- One flow verified end to end: admin browser sets Master > Customer app > Brand name to `E2E-PHONE`, saves; `/app-config` returns it; phone app restarted shows `E2E-PHONE` in the Food home footer. Then restored to empty (default `appzeto` back).
- Everything else on the device is **not verified in this pass** (Taxi fare change, Partner/Delivery app theme, pickup verification, payment methods, wallet switch).

**Master admin completion, honest estimate from the above:**
- Pages open without errors: 21 of 22 (95%).
- Save flows confirmed: 9 of 11 settings pages' main forms (about 80%); CRUD of Admins/Documents/Drivers/FAQs not tested.
- Confirmed on a real phone: 1 flow. Until more are done, do **not** quote one overall percentage as "done"; the safest true statement is "master pages open and the settings saves work; device-side effect proven for 1 setting".

**Notes:** run the crawl alone (two scripts at once cause 429). Clearing the limiter: delete `rl:*` keys in Redis. Another process auto-committed `Backend-v2/_clr.mjs` and the screenshots in `scripts/admin-crawl/dev/` as commit "work" (614c950); the helper `_clr.mjs` is deleted locally but still tracked.


### 2026-11-20 (open list, small ones first: Top Sellers, Share ride)
- User decisions: work the small items first; **OTP stays 1234 for now (no SMS provider)**.
- **Top Sellers from real orders.** Backend `GET /qc/restaurant/restaurants/:id/top-sellers?days&limit` ranks items by quantity in delivered orders (last 30 days, cancelled and open orders excluded); 4 tests. App Home (Dailyneeds) shows the rail from it; with fewer than 3 sold items the rail is hidden (the old recommended-flag fill-in is gone on purpose). Local backend needs a restart for the route.
- **Share ride.** Backend: `GET /taxi/safety/track/:token` is a public page (strict CSP, no trip data in the HTML, polls the existing JSON view every 10 s, shows driver first name, vehicle, status, ETA, an "open in Maps" link); assertion added to `tests/admin/taxiSafety.http.js` (32 pass). App: "Share ride" button under Call / Cancel on the live ride card -> link -> phone share sheet; double tap guarded; 2 jest tests. **Not seen on a phone**; the link uses the app's API host, so a link made from the local-IP build only opens on that Wi-Fi.
- Still open from the list: coupon with a real discount, rides bar, delivery slot + substitute, scheduled rides, add stop, bid chips, brand logos (needs real logo files), production items (see Open items).

### 2026-11-20 (wishlist on the account, live order tracking by socket)
- **Wishlist now follows the account.** `WishlistContext` talks to the server (`/food/user/favorites` for restaurants and dishes, `/qc/user/favorites` for grocery products). A heart shows at once, then the server is told; if the server refuses or cannot be reached the heart goes back with a message. A guest still saves on the device; at sign-in those are sent to the account and the account's list is merged in. Signing out clears the list from the device. Backend: the favourites list now also returns each dish's store name, `variantsEnabled`, `addonIds`, `basePrice` (Food and QC; one test added to each).
- **Live tracking by socket.** New `src/api/realtime.js` (socket.io-client, token from the session, reconnect and re-join by itself, refreshes an expired token). `OrdersContext` reloads an order when the server sends `order_status_update`, `delivery_drop_otp`, `payment_confirmed`, `refund_processed` or a ride event; the safety-net poll is 45 s with the socket open and 8 s without. The tracking screen moves the rider on `location-update` and the ride driver on `ride:driver-location:updated`; the road and ETA are asked from the API every 30 s (10 s without the socket).
- **Verified:** jest 145 pass (7 new: wishlist sync and rollback, guest, order and ride events, sign-out closes the connection); backend wishlist tests 38 pass; live check against the local backend (`__tests__/live/wishlistRealtime.test.js`): sign in, save and remove a restaurant, dish and grocery product, a made-up id refused, the socket connects with the token and reports ready.
- **NOT verified:** on the phone (no release build made yet); a real order's status events arriving over the socket (needs a real test order on the shared DB: needs your go-ahead); the rider moving on the map from live pings. The local backend was started before the favourites change: restart it to see the store name on dishes saved from another phone. Hearts saved on the phone before this change are sent to the account the first time the customer is signed in.

### 2026-11-20 (night): Restaurants Near You 15 per page
- Home Food list (and the Dailyneeds product grid) now adds items **15 at a time** (`PAGE = 15` in `HomeScreen.js`), drawn 6 first then 3 every 60 ms. The server returns 28 restaurants for the test point: 15 first, the rest on scroll. Committed locally.
- **Cost, measured on the phone:** with 8 rows the Food <-> Dailyneeds switch was 28 to 129 ms; with 15 rows it is about 150 to 300 ms (to Food about 250 ms). Scroll is fine (48 ms worst, 3.9% janky). Mounting 15 tall cards at once also gave a 250 ms stall and 13% janky scroll, which is why they are drawn in steps.
- **Tried and dropped (no gain):** removing the elevation shadow from the restaurant row card; drawing the heart icon with text glyphs instead of an SVG (also changed its look). Photos are small (about 72 KB each), so image size is not the cause.
- Decision left to the user: keep 15 per page (about 250 ms tab switch) or go back to 8 (about 60 to 130 ms). A middle value such as 10 or 12 could be tried.

### 2026-11-20 (evening): "loader, then another loader" after pull to refresh
- The user still saw the pull spinner followed by a second loader. Pull timelines on the phone (Home Food, Dailyneeds, Rides) showed one spinner each, so the second loader is not the spinner: with an **empty list** the screens showed skeleton placeholders whenever `loading` was true (Orders: `loading && orders.length === 0`; same in Wallet transactions and Addresses), and a pull sets `loading` again. So after the 0.7 s spinner the skeletons appeared, then the empty state.
- **Fix:** `loaded` flag in `OrdersContext`, `WalletContext`, `AddressContext` (true after the first load finishes); the skeletons show only while `!loaded`. Test `__tests__/ordersLoaded.test.js` (first load, then a pull on an empty list: `loaded` stays true). Committed locally (not pushed). 138 tests pass.
- **Not verified on the phone:** the test phone is logged out (guest), so the empty-Orders pull could not be run live (logging in needs the user's number and OTP). Please check Orders / Wallet / Addresses with an account that has no orders; if a second loader still shows, note which screen.
- Capture method that works: on-device loop `adb shell 'screencap -p /sdcard/fr/$i.png'` (about 0.2 s per frame), `MSYS_NO_PATHCONV=1 adb pull`, then a contact sheet; capturing from the PC is about 1 s per frame and misses short loaders.

### 2026-11-20 (after the security stop): splash, launch time, pull-to-refresh
- **Launch time measured:** the app process starts in about 350 ms (5 runs: 347 to 387 ms), but Home was first visible only about 4.3 s after launch because the animated splash (logo, blob, white fade) ran about 3 s and held Home back. This is the likeliest reason a client calls the app slow on first open.
- **Splash made about 40% faster** (same animation, shorter timing; `SplashScreen.js` constants). Home first visible about 2.9 s (3 runs). Committed locally as a separate commit, not pushed. To get the old look back, restore the old constants (BLOB_START 600, POP 180, SETTLE 450, EXPAND 500, LOGO_FADE 700, MIN_EXIT +250, EXIT_AT +1400, EXIT_MS 450).
- **Pull to refresh checked on the phone** (spinner shows once, then stops; no second round): Food list 1 request, restaurant menu 2 requests (menu + restaurant), 99 Store 1 request. Orders, Category, Grocery and Home were checked before.
- Release APK with the local IP and the faster splash is installed on the test phone.

### 2026-11-20 (later): second tampering found, push stopped
- Committed the icon change and Services removal locally as `aee0464` (6 app files, no config edits). The push was rejected: GitHub's `release/userapk-2026-11-19` had been force-updated (`1d282b2` became `a28279f`, same message and time, plus `init` files, `node init &&` scripts and a ~20,800-character hidden payload in `Frontend/vite.config.js`), and `main` moved to `99f956e`.
- Checked, read only: no local git hooks or odd git config; no payload in the local working tree; the server is on the clean `1d282b2`. GitHub's public event feed lists all pushes under the user's own account (feed lags, the latest events were not in it).
- **Nothing else was pushed.** Backend has no change since the deployed commit, so the server needs no update.

### 2026-11-20 (night: card photo transition, whole-card tap)
- **Whole card opens its details** (dish, deal and grocery cards): body area is tappable too, not only the photo (`FoodCards.js`, `FoodDeals.js`, `GroceryCards.js`).
- **Photo flight (Evening Snacks cards only):** Reanimated's shared element transition did not show on the user's phone (experimental), so it was removed (flag gone from package.json) and replaced by an own transition in `components/SharedPhoto.js`: the tapped card photo is measured (`measureInWindow`), the Dish page (opens with a fade) draws that photo flying to the big photo area in 420 ms (`FlyingPhoto`). Only `DishCard` with the `flyPhoto` prop uses it; only the Evening Snacks rail passes it (HomeScreen). Switch: `SHARED_PHOTOS`. Seen mid-flight on the test phone with a 2.5 s test timing; at 420 ms it was too fast to catch with screenshots. Back does not fly the photo back.
- Mistake: blind taps on the test phone added Sweet Lassi to the cart; removed again from the Home card.

### 2026-11-20 (evening: malware found on the PC, repo restored)
- **Malware:** a node process (PID 20528, running since 12:02 PM) loaded code from a remote server and eval-ed it; its files were in the user's `.node_modules` folder (`.npm-ws-runner.js`, `.npm-ws.json`, `.pid`). Process stopped, folder renamed to `.node_modules.QUARANTINE-2026-11-20` (kept, not deleted). No startup entry (Run keys, Startup folder, Scheduled Tasks) was found; it appears to be started by the poisoned `node init` / package scripts. The Frontend dev server (it loads the poisoned `vite.config.js`) was also stopped. Still open: the `node -i` process (PID 12252, since 12:08, parent unknown), the Codex node process, a Defender full scan, and rotating ALL credentials (GitHub, npm, server SSH/root, Atlas, Google keys) from a clean device; the PC ran attacker code for about 8 hours. Consider reinstalling Windows.
- **Repo restored:** GitHub Desktop had switched to `main` and merged the poisoned remote commits into the release branch (merge `fe265ed`); the `init` files, `node init` in package.json and the vite.config.js payload came back. Fixed: the release branch is reset to the clean `b55a848`; the poisoned merge is kept only as the branch `quarantine/poisoned-merge-fe265ed` (never check it out, never run anything from it); local `main` is back at the remote's `83604ca`, which is also poisoned, so never merge it. A check found no `init` files, no `node init`, no long lines in `Frontend/vite.config.js`, no custom git hooks and no risky git config.
- **Text size:** `UserApk/index.js` caps font scaling (`maxFontSizeMultiplier: 1`) so a phone with a large font setting no longer enlarges text; dish and restaurant pages got smaller sizes. Checked on the test phone at font scale 1.3 (text stayed at design size); the phone is back at 1.0.

### 2026-11-20 (Rides: add stop, fare raise, Active Order tag, gliding cars; backend too)
- **Backend (done and tested):** `POST /taxi/rides/:id/boost {amount}` raises the fare of a ride that is still searching by one step (10, 20, 30, 50 rupees); all raises together stay within half of the original fare; the raise is added to `fare` and `baseFare` (so the driver's offer and the final bill follow), `fareBoost` is stored, other passengers get 404, wrong steps 400, a ride that has a driver gets 409; a fresh dispatch round is started. The passenger's ride view now carries `fareBoost` and `boostSteps`. Tests: `rides/__tests__/boost.test.js` (4) and a new step in `tests/taxi.journey.http.test.js` (35/35 pass). Stops were already supported by the backend (quote, booking, ride record); only the app was missing.
- **App:** Add stop (map picker, up to 3, shown as pins and in the payment page and trip details; the quote and booking carry the stops). **Checked on the phone:** Add stop, the picker, the stop on the map, the quote changing from 0.5 km / 1 min to 1.5 km / 4 min. Fare chips ("Add more for a faster pickup: + Rs 10 ...") on the searching card, `ActiveOrderTag` (a left-edge tag "1 Active Order" on every screen except the live screens, opens the newest live order), and cars that glide to their new position (poll every 5 s instead of 15 s). **Written, not seen on a device** (they need a live ride, and booking a test ride is blocked by the safety check).
- **Not done:** "Book again" in the Rapido sense (a plain re-book), cars rotated by heading (the car pictures are side views), the raise being pushed to drivers who already hold the offer (they see it on their next refresh).
- **WARNING found today:** another tool made the commit `614c950 "work"` on this branch at 16:01 (same git user). It contains EVERYTHING in the folder: the two Feedback videos (about 150 MB), all `build-*.log` files, `MEMORY.md`, `PROGRESS.md`, and the local-IP edits of `config.js` / `network_security_config.xml` of the three apps. It is not pushed yet (branch is 15 commits ahead). Local `main` is also at a commit named "work". This looks like the auto-commit / auto-push tool seen in the 2026-11-20 incident. See the STOP RULE in MEMORY.md.

### 2026-11-20 (Rides in the Rapido style, from the user's screenshots)
- The user sent Rapido screenshots (select-ride list, "Searching in progress", trip details) as the target. Changes:
  - **Select Ride page:** a row **Cash > | Offers >** above the button, and the button books straight away ("Book Bike"). The chosen ride is taller and shows its short description when the admin has set one. Cash / Offers open a **Payment and offers** page (coupon field, Cash / Wallet, total, Done). The earlier separate "Confirm Booking" step was dropped. **Checked on the phone** (list, the row, the Payment and offers page; Book was not tapped).
  - **After booking, while a driver is found:** "Searching in progress" with a moving bar, a Total Fare card with the ride's picture and a Trip Details button (opens the pickup and drop and how you pay), and Cancel ride. **Code only, not seen on a device** (booking a test ride is blocked by the safety check).
- Not done from those screenshots: "Add stop", "Book again / add more for higher acceptance" fare chips (needs a backend bid feature), the "Active Order" tag over other screens, Rapido's moving vehicles on the map.

### 2026-11-20 (Rides: Confirm Booking page)
- The user said the Rides screens were still not like the reference. Added the step the reference has and the app lacked: after "Select Ride" the button says **Confirm <ride>** and opens a **Confirm Booking** page (inside `TaxiScreen`): pickup and drop with the distance, the chosen ride (picture, seats, drop time, fare), a **Coupon** field (Apply checks it with a price quote for this ride; shows what you save or "this coupon does not give a discount"; the code is sent when booking), **Payment method** (Cash / Wallet, wallet greyed when the balance is short), the total, and **Book Ride**. Booking now happens only from this page.
- **Checked on the phone:** the page layout, coupon field with a wrong code (error shown), Cash/Wallet rows. **Not checked:** a coupon that really gives a discount (no coupon was tried; check with a real promo code), pressing Book Ride (not tapped), dark mode of this page. Scrolling inside this page did not respond to an adb swipe, so the page was made short enough to need no scroll on this phone (a smaller phone or large font may need it: open item).
- Still not in the app from the reference: Ride Now / Later switch, Share ride, a Home hero card ("Book Your Ride") and a services grid on the Rides home, a success pop-up (the existing full success screen is used), the profile "Ride History / My Coupons / Payment Methods" list.

### 2026-11-20 (Rides inner screens, Ola / Uber ideas)
Idea taken from a reference picture the user gave (not copied): ride history, a driver card, a trip banner, a distance chip on the booking map.
- **Bookings tab = Ride history:** filter chips All / Active / Completed / Cancelled; each ride is a row with the vehicle picture, date and time, "pickup place -> drop place" (house numbers like "17/C" are skipped), fare and a coloured status. Empty state "No rides yet" with a Book a ride button. **Checked on the phone.**
- **Booking screen:** a chip at the top of the map with the trip's distance and time ("0.5 km, about 1 min"). **Checked on the phone.** The rest of the screen (route on the map, vehicle list with fare, Cash / Wallet, Book button) was already close to the reference and is unchanged.
- **Live ride screen (code written, NOT seen on the phone):** a trip banner replaces the big coloured box ("Finding your driver", "Your driver is on the way!", "Your driver is arriving", "You are on your trip", then "Ride completed!" with the fare); a taller map; a driver card with a big avatar, name, rating, the number plate in a box, and Call driver and Cancel ride side by side; the Progress timeline and the bottom cancel button are not shown for a normal ride any more (parcels keep the old layout). Rating block says "How was your ride?". Jest renders the ride tracking and detail screens without crashing.
- **Not done:** a "Later" (scheduled ride) switch, a coupon screen for rides, a confirm screen before booking, "Share ride". The live-ride and completed screens were not opened on the device because booking a test ride was blocked by the safety check; open one by hand (book a Bike, cash, then cancel) and look.
- Detail pages no longer show a line with an empty value (the cancelled ride's "Ride" line).

### 2026-11-20 (theme audit: static vs dynamic)
- **Code scan:** no screen imports a fixed `colors` object; every screen and card reads the theme (`useTheme` / `useThemedStyles`), so light / dark and the accent colour (Profile > Appearance) apply everywhere. Fixed hex colours that remain are on purpose: white text on photos and coloured pills, shadows, the splash, the green cart bar, veg/non-veg dots, category tints.
- **Dark mode checked on the phone:** Home (Food, Rides, Dailyneeds), Restaurant, Cart, Notifications, Orders, Wishlist, Addresses, Wallet, Help, Refer, Edit profile, Profile, Taxi booking (dark map). All followed the theme. Not opened: Checkout, Coupons, Order tracking/detail, Parcel, Grocery list/Category, login screens (Checkout was skipped on purpose, see the no-blind-taps rule).
- Fixed: the pickup OTP number on the order screen used a fixed gold; it now uses the theme text colour.
- **Open:** the small map under Rides Home stays light in dark mode (a "lite" map ignores a dark style; a non-lite map did not change it either, so the idea was dropped). Wishlist tabs and cards use emoji (store, pizza) as icons: against the "lucide only" rule. A cancelled ride's detail page shows an empty value on the "Ride" line.

### 2026-11-20 (Rides home in Ola / Uber style)
- Rides tab of Home redone (`UserApk/src/components/RidesHome.js`): top "Where to?" search, a "Pickup: ..." line under it, **Suggestions** (flat grey tiles: Bike, Auto, Cab Economy, Cab Premium, Parcel, with the nearest driver's minutes when there is one), **Recent and saved** places as a list, and the map under them. The big "Where to?" card, the separate Parcel card and the "Book a ride" button were removed (Parcel is now a tile). A tile opens the booking screen and passes `vehicleId` (the booking screen uses it as the starting ride type). Checked on the phone: layout and tile tap opening the booking screen; not checked: that the ride type is really pre-selected after a destination is chosen, dark mode, a phone with no saved places. The booking screen itself (map + bottom sheet) was already Uber-like and is unchanged.
- Chips on the restaurant page now slide a little every time the page opens (not only the first time).

### 2026-11-20 (later: server pages, card chip, category chips)
- **Restaurants Near You now pages from the server:** first request `page=1&limit=15`; when the scroll nears the end of what is loaded (about the 12th card) the app asks for the next 15 (`page=2` seen in the backend log on the phone). Backend `list()` now also returns `cuisines` (every cuisine over all pages, with a picture) so the category circles stay the same while pages load. A filter (category, Veg, chip) keeps fetching until a page fills or the list ends. Pull to refresh or a new place drops the extra pages. Backend test added (17 restaurants: pages, no repeats, cuisines from page 2 present on page 1); jest 138/138.
- **Card:** the Open / Closed chip is shorter ("Open", "Closed") and has a maximum width, so it no longer touches the heart; "Opens 9 AM" moved into the card body.
- **Restaurant page category chips:** a separate `CatChips` component (nested scroll, direction lock); verified on the phone that the row scrolls sideways after a chip is selected, and the active chip slides into view. First-visit slide hint added (shown once, flag saved on the device); not seen on screen yet (the flag may already have been set on this phone).
- Local backend restarted so the phone gets `cuisines`.

### 2026-11-20
- **Services (service provider) tab removed** from the Home top bar; Food, Rides, Dailyneeds remain (module bar narrowed back, warm-up timer removed). Code for the Services page is still in the app.
- **Small card icons made light** (`UserApk/src/components/MiniIcons.js`, used by FoodCards, FoodDeals, HomeAdd, Premium). Measured on the phone, worst frame:

  | | before | after |
  |---|---|---|
  | Food to Dailyneeds / back | 200 to 250 ms | 32 to 121 ms (to Food 32 to 44 ms) |
  | Food to Rides / back | 100 and 250 ms | 97 to 105 and 32 to 48 ms |
  | Food page scroll | 48 ms | 31 ms |
  | Dailyneeds scroll | 46 ms | 31 ms |
  | App memory | about 500 MB | about 329 MB |

  Heart, section headings and big icons are still lucide SVG. Not yet committed.
- **Release APK built with the local backend IP `192.168.1.12:5000`** and installed over USB; the app talked to the local backend (51 requests on launch). The IP is a working-tree edit only (see MEMORY.md).
- **Speed re-check of all three modules before the icon change** (worst frame): Food tab bar screens 30 to 130 ms, Food "View All" 150 ms; Dailyneeds Category 31 to 65 ms, Category to Grocery 121 to 150 ms; Rides Taxi booking 109 ms first open then 44 ms, Parcel 30 ms, Bookings 18 to 31 ms. Deployed server API from the PC: 50 to 190 ms per call.
- Created `MEMORY.md` and this file's new structure at the repo root.

### 2026-11-19 (long session: speed, features, deploy)
**Deploy**
- Found the poisoned `origin/main` commit (details in MEMORY.md) and did not merge it. Pushed a clean branch `release/userapk-2026-11-19` (one commit, 105 files, no videos or logs).
- Server: copied the 80 missing uploaded images (banners, brand logos, photos), checked out the commit, `npm ci`, restarted `superapp-backend`; health OK, banners and image resize verified from the server. `noyo-backend` untouched.
- Built a release APK against the deployed URL (bundle checked: only `187.127.165.150:5200`) and installed it; the phone's requests appeared in the server log.

**Speed work (UserApk), in the order it happened**
- Arm64-only build, `freezeOnBlur`, Home lists drawn 8 at a time, rails as FlatLists, restaurant and menu prefetch on press-in, preloaded Orders / Wishlist / Profile tabs, `resizeMethod="resize"` on hero images.
- Grocery screen opened a 13,000 px page (all products mounted): 400 to 600 ms stall fixed with `ProgressiveList` (now 120 to 150 ms). Food "View All" list: 400 ms to 150 ms.
- Heart icons no longer keep 3 hidden floating-heart SVGs per card.
- Home tab pages kept mounted (`KeepAlive`), hidden pages stop timers; hero backdrop asked at `?w=800` (the 2000 px photo took about 1.3 s to decode).
- `useAsync` shares one request per key: pull-to-refresh no longer triggers a second round of the same calls ("loader shows twice").
- Pull to refresh added to Orders, Food list, restaurant menu, Grocery, Category, 99 Store (`usePullRefresh`); fixed the Orders spinner that never stopped.
- **Tried and dropped (no gain or worse):** `removeClippedSubviews`; hiding pages with opacity over the open page (slower); freezing a page until its inputs change; removing hero tint and floaters; GPU texture cache on cards (more memory, no gain).
- Not measured: placing an order or payment, ride booking, live tracking, a weak phone, first launch on mobile data.

**Features**
- Per-service bottom bar; Category tab (picture tiles) and Bookings tab (rides only).
- Zone-wise Food banners with heading, subtext, badge, button, 9 text positions, overlay styles, countdown; 5 seeded banners. Admin form with live preview; admin "Zone wise" now really saves the zone. Grocery banners (3 seeded). Backend tests added.
- Dailyneeds Home: Top Sellers, Top Offers, Shop by Brand, category rails; "appzeto" footer; admin-editable footer and Grocery list words; Grocery list banner, category pictures, price chips and unit price.
- Profile rebuilt as the one account screen; Settings removed; Delete account with popup; Wallet tap fixed (it did nothing before) and Back arrow added; Offers & Coupons removed from Profile.
- Smaller cards and text and lighter font weights; bottom bar made smaller; heart border thinner; top bar: profile avatar removed (bell and cart stay); Services tab added then removed again on 2026-11-20.
- Backend: `/files/...?w=` resize, `/app-config` `footer` and `grocery`, banner fields and zone filter on `/food/showcase-items/public`.

**Mistakes and lessons**
- A blind adb tap sequence placed a real grocery order (#QCO-10000038, Rs 53, cash on delivery). It was cancelled from the app (no payment taken). Rule added to MEMORY.md.
- A patch script once deleted the Wallet screen along with the Settings screen (found by tests, restored from git). Test files edited by a git checkout lost two uncommitted lines (restored from the tool's file history).

## Archive: Food admin (status as of 2026-10-28, unchanged)

# SuperApp: Food admin progress

Status as of 2026-10-28. Food (Zomato-like admin) is complete end to end. Next module: **Taxi**.
The Master panel stays visible but parked: it is not changed or used as a reference until the four modules are done.

Stack: `Frontend/` (Vite, React, Tailwind) and `Backend-v2/` (Node, Express, Mongo, modular monolith). Architecture and decisions are in `Backend-v2/STRUCTURE.md`.

## Done

**Admin shell**
- Login and forgot-password UI, toasts at top right, animated brand panel. The public website UI was removed: `/` goes straight to admin login.
- Food sidebar: flat 12 groups (`Frontend/src/modules/Food/utils/adminSidebarMenu.js`), module tile row (Food, Taxi, Quick, Services; three disabled), Help & Support with 6 screens.

**Restaurants**
- Create, edit, soft delete, approve, reject, ban, unban, commission (percent), service radius, free delivery, BOGO and freebie offers.
- The zone is found from the restaurant's location; clearing the location clears the zone.
- Google Maps key comes from the git-ignored `.env` files (never put a key in `Frontend/.env.development`, it is tracked).

**Menu**
- Categories with sub-categories (two levels), item counts, zone, approval.
- Foods: the panel sends the base price and the backend derives the charged price from the discount; sizes (variants), per-size add-ons, packaging charge per dish, availability schedule.
- Food Approval: one queue for dishes and add-ons, bulk approve (all or one restaurant, within the admin's zones).
- Add-ons: restaurants submit, admin approves or edits; admin can also create one (goes live without review).
- Packaging Charges page (Admin or Restaurant mode).

**Integration pass (all 84 sidebar pages)**
- Delivery Instructions CRUD and the customer's checkout chip list; refund without an amount (refunds what is left); `/env/public` (Maps key); landing sections under-250, dining and gourmet; 99-store price ceiling; rider earnings summary and filters; rider cash limit with withdrawal limit.
- Crash fixes: Restaurant Report, Page Meta Data, Commission toggle (read `status`, the backend sends `isActive`).
- The rider wallet hand-edit button was removed on purpose: editing a balance directly would break the ledger.

## Seed data (development only)

Each script is safe to run twice and has a `-- --remove` option. They write to whatever database `Backend-v2/.env` points at.

| Command | Adds |
|---|---|
| `npm run seed:restaurants` | 10 restaurants in Indore (approved, pending, rejected) |
| `npm run seed:menu` | 4 categories, 82 dishes, 31 add-ons, per-dish packaging, a few pending items |
| `npm run seed:orders` | 8 customers, 4 riders, 48 orders; delivered ones settled through the real ledger |

Packaging charges are billed only when the Packaging Charges page is in "Restaurant" mode. The seed leaves that setting alone because it changes what customers pay.

## Tests

- `npm test` in `Backend-v2`: 1406 tests, 1404 pass. The 2 failures (socket emit, concurrent accept/cancel) are flaky and pass when run alone.
- `tests/food.journey.http.test.js` (54 tests) is the full flow through the public API: admin setup, restaurant onboarding, menu approval, riders, customer orders (cash, online, webhook, cancel, reject, hand-back), settlement, wallets, withdrawals, reports, audit log.
- Headless Chrome smoke of all 84 sidebar pages found no failed API calls or JS errors, apart from the two items listed under Known gaps.
- Not yet done: the smoke run on the pages after `seed:orders` (it was interrupted).

## Known gaps

- Restaurant document / FSSAI review queue is not built.
- Add Restaurant has no portal-password field.
- Bulk import and export are screens only.
- Feedback Experience report: not in the sidebar, no backend.
- `/platform/settings/earnings/food` returns 404 (Master settings, parked); the Fee Settings page works without it.
- Business Setup calls a Taxi endpoint that does not exist yet (to be done with Taxi).
- Petpooja, sockets, background jobs and notifications were not re-tested in this pass.
- `seed:orders -- --remove` does not undo the restaurant wallet credits.

## Next: Taxi

Same method as Food: backend routes and tests first, then a page-by-page check of response keys against the backend, then a headless smoke of every sidebar page.

## UserApk Rides, Rapido-style pass (2026-11-21)

- Backend (taxi): the customer can set a price before booking. `rides/priceRange.js` makes the range from the admin's rider bid settings (low %, high %, step); the quote sends `priceRange` per vehicle; the booking takes `offeredFare`, checks it again and keeps `fareOffer` on the ride. Final fare now starts from `agreed_fare` plus any raise (before, a raise made while searching was never charged). Tests: `priceRange.test.js` (4) and journey step 13; journey 36/36.
- UserApk: `components/RidePrice.js` (price slider sheet and "on the low side" page), opened by Book when the quote has a range; "Captains are busy" card with Try again on a ride that ended with no driver; Payments and Offers are now two bottom sheets.
- Not done: tried on the phone (the deployed server has the old backend, so no slider there until it is updated), popular-places photo grid (no real photos or data for it), Rapido Coins card (no coins here).

## Bulk orders, Quick Commerce backend + admin (2026-11-23)

Design: bulk is a handling class for an ORDER (amount, or one item reaching a quantity); slab (tier) pricing is a separate per-size price. Off until an admin switches it on (`orders.bulk`, global > module > zone > store).

- Done and tested (Backend-v2): setting + validation (`core/orders/bulkSetting.js`), slab pricing (`core/pricing/bulkSlabs.js`), quote applies slabs and flags bulk (no coupon on bulk), slabs saved by seller and admin (seller capped by the admin discount limit, a form that omits slabs keeps them), order stores `orderType` + `bulk` snapshot, store approval = the existing `created` status (no new status) with its own deadline, accept/reject/timeout recorded, sweep cancels + refunds + restocks, dispatch offers a bulk order only to the allowed vehicle types (`bulk.noRiderSince` when none), admin hand-assign refuses a wrong vehicle unless `force`.
- Admin panel (Frontend): Master > Bulk Orders settings page, Orders > Bulk lists (all / waiting for store / no rider), Bulk badge in the order table. Only syntax-checked (esbuild); NOT opened in a browser.
- Also fixed: `/platform/settings/zones/:module` returned Food zones for every module.
- Not done: partner app (slab setup, approval screen), user app, delivery app badge, Food, `bulkDeliveryFee` (setting exists, nothing applies it), admin alert for "no rider found", a vehicle bigger than `cab` (there is no pickup/tempo type), device test.
- Full suite after slice 5: 3568 tests, 11 failed, none from bulk. Ten known/flaky (payment-confirmed realtime, delivery app config, partner app config, outlet notices, rider flat cancel pay, admin push, bonus/cash, socket and withdrawal tests pass when run alone). Withdrawal "ten parallel taps take the money once" failed once in one full run (2 withdrawals, expected 1) and passed alone 3 times: unrelated code, worth a separate look.

### Bulk orders: partner app (RestuarntApk, QC store) (2026-11-23)

- Backend gap closed first: slabs were only on sizes, but most products are sold without sizes. Added `bulkSlabs` on the product itself (quote, partner save, admin save, review label "Bulk prices"); sized products keep them per size. Owner menu response now carries `bulk: { enabled, maxDiscountPercent }`.
- App: `components/BulkSlabsEditor.js` inside `ProductSheet.js` (shown when bulk is on for the store, or the product already has slabs; percent off beside each row; sent only when changed so an old form cannot wipe them). Orders: BULK pill, approval countdown on the card, bulk note on the detail screen, "New bulk order!" on the alert.
- Verified: backend tests (32 slab tests, 285 in the QC subset), node tests for the app helpers (16: `__tests__/bulkSlabs.test.mjs`, `bulkOrder.test.mjs`, the slab one also checks the app's rules against the server's `normalizeSlabs`), Metro bundle builds from PowerShell (not from Git Bash: path mangling).
- NOT verified: the screens on a phone or emulator (no build installed, nothing tapped). The countdown ticking, the editor layout and the alert wording have never been seen running.
- Not done: Food partner app (DishSheet), the push text for a bulk order, UserApk, DeliveryApk.

### Bulk orders: what is next (2026-11-23)

1. Ask whether to build and install the partner app on the phone to look at it (never done yet).
2. Slice 7 UserApk: slab table on the product, cart with normal vs bulk price and savings, "store will confirm" status, tracking for waiting / rejected / timed out with the refund message, coupon refused on bulk (use the quote's `couponRejectedReason`).
3. Slice 8 DeliveryApk: BULK badge, package info.
4. Slice 9: device test, then port to Food (quote, order, dispatch, `DishSheet`).
5. Open decisions: `bulkDeliveryFee` (nothing applies it: remove, or build with the bigger-vehicle decision), a vehicle bigger than `cab`, admin alert for "no rider found", push text for bulk, Phase 2 (custom quote, advance booking).
6. Check how far `scheduledAt` (existing scheduled orders in Food/QC) is wired before planning advance booking.

## Taxi Outstation (2026-11-24): built in code, not run on a phone

Same ride engine as a city ride (`serviceType: 'outstation'`), flow taken from the old app (`Old/quick-drop-main`): pickup in a served city, drop in another place, one way or round trip.

- Fare: outstation rates of the fare rule (base covers `outstation_base_distance` km, then per km); a round trip bills the larger of there-and-back and `days x outstation_min_km_per_day`, plus `outstation_driver_allowance_per_day` untaxed. No surge. A vehicle is offered only where the rule has `enable_outstation_ride`; the zone's `maximum_distance_for_outstation_rides` caps the distance; round trips can be switched off (general setting `enable_outstation_round_trip`).
- Drivers: new service `Outstation` (5 services now: Food, QC, Rides, Parcel, Outstation). Offered only to drivers who have it on, and such a driver is not offered city rides unless he also has Rides.
- Admin: Set Prices form (two new fields), driver services panel row, Trips list label.
- UserApk `OutstationScreen`; DeliveryApk offer sheet / active job / sign-up option.
- Verified: backend tests (16 unit + 23 http + driverServices), taxi backend regression 403/404 (one flaky money test), UserApk jest (screen renders, mapper), DeliveryApk jest, Metro bundles of both apps. NOT verified: any screen on a phone or in a browser.
- Not built: toll/parking tracking, night charge, bidding, per-destination packages.
- Rental: see the next section.

## Taxi Rental, self-drive (2026-11-24): built in code, not run on a phone
- Design is the old app's: customer picks a vehicle + package + store + pickup/return time, sends licence and Aadhaar photos, pays the advance (wallet) or at the store. Store staff confirm, hand over (registration, meter, fuel, photos) and take back; the server works out the final charge (package + extra hours + extra km). Cancel is free before 24 h, then 20% of the advance is kept. While the vehicle is out the customer's phone shares its location; admin sees zone and alerts.
- Backend: `taxi/domains/rental/`. Customer `/taxi/rental`, staff `/taxi/rental/staff` (a partner whose phone a store lists), admin `/taxi/admin/...` (permission taxi_pricing).
- Admin: 6 Pricing menu pages (vehicles, packages, stores with staff, requests with actions, tracking, quotes). UserApk: Rental / RentalBook / RentalTrip. DeliveryApk: "Rental store" in Profile for staff.
- Verified: rental rules 19 + http 40 (earlier run), admin vite build, UserApk jest + Metro bundle, DeliveryApk jest (18) + bundle. NOT verified: any screen on a phone or in a browser, Razorpay (not built), other admin rental pages against the backend shapes.

## Rental + Outstation device test (2026-11-24)
- Phone test on one phone (in-memory backend): Rental customer + store staff flow, Outstation full ride, all passed after fixes. Bugs fixed: DeliveryApk start crash (missing device-info dependency), staff document links, Outstation "Try again", duration text, take-back charge preview (new staff route), admin store list names, vehicle seat layout kept, tracking lat/lng.
- Taxi regression 622/624 (2 failures are caused by the dev flags in Backend-v2/.env, same on clean HEAD).
- Not yet on a phone: live location tracking in the admin page, in-app cancel, Outstation round trip. Nothing committed yet.

## Taxi full device pass, round 3 (2026-11-24)
- Verified on the phone / admin UI: rental location-off and outside-zone alerts, cancellation fee after the free window and its recovery on the next ride, driver cancel re-dispatch, scheduled release, parcel flow, withdrawals (reject / approve / mark paid), support ticket reply, app-closed floating offer card, admin SOS resolve.
- Fixed: cancelled screen shows the fee, driver app shows the booked-for-later pickup time, admin tracking distance, store form, quote statuses, vehicle form.
- Not possible to verify: SOS button (not in either app), UserApk support/quote screens (do not exist), bidding (not in apps), two phones, real Razorpay payment, real FCM push. Nothing committed.

## UserApk support tickets and rental quote (2026-11-24)
- New in UserApk: Rides & rental help (tickets list, raise, conversation), Rental quote request with the admin answer, help links on rides. Backend: customer quote list route. Verified on the phone with the admin panel answering.
- Razorpay test payment verified on the phone (fail, retry, success, server verification). Webhook success path and real FCM push on the phone were NOT verified. Nothing committed.

## Taxi bidding (2026-11-24)
- Backend: `TaxiRideBid`, `rides/bidding.js` (rules from vehicle bid_step_amount/bid_step_count/bid_max_increase), routes: driver `POST /rides/:id/counter`, passenger `GET /rides/:id/bids`, `POST /rides/:id/bids/:bidId/accept|reject`; pending offers carry `counterChoices`. Accepting a bid raises fare/baseFare/fareBoost by the difference, then the normal accept claims the driver. Journey test 3b passes (37/37).
- UserApk: bids list on the searching card (polls 3 s). DeliveryApk: "ask for a higher price" buttons on the offer sheet. Jest passes in both; NOT yet device-tested.
- Add-service no longer replaces an existing vehicle/city (backend test only; admin UI not re-verified).
- Rental online advance (Razorpay): backend + UserApk code done; not yet device-tested.
- Device test 2026-11-24 (one phone, in-memory dev backend, real Razorpay TEST key): BIDDING passed end to end (driver counter buttons -> passenger bids list -> Accept -> fare 39->59, driver assigned). RENTAL ONLINE ADVANCE passed (book with UPI/Card -> sheet closed -> booking stays pending with "Pay advance" -> fresh order -> demo bank Success -> verify-payment 200 -> "Rs 80 paid"). Open: bid row layout was squeezed on the phone (fixed in code, needs a rebuild to confirm); the floating "NEW RIDE REQUEST" card (app in background) has no counter buttons and stayed up after the counter; "Waiting for the store to confirm" text shows while the advance is unpaid; "Pay at the store" chip truncated; webhook success path still needs RAZORPAY_WEBHOOK_SECRET.
- 2026-11-24 later: floating request card now has a "Bid" button on bidding vehicles (push data bid=1; opens the app on the price buttons); bid row layout fixed and device-checked (No / Accept Rs59 both work); Add-service fix verified through the admin UI (vehicle stayed Bike, city added); all 70 Taxi admin pages load with zero API/page errors (Playwright, Maps loads); RAZORPAY_WEBHOOK_SECRET set in Backend-v2/.env (signature check live: good 200 / bad 400).
- Woman voice for new requests (DeliveryApk android DeliveryVoice.kt): Google TTS voice en-in-x-enc (female) is made into a sound file and played by the app on the ALARM stream, then the ring starts. Logcat shows synthesis then ring start about 8 s later; whether it is AUDIBLE and sounds right still needs the user to confirm on the phone. Not yet covered: food/QC order push text only built, not heard.
- 2026-11-24: Rental online advance CANCEL + REFUND device-passed (Rs 80 paid via Razorpay test, cancel 5 days ahead -> wallet 0 -> 80, ledger row "Rental cancelled / cancelled 24 hours or more before pickup", booking cancelled+refunded, app says "Rs 80 was returned to your wallet"). Also confirmed on phone: "Pay the advance to book" heading and "At the store" chip fixes. Refund goes to the WALLET, not back to the card (by design).
