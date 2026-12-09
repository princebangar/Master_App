# SuperApp: project memory

Lasting facts, decisions and how-tos. What changed and when goes in `PROGRESS.md` (entries older than about 25 Nov 2026 are in `PROGRESS-ARCHIVE.md`). Both files are updated as work happens (see the last section).
No passwords, keys or tokens in this file. Last updated: 2026-11-26 (Home services admin sidebar, customers, reports, support).

## Admin look (2026-12-04)
- One theme for Food, Quick, Master, Taxi and Service admin: `Frontend/src/modules/Food/components/admin/adminTheme.css`, turned on by `useAdminTheme()` (same folder) in all three admin layouts; scoped to `body.aodo-admin` so the customer site is untouched.
- Admin look follows the Hungryman admin (`D:\Hungryman`), asked 5 Dec 2026, replacing the graphite/ember theme: black sidebar, white header, Poppins, standard Tailwind colours, 0.9 text scale (`admin-compact`).
- Every admin sidebar (Food/Quick/Master, Taxi, Service) uses one switcher, Food/components/admin/AdminModuleTabs.jsx, styled after the SMSPro admin (D:/Projects/SMSPro): black rail, coloured module tabs, Master button, peach/orange active item.

## Aodo release signing (2026-12-04)
Upload keystores live in `~/aodo-keystores/` (not in git); passwords in `~/.gradle/gradle.properties` as `AODO_USER_*`, `AODO_DRIVER_*`, `AODO_PARTNER_*`. Each app's `build.gradle` signs release with them if present, else with `debug.keystore`. Back these up: losing the upload key blocks Play updates until Google resets it. Firebase project is `aodo-0011`; Android packages `in.aodo.user`, `in.aodo.driver`, `in.aodo.partner`. Backend service account: `Backend-v2/.secrets/firebase-service-account.json` (a service account saved in admin Master settings overrides it). The `UPLOAD_*` keys without the AODO_ prefix belong to older projects; Aodo does not use them.

## Release builds on this Linux PC (2026-12-04)
7 GB RAM: build with `--no-daemon --max-workers=2 -Dorg.gradle.jvmargs="-Xmx2048m -XX:MaxMetaspaceSize=512m" -PreactNativeArchitectures=arm64-v8a` (the project gradle.properties asks for 4 GB). Use `./gradlew` (Linux), run `npm ci` first if node_modules is missing, and `chmod -x gradlew` afterwards (git tracks it non-executable). Each app needs `android/local.properties` with `sdk.dir=/home/ak/Android/Sdk` and `MAPS_API_KEY` (git-ignored). Finished APKs go in root `releases/` (git-ignored). First UserApk build took about 16 minutes.

