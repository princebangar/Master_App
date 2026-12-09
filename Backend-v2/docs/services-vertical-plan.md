# Services vertical (home services): implementation plan

Decided with the user on 2026-11-24. Status: **ALL 8 slices built in code, not device/browser tested** (details below, slice 1 first): models, admin routes for zones/categories/services/settings, `sv_*` permissions, 7 HTTP tests pass. Slice 1 admin panel pages written (Frontend/src/modules/ServiceProvider/admin/home: Categories, Services, Zones with map, Settings; routed at /admin/sp/*; syntax-checked only, NOT opened in a browser). Slice 2 done in code (2026-11-24): worker model + sign-up/sign-in/profile API (`/api/v1/services/worker`, new auth role WORKER), admin review API (`/services/admin/workers`), admin Workers page, Partner app (RestuarntApk) Service Partner sign-up + home screen; backend 18/18 HTTP tests pass, UI/app only syntax-checked, NOT run on a device or browser. Slice 3 done in code (2026-11-24): public catalogue `/api/v1/services/catalog` (zone-aware, no sign-in) + UserApk `ServicesScreen`/`ServiceDetailScreen`/`api/services.js`; backend 24/24 services tests pass, Screens jest passes. UserApk has NO Services tab in Home's MODULES (removed earlier), so the screens are routed but not reachable from the UI until that entry is added. Slice 4 done in code (2026-11-24): bookings (instant + scheduled), dispatch in waves 3/3/4/rest nearest-first, accept race safety, per-worker time lock, timeout to no_worker, customer cancel (free until on_the_way), admin bookings page + cancel, worker online switch + jobs in the Partner app, UserApk booking flow (book, follow, my bookings). Backend 37/37 services tests. Payment is cash-only for now. Worker alerts are push + in-app polling; the native full-screen RING for workers is NOT built. Slice 5 done in code (2026-11-24): job execution (on the way, arrived, start code, extra work with customer approval, work done, completion code), Partner app JobCard, UserApk codes + extra approval, admin sees extras and final total; services backend 44/44 tests. Slice 6 done in code (2026-11-24): live tracking (GET /bookings/:id/tracking, only while on_the_way/arrived; worker app sends its place every 8 s while travelling, foreground only; UserApk shows LiveMap + estimate; admin sees last known place); services backend 46/46 tests. Slice 7 done in code (2026-11-24): payment after the job (online via Razorpay, or cash marked by the worker), commission from the rate booked at, worker wallet (core wallet ownerType WORKER), dues on cash jobs netted against earnings, cash limit blocks new jobs, bank + withdrawals + admin approve/pay/reject, admin cash deposit, Razorpay webhook, admin Money page, Partner app wallet, UserApk pay screen; services backend 56/56 tests. Slice 8 done in code (2026-11-24): cancel quote + charge per stage (admin settings copied onto the booking), late-cancel fee paid online/cash or waived by admin and blocks new bookings until settled, worker gives a job back (goes to another worker, never the same one, counted), customer rates the worker once, admin Reviews + waive fee. ALL 8 SLICES ARE NOW IN CODE; services backend 63/63 tests. Nothing has been run on a device or in a browser; Home still has no Services tab. No device testing for now (another session is using the phone).
Code goes in `Backend-v2/src/verticals/serviceProvider/` (currently an empty placeholder; the line in `src/registry.js` is commented out).
Old reference (do not copy blindly): `Old/quick-drop-main/Backend/src/modules/serviceProvider/`.

## Model: simple, workers only (no vendors)
- Admin adds categories and services. Each service has a **fixed price** and an **expected duration**.
- Worker signs up in the **Partner app** (phone OTP, name, photo, documents, multi-select of services), admin approves.
- User sees the admin's services in the user app, filtered by city/zone, and books.
- Matching workers get the request. First to accept gets the job.
- No vendors, no vendor bill, no parts catalog, no plans, no scrap, no brands in v1.

## Decisions
| Topic | Decision |
|---|---|
| Who gets the request | worker gives that service + approved + online + in the user's city/zone + free at that time. Nearest 3 first, then waves (3, 3, 4, rest). Wave time and max search time are admin settings. |
| One job at a time | yes (a worker with an overlapping slot is skipped) |
| Instant booking | alert with ring |
| Scheduled booking | request goes out now but **silent (no ring)**. Accepting locks that worker's slot. |
| Slot gap / buffer | admin setting. Needs expected duration per service. Default idea: duration + 30 min. |
| Price | admin fixed price per service, times quantity. Worker cannot set a rate. |
| Quantity | yes (e.g. 2 ACs) |
| Extra amount | worker adds extra add-ons during the job, user approves in the user app. No parts catalog. |
| Tax / platform fee | **not in v1.** Not even a settings field. |
| Payment | online and cash. Admin sets a commission %. Worker wallet, withdraw request, admin settles. |
| Cash limit | admin sets it. Over the limit, worker gets no new jobs until cleared. |
| OTP | start OTP when the worker arrives, completion OTP after the work |
| Cancel by user | free until the worker leaves. Charge per stage (accepted / on the way / arrived), each an admin setting, flat or percent. Default: charge only after arrival. |
| Cancel by worker | booking goes back to search. v1: count only, admin can see it, no auto penalty. |
| Nobody accepts | auto-timeout to `no_worker`, prepaid money refunded |
| Documents | admin decides which documents exist and which are mandatory. Reuse the per-photo reject and resubmit idea from driver registration. |
| Location | city / zone scoped, so an Indore service is not shown in Delhi |
| Rating | user rates the worker after completion, shown in the admin panel |
| Live tracking | in v1 |

## Admin-configurable (settings, not hardcoded)
commission %, wave time, max search time, slot buffer, cash limit, cancel charge per stage (type + amount), required worker documents.

## Data (planned)
`sv_categories`, `sv_services`, `sv_workers`, `sv_bookings`, `sv_booking_requests`, `sv_extra_charges`, `sv_reviews`, `sv_settings`, plus the wallet and settlement records.
API prefix `/api/v1/services`. (Assumed a separate vertical, like QC. The user did not answer this one explicitly.)

## Booking status flow
`searching → accepted → on_the_way → arrived (start OTP) → in_progress → work_done (completion OTP) → completed`
Side paths: `cancelled`, `no_worker`.

## Slices (test after each one)
1. Admin backend + panel: category, service, city/zone, fixed price, duration, settings page.
2. Worker onboarding: Partner app (phone OTP, documents, services multi-select), admin approve / reject / change services.
3. User app: browse the admin's services by city.
4. Booking + dispatch: create booking, matching, waves, ring vs silent, slot lock, timeout + refund.
5. Job execution: on the way, start OTP, extra amount + user approval, completion OTP.
6. Live tracking.
7. Payment + wallet: online and cash, commission, cash limit, withdraw, settlement.
8. Cancel rules + rating.

## Must be safe against retries and double taps
- Two workers pressing Accept together: only one wins (atomic update).
- OTP or payment sent twice: nothing is applied twice.
- Scheduled slot overlap is checked on the server, not only in the app.