## Feature flags (2026-12-03)
- Module on/off per deployment: `food`, `taxi`, `qc` (incl. Medical), `services`. Stored in `platform_feature_flags` (`_id: 'flags'`); read via `getFeatureFlags()` (`Backend-v2/src/core/settings/featureFlags.js`).
- Developer panel (2026-12-05): `aodo.in/developer`, web code in `Frontend/src/modules/Developer/`, API `/v1/developer/*` (`Backend-v2/src/core/developer/`). Own sign-in, storage keys (`developer_*`) and token role `DEVELOPER`; admin tokens get 403 there and vice versa. Feature Flags live only there. Access: admin account with `isDeveloper: true`, set with `npm run admin:developer -- <email>` (no API can set it).
- Developer panel > Environment & Keys (`/developer/keys`, page ported from Hungryman's Env Managements; backend `Backend-v2/src/core/envSettings/`). Keys saved in `app_env_settings` (grouped, AES-256-GCM, needs `ENCRYPTION_KEY` in .env; losing it makes them unreadable). Precedence: developer panel > old superadmin-saved value > .env. In use today: Razorpay, SMS India Hub, Firebase service account and web config, Maps browser/server key, rate limits (after reload). Petpooja, VoIP, voice calls, Cloudinary, SMTP, MSG91, SMSWala, OTP limits etc. are stored only ("Not used yet"); add the name to `IN_USE` in `Keys.jsx` when wired. Server `.env` is editable there; Reload servers works under pm2 only.
- Off = 404 from the gate in `apps/api/app.js` (`flagForPath`). Food is gated by a list of food-only prefixes, not all of `/v1/food`: auth, user, admin, platform, chat, inbox, banners, pages and webhooks are shared by every module. Add a new food-only route prefix to `FOOD_ONLY` there.
- Clients read `features` from `/v1/app-config` (web, UserApk) or `/v1/partner-app/config` / `delivery-config` (partner apps). Web: `Frontend/src/config/featureFlags.js` (`useFeatureFlags`, `adminModuleOn` = runtime flag AND build VITE_ENABLE_*).
- Env layout (as Hungryman): .env files hold startup keys only; service keys live in the developer panel (database) and the web reads Firebase/Maps from `/env/public` (`Frontend/src/config/runtimeEnv.js`, read at use time, not from `import.meta.env`). `npm run env:to-db [-- --apply]` in Backend-v2 moves old .env keys; the database is shared with the live server, so applying needs the user's go-ahead.

- Food, Quick, Taxi and Service admin tabs are on by default; only the developer panel's feature flags switch them off (the VITE_ENABLE_* build switches are gone, except VITE_ENABLE_MEDICAL_ADMIN). Not in .env any more: upload/log/body-limit/shutdown settings (code defaults), DISABLE_AUTH_LIMITS (on in development; now only OTP cooldowns, lockouts and socket connects, not the HTTP rate limits), OTP_FIXED_CODE (1234 when NODE_ENV=development is set).
- Rider sign-up/sign-in: QC has the same `/qc/auth/delivery/*` and `/qc/delivery/register` routes, so DeliveryApk uses QC when Food is off (`entryVertical()`).
- If backend tests fail at start with MongoMemoryServer `fassert()`, clear stale `/tmp/mongo-mem-*` (tmpfs full).

## Referral codes

Max 8 characters for everyone; generate only with `Backend-v2/src/core/referrals/referralCode.js`.


## Map

| Folder | What it is |
|---|---|
| `Backend-v2/` | Node + Express + Mongo modular monolith. Verticals: `food`, `taxi`, `quickCommerce` (qc), `serviceProvider` (home services, new 2026-11-24). Docs: `Backend-v2/STRUCTURE.md` |
| `Frontend/` | Vite + React admin panel (Food, Taxi, Quick Commerce; Master settings) |
| `UserApk/` | Customer app (React Native 0.88, Hermes, Reanimated 4, new architecture) |
| `RestuarntApk/` | Restaurant / QC seller partner app |
| `DeliveryApk/` | Rider / driver app |

Customer app tabs on Home: **Food, Rides, Dailyneeds** (the Services tab is not in the tab bar; the new home-services screens exist and are routed but unreachable from the UI, see "Home services" below). Dailyneeds = Quick Commerce = ONE store, no outlets.

## Environments

- **Local backend:** `cd Backend-v2 && node apps/api/server.js` (port 5000). Logs to `backend-local.log` when started with nohup.
- **Database:** one MongoDB Atlas cluster is shared by local and the deployed server. Seeds and banners made locally show on the server too.
- **Uploaded files are NOT in the database.** They live in `Backend-v2/uploads/` on each machine. After seeding images locally, copy the missing files to the server (list both sides, copy what is missing with `tar` over ssh, never overwrite).
- **Deployed server:** `187.127.165.150`, app on port 5200 (`http://187.127.165.150:5200/api/v1`). pm2 process `superapp-backend`, folder `/var/www/SuperApp/Backend-v2`, node 22. Another pm2 app, `noyo-backend`, is a different project: never touch it. The server runs `NODE_ENV=development` with a fixed OTP (see the OTP note in the assistant memory). The root password was shared in chat once: it should be changed and replaced by an SSH key.
- **Server deploy steps (each step verified before the next):** back up local edits (`git diff > /root/predeploy-*.patch`), `git fetch origin <branch>`, check the fetched commit equals the pushed one, `git checkout -f -B <branch> FETCH_HEAD`, `cd Backend-v2 && npm ci --omit=dev`, `node --check apps/api/server.js`, then `pm2 restart superapp-backend --update-env`, then `curl localhost:5200/health`. If health fails: check out the old commit, `npm ci`, restart. The old `deploy.sh` pulls `appzeto-uiux-upgrade`, which no longer exists on GitHub.
- **Server was last updated to:** commit `1d282b2` (branch `release/userapk-2026-11-19`), 2026-11-19.

## How the customer app reaches a backend

`UserApk/src/config.js`: `API_URL = __DEV__ ? DEV_API : DEPLOYED_API`. A release build uses DEPLOYED_API unless the line is edited.
For a build against the local PC (what the user mostly wants for testing):
1. Put the PC's Wi-Fi IPv4 in `API_URL` (`ipconfig`), and add the same IP as a `<domain>` in `UserApk/android/app/src/release/res/xml/network_security_config.xml` (release builds block plain http to other hosts).
2. Phone and PC must be on the same Wi-Fi. Windows firewall needs an inbound allow rule for TCP 5000 (added once by the user).
3. **Never commit** these two edits. Restore with `git checkout HEAD -- UserApk/src/config.js UserApk/android/app/src/release/res/xml/network_security_config.xml` before committing.
USB option (no IP at all): `adb reverse tcp:5000 tcp:5000` and `API_URL = http://localhost:5000/api/v1` (localhost is allowed). Needs `adb reverse` again after unplugging.
Build: `cd UserApk/android && ./gradlew.bat assembleRelease` (about 2 to 4 minutes, arm64 only). APK: `android/app/build/outputs/apk/release/app-release.apk`. It is signed with the debug keystore (not a Play Store signing key).

## Git and security

- **27 Nov 2026, again:** `origin/main` = `56448e2`, a rewrite of local `08bd287` (same message and author time 18:42, committer time 13:13) that adds `init` files to Backend-v2, DeliveryApk, Frontend, RestuarntApk, UserApk and changes their `package.json` scripts. Local `main` is clean. Not pulled, not merged, not pushed. Fetching is safe; never merge or build `origin/main`.
- **STOP RULE (2026-11-20): do not push to GitHub, and do not pull, clone or build from GitHub copies, until the user has rotated the GitHub credentials and checked their machines.** Something rewrites pushed commits (see below). Local clean commits `1d282b2` and `aee0464` (icons, Services removed) exist only on this PC. The server runs the clean `1d282b2` (verified by SHA before checkout).
- Branches on GitHub: `main` and `release/userapk-2026-11-19`. Both were force-updated by someone after I pushed: my `1d282b2` became `a28279f` (same message and timestamp, plus infected files) and `main` moved to `99f956e`. The repo is **public** (made public 2026-10-17).
- **`origin/main` commit `3b98eba` is poisoned.** It adds `init` files to `Backend-v2`, `Frontend`, `RestuarntApk`, `UserApk`, each with about 21,000 characters of obfuscated JavaScript hidden behind spaces after `init();`, and rewrites every `start/dev/build` script to run `node init &&` first. Do not merge it, do not run `node init`. The 2026-11-20 copy also appends a ~20,800-character hidden payload to line 100 of `Frontend/vite.config.js` (runs on `npm run dev/build`). GitHub's event feed shows every push under the user's own account, so it is either one of the user's own tools or machines, or a leaked token; this could not be told from here. Local working tree (searched for the payload marker and for lines over 3,000 characters) and the server were checked and are clean. The GitHub account and the machine that pushed it should be checked and tokens rotated; cleaning `main` needs a decision from the user (force-push).
- Never commit: `*.mp4`, `backend-local.log`, `UserApk/build-*.log`, new `screenshots/*`, and the dev-IP edits in `DeliveryApk/src/config.js` and `RestuarntApk/src/config.js`.
- Commit messages end with the Claude co-author line given by the harness.

## Customer app: key design decisions

- **Bottom bar changes with the service:** Food = Home, Orders, Wishlist, Profile. Dailyneeds = Home, Category, Orders, Wishlist, Profile. Rides = Home, Bookings, Profile (to be reconsidered). Code: `BARS` in `navigation/RootNavigator.js`.
- **Home tab pages stay mounted** (`components/KeepAlive.js`); switching a tab only shows or hides. Hidden pages stop timers and animations (`usePageActive`).
- **Small card icons are not SVG.** `components/MiniIcons.js` draws Plus, Minus, Star, Clock, Pin, Store with Views and Text. A Home page held 200+ SVG icons at about 8 ms each; this was the cause of the 200 to 250 ms tab-switch stall. The user approved this exception to the "lucide only" rule. Heart, section icons and big icons are still lucide.
- **Long lists are drawn in steps** (`components/Later.js`: `Later`, `ProgressiveList`; `components/HRail.js` FlatList rails). Rails bleed to the screen edge (`marginHorizontal -16`).
- **`hooks/useAsync.js`:** 45 s cache, requests with the same key share one in-flight call, `prefetch()` for press-in prefetch of restaurant and menu.
- **Pull to refresh:** `hooks/usePullRefresh.js` (spinner only from the user's pull, 0.7 s to 8 s).
- **Banners (Food):** zone-wise. App sends `lat,lng` to `/food/showcase-items/public`; server picks the zone; banner `zoneId` null = every zone; a banner linked to restaurants shows only where one of them delivers. Fields: heading (`title`), subtext (`label`), `badge`, `ctaText`, `textPosition` (9), `textColor`, `accentColor`, `overlay` (none, dark, gradient, light), `showCountdown` + `endDate`. Tap: one linked restaurant, or `ctaLink` `app:store99|refer|coupons|wallet|grocery`. Grocery banners use module `quick_commerce` and have no zone.
- **`/app-config` (public):** wallet switch, hero images (asked at `?w=800`), auth look, legal, `footer` (brand + taglines), `grocery` (search hint, list heading). Admin: Master > Platform settings > Customer app.
- **`/api/v1/files/public/...?w=<64..1600>`** returns a smaller WebP copy (cached in memory). All stored images must stay WebP.
- Dailyneeds Home: banners, Top Sellers (store's "recommended" flag; there is no sales count), Top Offers, Shop by Brand (brand = text on the product; picture = first product's photo), category rails, "appzeto" footer.
- Grocery list has price chips (sort, ranges, offers only) and unit price in the product sheet.
- **Wallet (2026-11-26):** one card per transaction (date + time, signed amount), tap opens `WalletTxn` (`screens/WalletTxnScreen.js`) with IDs, status, balance after, and share. Share receipt = `react-native-view-shot` screenshot shared with `react-native-share` (RN `Share` cannot send an image on Android); both are native, so adding or upgrading them needs an APK rebuild. "Balance after" is computed in the app from the current balance (no server field).
- Profile is the single account screen (Settings removed): Edit, Orders/Addresses/Wallet tiles, Appearance, Help, Refer, Logout, real Delete account (popup, then `DELETE /food/user/profile`).
- **Launch:** process start about 350 ms; Home first visible about 2.9 s because of the animated splash (`screens/SplashScreen.js`, timing constants at the top; it leaves when Home has data but not before `BLOB_END + 100` ms). Do not lengthen it: a client review called the app slow.
- Typography: font weights are one step lighter than the original (900 became 700, 800 became 600, 700 became 600, 600 became 500); card text and cards were made smaller.

## Partner sign-up documents (2026-12-01)
- Restaurant (Food) and Grocery (QC) sign-up documents are the admin's list: `core/partners/partnerDocuments.js`, collection `partner_document_settings` (`food`, `qc`). Admin page: Restaurants / Seller Management > Sign-up Documents.
- PAN, GST, FSSAI are built in and keep their old fields (payouts, GST invoices read them); they can be renamed, made optional or switched off, never removed. Added documents live in `extraDocuments[]` on the restaurant/store with their own status; form fields `doc_<key>`, `doc_<key>_number`, `doc_<key>_expiry`.
- Approved partners are never asked for a document added later; new sign-ups and fix-and-resubmit are. Ship backend and the partner APK together. Report/seed script: `node scripts/migratePartnerDocuments.js [--apply]`.

## Working rules (from the user and from mistakes)

- Reply in Hinglish, recommendation first, short; report only what was verified on the phone or by tests.
- Order of work set by the user: speed (Food, then Dailyneeds and Rides), then UI polish. Do the work section by section, not all at once.
- **Measure, do not guess:** `adb shell dumpsys gfxinfo com.user.superapp` (reset, act, read the 99th percentile), `atrace` traces, backend log line counts for request counts. The phone is 120 Hz; numbers are worst frame in ms.
- **No blind taps on the phone.** A blind tap sequence once placed a real grocery order. Tap only tab bars and "open screen" targets, look at a screenshot before the next tap near Cart, Checkout, ADD or Delete. Never turn auto-rotate on.
- The phone sleeps: `adb shell input keyevent KEYCODE_WAKEUP` and `adb shell svc power stayon usb` while measuring; switch `stayon false` after.
- Wi-Fi between PC and phone drops every few minutes (the phone then shows "No internet"). Fix: `adb shell svc wifi disable; sleep 3; adb shell svc wifi enable`. Numbers taken while the app shows an error screen are worthless.
- Windows shell traps: heredocs eat backslashes and break on some quotes (write patch scripts to a file with the Write tool); `sed -i` and file writes must keep CRLF files CRLF (patch scripts read `\r\n` first); node cannot read `/tmp` paths from Git Bash.
- The speed numbers and the failed experiments are in `PROGRESS.md`; do not repeat the failed ones (hiding pages with opacity, GPU texture cache, `removeClippedSubviews`, freezing pages by version).
- **Do not open the phone's photo picker for tests** (2026-11-26): it shows the user's private photos first, and leaving it with Back once still uploaded a file. Upload test images through the API with a generated dummy image; look only at the result screens on the phone.
- Product decisions 2026-11-26: no scheduled Food order (ever); "direct" pickup needs the kitchen's Ready; rider Incentives screen and partner bulk-upload screen are wanted (status in `PROGRESS.md`).
- Adding a native library to an app makes gradle rebuild native code for all 4 ABIs (30-40 min). "ninja: failed recompaction: Permission denied" -> delete `node_modules/react-native-reanimated/android/.cxx` and build again. For phone-only test builds, `-PreactNativeArchitectures=arm64-v8a` is much faster.
- Before installing a test APK, grep its bundle for the API URL (`unzip -p app-release.apk assets/index.android.bundle | grep -ao 'http://[a-z0-9.:]*/api/v1'`): on 2026-11-26 the partner `config.js` was back on the deployed URL mid-build and the APK was useless for local testing.
- RN 0.88 has no `StyleSheet.absoluteFillObject` (spreading it adds nothing); use `StyleSheet.absoluteFill`. A Google map inside an Android `<Modal>` shows the screen behind through it; full-screen map pickers use the Paper `Portal` instead (`UserApk/src/components/LocationPicker.js`).

## Admin panel browser testing (2026-11-20)
- Tool: `scripts/admin-crawl/` (`crawl.mjs` all routes, `roundtrip.mjs` master save checks, `setbrand.mjs` phone-test admin step). Playwright comes from the npx cache (`AppData/Local/npm-cache/_npx/e41f203b7505f1fb`); needs vite on :5173 (`npx vite --port 5173 --host 127.0.0.1` in `Frontend/`, dev mode, first load is slow) and the backend on :5000. The dev login form is prefilled by the panel in dev mode (account from `npm run seed:admin`).
- Run ONE script at a time against the backend: the anonymous rate limit (per IP, Redis `rl:*` keys) returns 429 and makes pages look broken. Clear it by deleting `rl:*` keys in Redis.
- Result 2026-11-20: 481 static routes, 442 PASS, 34 WARN, 5 FAIL (details in PROGRESS.md). Taxi owner/pooling/bus/subscription/third-party screens call backend routes that do not exist.
- PASS = loads without errors, not "feature works". Quote percentages only with that meaning; device-side proof so far is 1 setting (customer app brand name).
- Phone test method that works: admin sets a value, `adb shell am force-stop` + relaunch, swipe to the spot, `adb exec-out screencap`; `uiautomator dump` to /sdcard failed. Always restore the test value.

## Home services (2026-11-24)

New vertical `Backend-v2/src/verticals/serviceProvider/` (collections `sv_*`, API `/api/v1/services/...`), workers only, no vendors. Full record: `Backend-v2/docs/services-vertical-plan.md`. Not Food or QC: it has its own zones, catalogue and bookings.

- **Actors and apps.** Admin panel (`Frontend/src/modules/ServiceProvider/admin/home`, route `/admin/sp/*`, menu in `Frontend/src/modules/Food/utils/spSidebarMenu.js`; the old `ServiceProvider/admin/config/adminMenu.json` is unused): Dashboard, Workers, Customers, Bookings, Service Category, Services, Zones, Payouts (`money/*`), Finance, Reports, Support Tickets, Reviews, Notifications (not built, says so), Settings. Workers use the Partner app (`RestuarntApk`, third card "Service Partner", vertical `worker`). Customers use `UserApk` (`ServicesScreen`, `ServiceDetailScreen`, `ServiceBookingScreen`, `ServiceBookingStatusScreen`, `ServiceBookingsScreen`). The Home tab bar still has NO Services tab, so these screens are not reachable from the UI yet.
- **Auth.** New role `WORKER` (`core/auth/guards.js`): tokens only for approved workers, re-checked on every request with a ~15 s cache, so any route that suspends or closes a worker must call `auth.invalidate('WORKER', id)`. Admin permissions `sv_catalog, sv_zones, sv_workers, sv_bookings, sv_finance, sv_settings, sv_customers, sv_reports, sv_support` (the last three added 2026-11-26). The admin frontend opens `/admin/sp` for super admins only.
- **Booking flow.** searching, accepted, on the way, arrived (start code), in progress, work done (completion code), completed; side paths cancelled and no_worker. Price, rules and cancel charges are copied onto the booking when it is made.
- **Dispatch.** Eligible = approved, online, gives the service, inside the zone, seen in the last 10 min, free at that time (admin gap included), under the cash limit. Waves 3 / 3 / 4 / rest, nearest first, every admin-set wave time. First accept wins (one conditional update). Instant rings, scheduled is silent.
- **Money.** Paid after the job: online (Razorpay, with a webhook) or cash marked by the worker; one of them, once. Commission % is the one at booking time. Online: worker wallet is credited. Cash: the worker owes the commission (`duePaise`), taken from earnings when there are any; at or over the admin cash limit no new jobs. Withdrawals need bank details, min Rs 100, one at a time; admin approves, pays with a bank reference, or rejects. Cash deposits recorded by the admin clear dues. A late-cancel fee uses the same payment path and blocks new bookings until paid or waived. Core `wallets` and `payout_requests` now accept owner type `WORKER`.
- **Tracking.** `GET /bookings/:id/tracking` only while on the way or at the door; the Partner app posts its place every 8 s while travelling (app must be in front).
- **Customers (2026-11-26).** A services customer = anyone with at least one `sv_bookings` row (the customer account is shared by all verticals). Block = a row in `sv_customer_blocks`; it only stops NEW services bookings (403 `CUSTOMER_BLOCKED` in `bookings.service.js create`), not Food/Rides; a blocked customer can still see bookings and raise tickets.
- **Support tickets (2026-11-26).** Own collection `sv_tickets` (not the Food `support_tickets` inbox), numbers `SVT-000001` (counter `sv_ticket`). Customer API `/api/v1/services/support/tickets`, worker API `/api/v1/services/worker/support/tickets`, admin `/services/admin/support/tickets` (reply turns open into in_progress; closed must be reopened before answering; `waiting=1` = customer/worker spoke last). Statuses open / in_progress / closed; refund request = category `refund` (starts high priority). No push to the customer on an admin reply yet. UserApk screens: `ServiceSupportScreens.js` (ServiceTickets, ServiceNewTicket, ServiceTicket), reached from Help ("Home services") and the booking status screen ("Need help with this booking?"). The worker app has NO ticket screen yet.
- **Reports (2026-11-26).** `/services/admin/reports/{bookings,revenue,workers,cancellations}?from=&to=` (YYYY-MM-DD, India-time days, default last 30, max 366). Revenue is by payment date; "gave back" for workers is all-time (`cancelCount`). CSV is built in the admin page.
- **Worker test account (dev DB, 2026-11-26):** `DEVICE TEST Worker` 9800000777 (approved, Fan Repair), dev OTP 123456 (6-digit flows use `123456`; 4-digit flows use OTP_FIXED_CODE). Made for a device test; delete it when that test is finished (see PROGRESS.md 2026-11-26 12:45-14:06).
- **Partner app support panel:** `RestuarntApk/src/screens/worker/SupportPanel.js` is an RN `Modal`; Android Back with the keyboard open closes it (known bug, not fixed yet), and the app's toasts are hidden behind it.
- **Bookings filter.** `?status=ongoing` = accepted, on_the_way, arrived, in_progress, work_done.
- **Tests.** `cd Backend-v2 && node --import ./tests/setup.js --test --test-reporter=spec tests/services.*.http.test.js` (63 on 2026-11-24; 77 incl. `services.customers-support-reports.http.test.js` on 2026-11-26). The harness passes a fake clock, push sender and payment gateway into `createServiceProviderModule({ otp, now, push, gateway })`.
- **Hard-coded values worth knowing** (in code, not settings): scheduled booking 30 min to 30 days ahead; max 3 open searches per customer; presence 10 min; start allowed 90 min before a scheduled job; 5 wrong codes lock 15 min; min withdrawal Rs 100; ETA = straight line x 1.4 at 25 km/h.
- **Not verified.** Never run on a device or in a browser; apps and admin pages were only syntax-checked. No native ring or background location for workers.
- **Security note.** An obfuscated blob (`function splitLane`) was found and removed from `Frontend/vite.config.js` and 5 `init` files on 2026-11-24; see `PROGRESS.md`. Re-check after pulls. Do not run `node init`-style scripts that nobody wrote.

## Bulk orders (2026-11-23)
- Setting key `orders.bulk`; slabs live on the QC variant (`bulkSlabs`); order carries `orderType` + `bulk` (approval status, deadline, allowed vehicles, noRiderSince). Approval reuses status `created`; the sweep (`expireStale`) handles the bulk deadline.
- Allowed vehicle keys are only: bike, bike_lite, scooter, auto, auto_lite, three_wheeler, cab (no pickup/tempo).
- Full-suite runs take ~25-30 min; `npm test` has known failing/flaky tests (see PROGRESS.md), compare against the baseline before blaming a change.

## Taxi finish + Food device test (2026-11-24)
- **Taxi:** bidding (counter-offers: `TaxiRideBid`, `rides/bidding.js`, routes `/rides/:id/counter`, `/bids`, `/bids/:id/accept|reject`; offers carry `counterChoices`; floating driver card has a Bid button via push `bid=1`), rental online advance via Razorpay (book, pay, verify, 30-min expiry, cancel refunds to wallet), Add-service never replaces an existing vehicle/city, woman voice before the ring (`DeliveryApk/.../DeliveryVoice.kt`). All device-verified on one phone. SOS deliberately not built. Taxi ~88% device-tested.
- **Food device test (user + partner + rider apps, admin in browser):** see PROGRESS.md (2026-11-24) and the auto-memory file `session-summary-2026-11-24`. Overall ~59% device-tested; ~125 checks remain, listed slice by slice there.
- **MUST run on every database at deploy:** `node Backend-v2/scripts/migrateWalletPaymentIds.js` (wallet payment failed with E11000 on a real DB with two wallets that each had a top-up; fixed by a `paymentIds` array + unique partial index). Already run on the Atlas dev DB.
- **Deploy checklist:** RAZORPAY_WEBHOOK_SECRET + key id/secret in the server .env; Firebase; Maps key; HTTPS URL + dashboard webhook (payment.captured, payment.failed, order.paid); NODE_ENV=production + SMS provider before real users.
- **Dev setup facts:** the Atlas DB in Backend-v2/.env is the user's own dev data (migrations OK). Backend for phone tests: `PORT=5055 node apps/api/server.js`, `adb reverse tcp:5000 tcp:5055`; temp APKs use DEPLOYED_API=localhost:5000, revert with `git checkout src/config.js`. Test logins: customer 9111111101 (OTP 1234), partner 9770010027 and rider 9910000003 (OTP 123456), admin admin@superapp.dev / Admin@12345.
- **Recurring bug class in the user app:** an error or empty state rendered BELOW the visible part of a scroll (cart notice, address form, menu search). Check every form and list for it.
- **2026-11-25:** Food device test now ~66% overall (phone only). Config trap: `UserApk/src/config.js` and `RestuarntApk/src/config.js` had `DEPLOYED_API=http://localhost:5000` committed; they are set back to the deployed URL (uncommitted). For a phone build edit it temporarily to localhost:5000, build, then set it back (do not `git checkout`, HEAD has localhost). Admin broadcast needed `CUSTOMERS`/`RESTAURANTS` target values (fixed). Details in PROGRESS.md 2026-11-25.


## Services home + tab + popular + images (2026-11-25, later session)

Nothing here is committed. The admin switch and the Delivery popup were never run; the UserApk screens were installed on the phone and the user looked at them, with no scripted check.

- **User's fixed layout rule (2026-11-26, after a wrong 6-per-row / 5-per-row version):** Service Categories = **4 per row x 6 rows (24)**; Popular Services = **2 per row x 5 rows (10)**. The Services switcher icon (Wrench) has its own `turn` motion in `Premium.js` `MOTION` (the shared `swing` was too small to see on a wrench).
- **Home (Services tab of Home), `UserApk/src/components/ServicesHome.js`:** banners, promise strip, then ONLY categories: 4 per row, 24 (6 rows, `HOME_CATEGORY_LIMIT`). The "Service Categories" header has an arrow only (no text) that always opens `ServiceCategories` (all categories + search). Under the categories: "Popular Services" = services the admin ticked `isPopular`, 2 per row (`ServicePopularCard`: image, category, time, price, Book button), arrow to the full list; hidden when none are popular or while searching. A typed search shows only matching services. The Bookings button beside the search box was removed (`HomeScreen.js`); bookings stay on the Bookings tab.
- **New Services tab (bottom bar for Services = Home, Catalog, Bookings, Profile):** the route is named `Catalog` because the stack screen `Services` already exists (a nested navigate would hit the wrong one); the label read by screen readers is "Services"; icon Wrench. `screens/ServicesCatalogScreen.js`: search, 6 rows of categories (24, arrow to all), then the "All Services" list (`ServiceCard`). `CategoryGridFour` and `SectionHead` are exported from `ServicesHome.js` and reused. `__tests__/bottomTabs.test.js` updated; Screens + bottomTabs = 53 pass.
- **Popular flag (backend + admin):** `isPopular` on `sv_services` (`catalog.models.js`), admin zod field + `toDoc` + `presentService` (`catalog.admin.routes.js`), public `toPublicService` (`publicCatalog.js`). Admin page `Frontend/src/modules/ServiceProvider/admin/home/Services.jsx`: a "Popular service" switch in the form and a Popular column with a direct toggle. Dev DB: 6 services marked popular for the demo (AC Service, Fan Repair, Haircut, Tap Repair, Switch & Socket, Bathroom Cleaning). The local backend was restarted on :5000 for the model change. The admin switch is only syntax-checked.
- **Pictures for the 24 extra categories (Carpentry ... Solar) are now real photos**, set by the new `Backend-v2/scripts/seedCategoryImages.js <folder>` (files named by key, e.g. carpentry.png; the category and all its services share the picture; `app-fridge` is service-level; missing keys are skipped; stored as WebP via `fileStorage.put`). Sources: 16 Canva AI photos (carpentry, painting, pest-control, sofa-carpet, ro-purifier, cctv-security, furniture-assembly, glass-aluminum, waterproofing, massage-spa, pet-grooming, tailoring, solar-rainwater, ro-chimney, geyser-heater, inverter-ups); 8 free stock (Openverse, no key needed): car-wash + laundry-ironing (CC0, rawpixel), gardening-lawn (Commons, CC BY-SA 4.0, John Robert McPherson), tv-mounting + bike-service (BY-SA 2.0), packers-helpers + computer-wifi (BY 2.0), mattress-cleaning (CC0). Credits: `Backend-v2/scripts/seedData/services/credits.json`. Attribution is needed before a public release.
- **Still weak (open):** Refrigerator Repair (icon card; no good photo found), and four of the first six: Washing Machine (shopfront), Full Home Cleaning (empty office), Wiring Fault (man at a meter box), Water Tank. Bike, Packers and Mattress are only "okay" stock photos.
- **Re-seed trap:** `scripts/seedServices.js` still holds the OLD image hashes in its `IMAGES` map; re-running it puts the old pictures back on the extra categories. The new pictures live only in the dev DB and file storage (the PNG sources were in the session scratchpad, which can be cleared). Re-point the map or re-run `seedCategoryImages.js` after a re-seed.
- **Canva facts (for next time):** `generate-image` allows 20 calls/min and returns a 200 px preview only; full size needs `create-design` (one image, "full-bleed, no text") then `export-design` png 1080. `create-design` works ONE at a time and only after a long gap (about 5 min after a success); parallel subagents all hit `quota_cooldown`. Five more photos exist as Canva media but were never exported (tv MAHb7LmX1Ss, bike MAHb7N55mko, packers MAHb7PlqFlA, mattress MAHb7GfD7Tk, car-wash MAHb7NHeFC8). The Openverse API works without a key (`category=photograph&license_type=commercial`); Wikimedia Commons thumbs only accept standard widths (use 960px), and its search is mostly junk for service photos.
- **DeliveryApk popups:** the logout popup was the plain system `Alert`. `ProfileScreen`, `TaxiProfile`, `ActiveJobScreen` and `RentalStaffScreens` now import `Alert` from `components/AppAlert` (same call). `AppAlert.js` was polished: icon chosen from the words (logout, delete, cancel, question), a coloured disc inside a soft halo, fade + scale entrance, pill buttons. Syntax-checked only; DeliveryApk was NOT rebuilt or installed. UserApk already had its own dialog (`Kit.js` confirm). RestuarntApk has an `AppAlert` too and one file still using the native Alert (not touched).
- **Builds:** UserApk release builds #117 to #120 were installed on the phone against the local PC backend (`adb reverse tcp:5000 tcp:5000`); `UserApk/src/config.js` `DEPLOYED_API` was set to `http://localhost:5000/api/v1` for that (this equals HEAD; the working copy had the deployed IP before). Do not commit a config that points at the wrong place.

## Food device test, late night 2026-11-25 (about 92%)

Detail per check is in `PROGRESS.md` (entries "admin form saves", "wallet / coupon / dark mode", "user app checks", "phone verification", "small fixes batch", "admin checks", "offline recovery"). Percent is a check-count estimate, not production readiness. Lasting facts only:

- **Which backend the admin panel uses:** on 2026-11-26 the Vite admin (`127.0.0.1:5173`) was calling `http://localhost:5055/api/v1`, not :5000 (checked in the browser). Check with a request log before saying which backend to restart. To try new backend code without touching a running backend: start a second API on another port with no scheduler/sockets and redirect the browser with Playwright `page.route` (script kept in the session scratchpad, pattern: connectMongo, connectRedis, createApp({ modules }), listen).
- **Partner app (RestuarntApk) release build:** use `./gradlew.bat assembleRelease -PreactNativeArchitectures=arm64-v8a` (the test phone is arm64). A full build failed on the x86_64 reanimated native step while RAM was low; arm64 only worked (40 min when Metro reset its cache). Package `com.partner.superapp`. The restaurant "Sarwate Paratha Gali" logs in with 9770010027 (OTP 123456); its Log out is at the bottom of Explore, right next to Delete account (careful).
- **Phone surprise switches (2026-11-26):** other apps came to the front twice during a test (the customer app after a tap at y=1515 on the partner bottom bar; the rider app's Incentives screen with no tap at all). Screenshot and check mCurrentFocus before every tap.
- **Phone test setup:** backend for the phone is `PORT=5055 node apps/api/server.js`; `adb reverse tcp:5000 tcp:5055`. The reverse flips back to 5000->5000 by itself after builds/installs: run `adb reverse --list` before every phone step. Port 5000 is the user's own backend (used by the admin panel/Vite); do not restart it.
- **Release build for the phone:** temporarily set `DEPLOYED_API` to `http://localhost:5000/api/v1` in the app's `src/config.js`, build (`gradlew assembleRelease`), install, then set it back to the deployed address (`https://aodo.in/api/v1` since 4 Dec 2026). A UserApk build once left it on localhost; verify all three config.js files after every build.
- **Admin browser helpers** (untracked, `scripts/admin-crawl/dev/`): `snap.mjs` (open a page, click/fill, screenshot), `probe.mjs`, `tax.mjs`, `subadmin.mjs`, `sublogin.mjs`, `foodsave.mjs`, `foodedit.mjs`, `radd.mjs`, `comm.mjs`, `cleanup.mjs`. Git Bash needs `MSYS_NO_PATHCONV=1` and Windows-style output paths. Test records created through the admin are deleted again at the end.
- **Rider approval is per business:** `food_delivery_partners` and `qc_delivery_partners` are separate records. Rider 9910009911 is approved for Food but QC is `pending` in the database even though the admin Approve dialog showed QC ticked (path not yet checked). The rider app now re-asks the link at startup so Profile says "pending approval" instead of "not registered".
- **Scheduled orders do not exist for Food** (no checkout UI, no backend field): a product decision, not a failed test.
- **Admin-created restaurants** are Approved and "Taking orders" at once but have no zone (the wizard does not ask); admin can save a food without a photo while the partner app needs one. Both are open product questions.
- **Admin tax report** is the tax actually charged on orders; the old "calculate method" and "tax rate" dropdowns did nothing and were removed.
- **Sub-admin scoping works:** a sub-admin with only Taxi "Passengers: View" lands in Taxi Passenger Management and every other page says "This page isn't part of your access"; a deleted admin cannot log in.
- **Rider reviews page** (`/admin/food/delivery-partners/performance`) needed a field mapping (frontend fixed); the backend `subjectId` for the Delivery Boy ID column needs a restart of the running backend.
- Open decisions for the user: remove the Bhookingo app from the test phone, stuck-order timeout hours (accepted/preparing orders have none), confirm dialog when a cart from another restaurant is replaced, zone for admin-created restaurants, photo rule for admin foods.

## QC test round (2026-11-26)
- Order agreed with the user: QC is tested before Service Provider; commit only after the other parallel sessions finish; bulk orders are tested later.
- QC keeps its own copies of many Food files (offers, partner finance, landing/banners, admin reviews). A Food fix does NOT reach QC by itself: when fixing Food, check the `quickCommerce` twin file too.
- The admin crawler `scripts/admin-crawl/crawl.mjs` points at a deleted npx cache. Load playwright from another folder that has it and launch with `executablePath` = `ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-win64/chrome-headless-shell.exe`. The admin panel (Vite :5173) talks to the backend on :5055.
- `/admin/quick-commerce/outlets`, `/outlets/documents`, `/store-99`, `/combos` give 404s. They are Food pages the shared router also mounts under the QC path; no QC sidebar link reaches them. They are not QC bugs.
- The rider phone test for QC is pending until the phone is free (see PROGRESS.md for the list).
- QC zone check (open, found by code read): UserApk sends no location for QC sellers/catalog and QC `/public/foods` ignores lat/lng. The device test must try an address in the zone, outside all zones, in another zone, checkout there, and an address change (cases in PROGRESS.md "QC zone gap").

## Popular Services cards (2026-11-26)

Card = % OFF badge, name, rating (count), estimated time, price + cut MRP (UserApk ServicesHome.js). 10 popular services in dev DB. Ratings are seeded demo values, not from real bookings. Seen on the phone (release APK, local backend) 2026-11-26.

## Food + Taxi device test status (2026-11-26)

- Full record (what passed on the phone / admin browser, bugs fixed, what is open): `PROGRESS.md`, section "Food and Taxi device test: full record". Keep it current when more is tested.
- Counted (27 Nov 12:45): Food 142/148 = 96%, Taxi 82/83 = 99% passed on screen (counted check list). The 7 left need the user: current location, share sheet, 2 real pushes, 2 cameras, "row needs fixing".

## Request cards (floating card over other apps), 2026-11-26

- Native: DeliveryApk `DeliveryOverlay.kt` + `DeliveryAlerts.kt`; Partner app `RequestOverlay.kt` + `OrderAlerts.kt`. The two overlays are separate copies: change both.
- Rule: app on screen = in-app; unlocked + overlay allowed = card; locked, not allowed or draw failure = full-screen notification (Android does not draw overlays over the lock screen).
- Request keys everywhere: `order:<orderMongoId>`, `ride:<rideId>`, `job:<bookingId>`. A new request type needs all of: data-only push with expiry, native handler, queue entry, `request_closed` push, JS handling of the Accept / Reject answer (answers are applied once).
- Native code never holds the sign-in token. Refusing with the app closed uses a signed pass (`core/notifications/offerPass.js`, taxi: `offerToken.js`) that can only refuse that one offer.
- A data-only push shows NOTHING on an app build that has no handler for its type: ship backend and APK together.
- Restaurant card has no Reject on purpose: the backend reject cancels the order.
- Sign-out and ring (2026-11-30): the native push services ring only while the app has said "signed in" (`setSignedIn` on `OrderAlert` / `DeliveryAlert`, SharedPreferences, unknown = signed in). Sign-out also removes the push token (asked of the phone if push never started), sends it in the logout body, deletes it on the phone, and the rider goes offline first. Taxi drivers: `DELETE /taxi/drivers/fcm-token`.
- Sign-out ring test (2026-11-30, phone CPH2695 `RCC6TKA6MZ75UWDQ`): 11/13 PASS (PROGRESS "Sign-out safety device test"). Method: a node script reads the account's tokens from the dev DB and sends the same data-only ring push with fake ids and a short `expiresInSeconds` through firebase-admin (`FIREBASE_SERVICE_ACCOUNT_PATH`); never tap Accept on such a card. Ring check: `dumpsys audio` shows a `USAGE_ALARM` player `state:started` for the app's pid. Removing an `adb reverse` does NOT cut the app off (open keep-alive connections stay): stop the server to test "no server". Both gaps found then (a pending partner's code check left the phone token on that account; a double-tap left a Log out dialog open) were fixed in code the same day: a fresh FCM token at sign-in when nobody is signed in, and `Alert.dismissAll()` at the end of sign-out.

## Live location, 2026-11-26

- Server: `core/tracking/{locationRules,locationSharing,riderPosition}.js`. Native code uses location tokens (`GET .../location-token`) and posts `/v1/location`.
- A position always travels with its age (`ageMs`); the server stores the time it was taken. Never resend an old fix without its age.
- Dispatch limits: food/grocery 90 s, worker 180 s, taxi 90 s; accuracy 200 m preferred, 500 m ceiling. Switch off with `LOCATION_FRESHNESS=off` or the `tracking.*MaxAgeSeconds` settings = 0.
- React Native JS timers stop in the background: anything that must keep running there belongs in the native service (`LocationShareService.kt`, one copy per partner app: change both). The service must be started while the app is on screen.
- A new kind of partner who needs tracking: register with `registerLocationTarget`, add a `location-token` route, start the service from the app.
- Tests run with `LOCATION_FRESHNESS=off` (tests/setup.js); `tests/liveLocation.test.js` passes its own limit.
- The wide backend run takes close to 10 minutes: run it in the background.

## Phone background limits (found on OPPO, 2026-11-26)

- A foreground service is NOT enough on OPPO/realme/OnePlus-type phones: the app is frozen soon after screen off unless its owner chose "Allow background activity". The standard battery-optimisation whitelist did not help. Test any background feature with the screen off for 3+ minutes (`adb logcat -b all | grep OplusHansManager`).
- Android 11+ does not let an app open its own "Display over other apps" switch; open App info and name the row.
- `DriverMarker` (UserApk) animates by itself: never feed it a per-frame position.

## Offers and coupons in the customer app (2026-11-26)
- The server echoes a coupon code even when it refuses it: a coupon is applied only if `pricing.appliedCoupon` is set (or discount > 0); the reason is `couponRejectedReason`.
- BOGO: the server splits the line (free half has `price: 0`, `isBogoFree`, `bogo`); `pricing.subtotal` already excludes the free units, `pricing.bogo.savings` is what was given. The customer menu and dish feed send `bogo.label` per dish. App helper: `UserApk/src/utils/bogo.js`.
- BOGO and free-item offers are created in the web panel only; the partner app can only switch them on or off.

## Pictures reach the server with the code (28 Nov)
- `uploads/` is not in git. Catalog pictures (banners, menu, products, brands, services, taxi art, platform) go through `Backend-v2/seed-assets/public`: run `cd Backend-v2 && npm run assets:collect` after adding pictures locally, commit `seed-assets`, push; at start the API copies missing files into its upload folder (never overwrites). Never add `uploads/private` or a person's photo folder (list in `src/core/files/seedAssets.js`). The banner "grey on the phone" bug on 28 Nov was exactly a local-only file.

## Local device testing (how it was done)
- Builds (30 Nov): never run `gradlew` in an app folder while another session builds the same folder (check running `gradlew` command lines first); a clash broke 6 partner builds and the shared Gradle transform cache. `-PreactNativeArchitectures=arm64-v8a` builds only what the test phones need.
- Partner app (30 Nov): text follows the phone's font size up to 1.3x (`MAX_FONT_SCALE` in `RestuarntApk/src/theme/typography.ts`; was locked at 1x), so new partner screens must survive 1.3x text. Auth status `offline` (saved session, server unreachable at start) shows `components/OfflineScreen.js`, not the sign-up screen. A worker cannot close the account while a job, payment, due, withdrawal or wallet money is open (409 `details.code`).
- Razorpay is in TEST mode on the dev server (`rzp_test`): test card 5267 3181 8797 5449, any future expiry, any CVV, any OTP -> "Payment Successful". Live map without moving the phone: post positions to the local API with a location token (`GET .../location-token`, then `POST /v1/location { tokens, latitude, longitude }`).
- Wi-Fi instead of USB (27 Nov): firewall rule "SuperApp dev API 5057 (LAN)" allows TCP 5057 from the LAN; build with `DEPLOYED_API = 'http://<PC Wi-Fi IP>:5057/api/v1'` (PC was 192.168.1.3), restore after. The app draws edge to edge, so screens must lift inputs above the keyboard themselves (`UserApk/src/hooks/useKeyboardInset.js`).
- Another server with OLD backend code also works on the dev Atlas DB (probably the deployed one): rider offer pushes without `pay`/`pass`/`vertical` come from it. Rider-card bugs are unreliable until it gets its own DB.
- Indoor phone: no fresh GPS, so taxi dispatch skips the driver (90 s). For a test, keep `taxidrivers.lastLocationAt` fresh in the dev DB, then stop.
- API: `cd Backend-v2 && PORT=5055 node apps/api/server.js`, then `adb reverse tcp:5000 tcp:5055`. Server code changes need a restart (or a second port and a new reverse).
- Phone build: set `DEPLOYED_API` in the app's `src/config.js` to `http://localhost:5000/api/v1`, `./gradlew.bat assembleRelease -PreactNativeArchitectures=arm64-v8a`, then RESTORE the deployed address. If a build is interrupted, check config.js and rebuild (the APK is left broken).
- Packages: com.user.superapp, com.partner.superapp (activity com.superapp.restaurant.MainActivity), com.driver.superapp. Test phone screen 720x1604.
- Dev test accounts (OTP 123456): customer 9111111101 and 9111111177, restaurant 9770010027, grocery seller 6666666661, rider/driver 9910009911.
- Helper scripts are kept in the Claude memory folder, `test-tools/` (focus-checked adb action, order flow, rental data, coupon and BOGO setup, counted record).

## Service Provider (home services) device test (2026-11-28)
- Second test phone: Motorola Edge 70 Fusion `ZD22338DC3`, screen 1272x2772 (tap coordinates differ from the 720x1604 OPPO); with two phones attached always use `adb -s` / `ANDROID_SERIAL`. Test accounts: worker 9600077777 (OTP 123456), customer "Test" 9999999999 (4-box OTP 1234). Start and completion codes are in `sv_bookings.codes` (dev DB). A wrong code 5 times locks the booking's codes for 15 min (`otpLockedUntil`; unset it in the dev DB to continue).
- Admin panel without touching another session's Vite (:5173 points at :5000): `cd Frontend && VITE_API_BASE_URL=http://localhost:5055/api/v1 VITE_BACKEND_PROXY_TARGET=http://localhost:5055 node_modules/.bin/vite --port 5199 --strictPort`, routes under `/admin/sp/...`; headless Playwright helper in the Claude memory `test-tools/adm.mjs` (set its origin to :5199).
- Config restore trap: set ONLY the line that starts `const DEPLOYED_API` (DEV_API differs per app), and check both `RestuarntApk/src/config.js` and `UserApk/src/config.js` with `git diff --numstat` after every build (UserApk was once left on localhost).
- Partner worker app (`RestuarntApk/src/screens/worker/`) is Home / Bookings / Earnings / Profile behind the shared `TabBar` (optional `tabs`, `badges` props); the live job state is ONE hook, `useWorkerJobs`, for every tab. Worker jobs carry `earning {worker, commission}`; past jobs come from `GET /services/worker/jobs?scope=past`.
- User decision: a worker's bank/UPI details are taken at sign-up (`POST /services/worker/register`: `bankHolderName`, `bankAccountNumber`, `bankIfsc`, `bankUpiId`; shared schema `worker/bank.schema.js`; admin sees the account number as the last 4 only; bank is never part of the sign-up draft). Deployed older partner apps cannot sign up until updated: ship the backend and the partner APK together.
- Status and the point-wise list of what is left: top of `PROGRESS.md` (about 90%, 52/58 at the end of 30 Nov). The dev DB holds the test worker 9600088888, now APPROVED (approve / suspend / reactivate already tested); delete it when the test ends. The OPPO CPH2717 (`G689KN4TNFY545AU`) has the local-API partner and user APKs installed (bank sign-up, 4 tabs, 119.80 amounts); `appops set` and `pm revoke` are blocked on it, use the Settings pages. Another session may point `UserApk/src/config.js` at its own LAN IP: leave that alone.

## UserApk theme delivery (2026-11-28)
- The light/dark theme is read from small stores per "zone" (`src/theme/ThemeContext.js`), not from a context value: React re-rendered hidden pages on every switch even when a nested provider held the old value. Hidden parts are wrapped in `DeferredTheme` (`KeepAlive`, `Later`, bottom tab pages) and catch up later; `useDeferredValue` did not hold them back on the Oppo test phone. Any new screen that needs its own colours must read `useTheme()` / `useThemedStyles()` only.
- Measuring a UI switch on the phone: temporary `console.log` lines are visible in logcat (release build too); adb screenshots cost 0.5-1 s each, so use logs for timing. Check that every new import is present before a build: a missing one crashes the app at start (native tombstone), esbuild does not catch it.
- Several sessions can work on the same files and the same phone (28 Nov: a second session added `src/utils/renderTimer.js`): re-read a file before editing, use anchored edits, and stop tapping when a tab changes on its own.

## UserApk tab switching (2026-11-28)
- Result on the test phone (OPPO, release build): to Home from any bottom tab 175-520 ms -> 29-48 ms (longest frame), top module bar 96-124 -> 29-39 ms, Orders / Catalog first visit 200-340 -> 50-100 ms. Method: `adb shell dumpsys gfxinfo <pkg> reset`, tap, wait, read `framestats` (IntendedVsync column 3 to FrameCompleted column 18); the script must stop when the app is not in front. `top -H` samples show the JS thread (`mqt_v_js`).
- Cause: bottom-tabs hands every tab page NEW navigation/route props on each switch, so a plain `React.memo` never held and HomeScreen / Orders re-rendered every time. Fix: `tabPage` in `navigation/RootNavigator.js` has a `never` comparator and a stable page element. Do not turn it back into a plain memo.
- `useFocusedService` (`navigation/activeService.js`) listens to focus/blur and does not re-render on blur.
- `ProgressiveList` (`components/Later.js`): a tab built in the background draws only its first rows until it is first in front; `trimOnBlur` (Orders, Catalog) cuts the list back 0.5 s after the tab is left, because re-attaching a fully drawn list was a 180-340 ms frame. Steps: Orders 2 rows / 60 ms, Catalog 1 row / 50 ms.
- `openBanner` in HomeScreen keeps ONE identity (reads `openRideService` and `where.point` through a ref). It goes to all four tab pages; a changing one re-rendered Food, Dailyneeds, Rides and Services (100-337 ms each).
- Tried, no gain, removed: `detachInactiveScreens={false}` (same or worse), starting idle animations 350 ms after focus.
- Not done: after a cold start the JS thread is busy about 7 s in the first 18 s (4-6 lists load per tab); no comparison with WhatsApp or the Play Store app was made. Temporary profiling code (`utils/renderTimer.js`) was removed.
- Follow-up (28 Nov 16:55): top-bar switch now 33-53 ms (idle 30). Module state is in `navigation/homeModule.js` (NOT HomeScreen state); `KeepAlive` slides pages from a shared value. Do not put the open module back into useState, and do not toggle zIndex/transform/pointerEvents on pages from React props. Profiling: `perfetto -t 7s sched gfx view input -a com.user.superapp`, pull with `MSYS_NO_PATHCONV=1`, read with python `perfetto.trace_processor` (JS thread was idle; cost was UI-thread traversal/record).
- Tab bar (28 Nov 17:10): icons are hardware textures and `TabItem` is memoised; keep both (SVG re-recording was 3-11 ms per icon per frame). Haptic `tab` (50 ms, `utils/haptics.js`) on the bottom bar and the four Home modules is a deliberate exception to DESIGN.md, requested by the owner.
- Gotchas: a second `gradlew` in the same `UserApk/android` breaks the bundle file (wait for it); other sessions install APKs on the same phone and each install logs the app out (log in again, test customer 9111111101, 4-box OTP 1234); with two devices attached set `ANDROID_SERIAL`.

## UserApk startup and permission dialogs (2026-12-01)
- A system permission dialog pauses the app AND its JS timers (setTimeout does not fire until it is answered). Never ask a permission at launch over the splash: the splash mounts Home by a timer. Notifications are asked after Home is ready + location answered + 3 s (`utils/push.js`); new permission asks should wait for `locationAskSettled()` (`utils/startup.js`).
- Home background warm-up starts on `whenModuleReady('Food')` (`navigation/homeModule.js`), not fixed timers from mount.
- The splash starts the location look and the Food lists (`utils/bootLoad.js`, `api/homeFeeds.js`). Any change to the Food tab's list keys or requests must go through `foodHomeFeeds`, or Home fetches everything twice. Build sessions: other sessions commit+push `work` while a build has `config.js` on localhost (65dc6ae, 983c583); check `git show HEAD:UserApk/src/config.js` before shipping.
- Fresh-install test on the OPPO: `pm clear` is blocked, use `adb uninstall` + install. Measure with temporary `console.log` in logcat (`ReactNativeJS`), API timings from the server log `ms` field.

## QC device test facts (28 Nov 2026)
- Counted record and bug table: `PROGRESS.md` "QC device test: full record" (28 Nov 19:30: 45 PASS, 24 partial, 1 FAIL, 16 not run of 86). Newest log entries on top of its Log.
- Admin scripts: sign in with POST /api/v1/food/auth/admin/login (admin@superapp.dev / Admin@12345; the QC panel has no sign-in of its own), then `Authorization: Bearer` on /qc/admin/... and /food/admin/... Token expires in about 15 min: log in again on a 401.
- Rider cash: QC rider id and Food rider id are different records for the same phone (9910009911). Clear with POST /qc/admin/delivery/cash-limit-settlements and /food/admin/delivery/cash-limit-settlements (same post twice returns the same settlement id; the cash limit is Rs 1, so every COD order puts the rider over it).
- Pickup method per store: PUT /platform/settings/orders.pickupVerification {level:"partner", scopeId:<store id>, value:{enabled,method,bulkMethod}} ({value:null} clears it). BOGO / free item: PUT /qc/admin/restaurants/:id/bogo-offer and /freebie-offer.
- Counts (30 Nov 15:50): ALL 86 of 86 PASS (100%), recount from the PROGRESS.md table. Code changes of that day are uncommitted and not deployed (server keepAliveTimeout, public store list needs zone + map position, admin "Record cash deposit" form, push-tap handlers in UserApk/RestuarntApk). Headless-browser admin testing: own vite with VITE_API_BASE_URL=http://localhost:5057/api/v1 plus headless Chrome on CDP :9333. A rider holding cash gets no offers (cash limit).
- Customer release build allows plain http only to the hosts listed in `UserApk/android/app/src/release/res/xml/network_security_config.xml`: when the PC address changes, add it there before building, or the app says "Server not connected" and sends nothing (30 Nov). Partner and rider have no such list.
- LAN build: the PC address changes (27 Nov 192.168.1.3, 28 Nov .27, 30 Nov .20); `test-tools/qc-27nov/build.sh` (in the Claude memory folder, copy it to a scratch folder first) now detects it from ipconfig, or set LAN_IP. Stopping its task does not stop the loop or gradle: kill `sh build.sh` and the gradle java processes, then restore each `config.js` from `config.<App>.bak` and check `git diff --numstat` (a stopped build once left Partner's config on the LAN address). After a build always grep the installed bundle for the address (`unzip -p app-release.apk assets/index.android.bundle | grep -a -c <ip>`): another session's APK once held the deployed address and the order went to the deployed server. A new install logs the customer out sometimes: OTP is the 4-digit OTP_FIXED_CODE.
- Gradle: after deleting `~/.gradle` also kill the old Gradle daemon (java.exe with GradleDaemon), or builds fail with "Could not deserialize analysis". A fresh Gradle needs about 35 min for the first app.
- Phones: the OnePlus (adb id RCC6TKA6MZ75UWDQ) is the test phone; always `adb -s`. A Redmi (needs a SIM for "Install via USB") and a Motorola (adb push hangs) were tried and not usable. Never tap while a screenshot is black: wait for the app to draw. A partner full-screen order card sits on top of every app: a tap meant for another app can land on the card or the page under it.
- Partner app login uses a 6-digit SMS code (dev code 123456); customer and rider use the 4-digit OTP_FIXED_CODE. Admin can approve a product's pending edit with PATCH /qc/admin/foods/:id/approve.
- Phone limits for QC tests: R7 (QR pickup) needs a second phone to scan; R8 (photo pickup) opens the camera (ask first); R4 "taken by another" needs a second rider phone.
- Open product decisions: Q6 (an unfinished store is listed as open), Q33 (no admin screen to take a rider's cash), "add" below zero clamps stock to 0, Q4 partner join claims.

## Order chat (2026-11-26)
- Tapped pushes: `onPushOpened` in both apps' `utils/push.js`; each notification is handled once (Firebase repeats the last one on every fresh start). Chat pushes carry type, orderId, conversationId, vertical.
- Server: `/food/chat` and `/qc/chat` (customer, restaurant, rider, admin). The customer-rider thread id is the order id; chat closes 2 h after the order ends; send with `clientId` (one message per tap).
- UserApk: one chat screen for rides and orders (`api/chatSource.js`, route `RideChat`). DeliveryApk: `screens/chat/ChatScreen.js` (route `Chat`) for order customer and ride passenger; polls every 4 s (no socket in that app).

## QC returns (2026-11-27)
- User decided: seller approves (partner app), rider pickup with customer OTP, refund always to wallet, per-product returnable switch + days (1-30).
- Code: `Backend-v2/src/verticals/quickCommerce/domains/returns/`; statuses requested > approved > pickup_assigned > picked_up > at_store > refunded (or rejected / cancelled); one open return per order (unique index).
- The product rule is copied onto the order line at placement; refund money is reserved on `qc_orders.payment.refund` + `returnRefunds`, every money step keyed on the return id.
- State (half done) and what is left: top of `PROGRESS.md`.
- **Brand is Aodo (4 Dec 2026):** apps Aodo / Aodo Partner / Aodo Delivery, domain aodo.in. Logo source: launcher icons and splash images in each app, web `super-app-logo.png` (file names kept). Never rename the storage keys `SuperApp:*`/`SuperApp_*`, the `appzeto-pickup` QR prefix or the DLT SMS template text "powered by Appzeto": they are not UI and changing them breaks saved data or SMS. Person name in test/seed data: Aman Kuril (was Rehan).

## Mobile app signing keys (2026-12-05)
- Upload keystores go in repo `keystores/` (git tracks only `*.jks` and README there). User decided on keeping the .jks in git.
- Passwords/aliases only in the developer panel (`/developer/app-keys`, `core/appVault/routes.js`, collection `app_vault`, encrypted with ENCRYPTION_KEY). Losing ENCRYPTION_KEY makes them unreadable.
