# UserApk audit (Appzeto master prompt v5)

Branch `appzeto-uiux-upgrade` · 31 Oct 2026 · Scope: UserApk (customer app). Other apps in the repo (RestuarntApk, DeliveryApk, Frontend admin) are out of scope for this run.

## Assumptions (no questions asked, per the prompt)
- Scope = UserApk, because the owner earlier said "for user apk". Other apps need their own run.
- The v5 prompt was cut off at PART 6 when pasted. PART 7 to 15 (state list, screen types, category overlays, scoring rubric, ledger worksheet, report template) were not available. Substitutes: the v3 prompt's state matrix and quality gate, and a 100-point score defined in SCREEN_LEDGER.md.
- Market: India, English, mid-range Android, UPI. Android only is tested (no iOS toolchain here). minSdk 24, target 36.
- Data: the owner decided the app keeps running on `src/data/mock.js` + in-memory contexts until the API track. UserApk has **zero** network calls. Rule 2 (real data only) is therefore applied as: no values that contradict the record, no invented badges/ETAs, honest empty/unavailable states, and every gap listed under "Needs owner decision".
- An earlier full pass (v3) on this app was reverted by the owner (commit 220de61), so this run starts from the original code.

## Device and positioning defects (v5 PART 4), static findings
To be extended with on-device captures (320 to 430 wide, 130%/200% text) before sign-off. Known from the code read:
- Fixed heights around text: ModuleCard (lineHeight 11 on 10px text in a 128px box), Auth fields, buttons `height:48/52`, many 28 to 34 px controls.
- Floating tab bar is absolutely positioned (`left:12,right:12,height:64`); several screens use constant bottom padding (130, 120, 82) instead of bar height + inset, so the last row or the cart bar can sit under it.
- FloatingCartBar uses a fixed `bottomOffset` and ignores the gesture-bar inset.
- Guest Profile does not scroll; wishlist cart bar fixed at 82.
- No `maxFontSizeMultiplier` or Reduce Motion handling anywhere; splash is forced 3.6 s.
- No tablet/landscape layout: single column stretched (content max-width not set).
- Edge-to-edge (Android 15): status bar colour is a static `dark-content`; dark theme not applied app-wide (static `colors` import).

## Component classification (v5 PART 5)
| Component | Class | Reason |
|---|---|---|
| Bottom navigation | REQUIRED | 5 peer tabs exist |
| App bar / back | REQUIRED | every pushed screen |
| Search | REQUIRED | Home, Food, Grocery, Explore |
| Filters / sort | RECOMMENDED | Food, Grocery have real fields (veg, rating, cuisine) |
| Quantity stepper | REQUIRED | food, grocery, cart |
| Bottom sheet | REQUIRED | item add sheet, filters |
| Dialog (confirm) | REQUIRED | logout, cancel order, delete address, reorder |
| Toast | RECOMMENDED | light confirmations |
| Skeleton / error / offline | CONDITIONAL | mock data is instant; slots built, used once the API track lands |
| Carousel | NOT APPLICABLE | one promo per module; unused BannerCarousel removed |
| Notifications inbox | REQUIRED | screen exists (no entry point today) |
| Map | CONDITIONAL | Taxi uses a static SVG; real map is an API-track item |
| Chat | NOT APPLICABLE | no backend capability |
| Data table | NOT APPLICABLE | consumer app |
| Biometrics, calendar, media | NOT APPLICABLE | no use case |

## Phase 0 – Baseline

| Item | Finding |
|---|---|
| Stack | Bare React Native 0.88, React 19.3, plain JS (no TS in src) |
| Styling | `StyleSheet` + tokens in `src/theme/index.js` (static) and `src/theme/ThemeContext.js` (`useTheme()`, light/dark + 5 accent presets) |
| Navigation | React Navigation 7: native-stack + custom bottom tab bar (`src/navigation/RootNavigator.js`) |
| State | React Context only: Auth, Cart, Address, Wallet, Orders, Wishlist, Guide. Nothing persisted |
| API client | **None.** Zero `fetch`/axios calls. All data from `src/data/mock.js` (424 lines, Unsplash image URLs) and in-memory contexts. Only real integration: Firebase push topic (`src/utils/push.js`) |
| Fonts | System font only, no custom family loaded |
| Icons | `lucide-react-native` (one set) + some emoji in copy |
| Libraries | reanimated 4, gesture-handler, linear-gradient, svg, safe-area-context. No haptics lib (uses `Vibration`), no FlashList, no image cache, no bottom-sheet lib |
| Tests | Jest: **27/27 pass** (`__tests__/App.test.js`, `Screens.test.js`) |
| Lint | **7 errors, 167 warnings** (pre-existing). All 7 errors = `'jest' is not defined` in `jest.setup.js` (eslint env config). Warnings mostly `no-inline-styles` + unused imports |
| Build | Not re-run (last release build took 44 min). `build-release.log` ends `BUILD SUCCESSFUL`; `app-release.apk` present |
| Git | Many uncommitted UserApk changes from an earlier session (theme, Skeleton.js, StateViews.js, CLAUDE.md untracked). Must be committed/stashed before Phase 3 |
| Existing rules | `UserApk/CLAUDE.md` (design directives: tokens, 4/8 grid, 44px targets, all states) |

**Tools from PART A available here:** none of frontend-design / impeccable / ui-ux-pro-max skills, no Playwright MCP, no Context7, no Figma. Playwright would not help much anyway (RN, no Expo web). Native verification = Android emulator/device + screenshots via `adb`.

**Backend available (Backend-v2):** customer OTP auth, public restaurants + menu, cart, checkout/orders, order status, wallet + top-up (Razorpay order/verify), addresses, favorites, Taxi and Quick Commerce verticals, service-provider vertical. So most "fake" data in this app **does** have a real source — it is just not wired.

## Headline – the decision this audit forces

The master file's rule #2 (no dummy data) and rule #1 (don't change API calls/business logic) collide here: **the app has no API layer, so it is ~100% dummy data.** Removing dummy data = building an API client + wiring auth, menus, cart, orders, wallet, tracking to Backend-v2. That is integration work, not UI work.

Recommendation: **two tracks.**
1. **UI track (this file's scope):** tokens, components, all states, a11y, dead controls, contrast — designed so every screen already has loading / empty / error+retry slots ready for real data.
2. **Integration track (separate, after UI foundation):** API client + auth token, then module by module (Food first, since Backend-v2 Food is the most complete). Mock data stays until its module is wired, then is deleted.

## Top issues (severity × frequency × user impact)

| # | Sev | Issue | Evidence |
|---|---|---|---|
| 1 | Critical | No backend at all: login accepts any 6 digits, payments are timers, order status auto-advances every 7 s, wallet starts at ₹1250, driver/OTP/phone invented, Call dials `tel:9800000000` | AuthScreens.js:126-149, CheckoutScreens.js:85-114, OrdersContext.js:30,59-76, WalletContext.js:20, OrderScreens.js:257 |
| 2 | Critical | Book Ride has no busy/ref guard → double tap = two rides + double wallet debit | GroceryServicesTaxi.js:310-340, WalletContext.js:39 |
| 3 | High | Dark mode + accent picker do nothing: every screen/component imports static `colors`; tab bar hard-codes `#FF6B00` | all screens, RootNavigator.js:79 |
| 4 | High | Primary CTA contrast fails AA: white on `#FF6B00` ≈ 2.6–3.3:1; `muted #9CA3AF` captions ≈ 2.5:1 used everywhere; gold badges ≈ 2.2:1 | Common.js:50/70, ListingCard.js:67, theme |
| 5 | High | Unreachable screens: Wallet (+AddMoney) – menu navigates to `Tabs/{screen:'Wallet'}` but Wallet is not a tab; Notifications and Explore have no entry point | AccountScreens.js:535, RootNavigator.js:138-142 |
| 6 | High | One cart mixes restaurants + grocery with no "replace cart?" guard; order shop/type taken from `items[0]` | CartContext.js:50-51 |
| 7 | High | Checkout never shows items or restaurant before Pay | CheckoutScreens.js:116-231 |
| 8 | High | Misleading prices: MRP = price×1.25 but badge always "13% OFF"; every product shows veg mark + "12 MINS"; all restaurants share one 5-dish menu (veg "Pizza Hut" sells Chicken Biryani) | HomeScreen.js:763,776,785,797; mock.js:88-124 |
| 9 | High | Dead/fake controls: ~18 dead, ~43 fake across 186 control definitions (VEG toggle, category circles, filter pills, hearts, mic, BOOK pill, Nearby chip, Top Deals coupons, delete account = logout, copy code = Alert) | sections C below |
| 10 | High | No loading / error+retry / offline state on any screen; `StateViews`/`Skeleton` exist but unused | all |
| 11 | Med | Taxi pickup shown as "Current Location"/"Vijay Nagar" but order saves a saved address | GroceryServicesTaxi.js:333,353; HomeScreen.js:856 |
| 12 | Med | Touch targets < 44: steppers 20–28 px, chips 32–34, swatches 32, edit/delete 34, Auth back 36 | sections G below |
| 13 | Med | Nothing persisted: session, addresses, wallet, wishlist, theme, guide "seen" → guide replays every cold start | GuideContext.js:27 |
| 14 | Med | No Indian digit grouping (₹1250 not ₹1,250); no tabular numerals | pricing / screens |
| 15 | Med | Splash forced 3.6 s incl. 1.4 s artificial hold; logout has no confirmation and reopens Login | SplashScreen.js:36-38,93; AuthContext.js:40 |
| 16 | Low | Vibe-coded tells: glassmorphism hero, gradients everywhere, emoji as icons, off-palette colours (`#0C4E36`, `#0B1B33`), 14 raw radii in HomeScreen, theme-card block copy-pasted 3× | HomeScreen.js:60-70, UserGuideOverlay.js:32-42, AccountScreens.js:301-399/432-530, MoreScreens.js:216-295 |

**Control counts (approx.):** Home+components 48 (6 dead, 8 fake) · Commerce 56 (6 dead, 14 fake) · Account/Auth 82 (6 dead, 21 fake). Every "OK" control works only against in-memory mock state.

**Hard-coded colours:** ~150 raw hex/rgba outside the theme (HomeScreen 36, GroceryServicesTaxi 19, AuthScreens 15, OrderScreens 10). No raw `fontSize` in screens (typography tokens are used), but many off-grid paddings and raw radii.

Detailed per-area sections follow (A inventory, B journeys, C action map, D dummy data, E styles, F states, G a11y, H UX, I vibe tells). File:line references are relative to `UserApk/src/`.

---


# Part 1 – Home, Splash, shared components

Scope: `src/screens/HomeScreen.js` (1659 lines), `src/screens/SplashScreen.js` (146), all 12 files in `src/components/`. This was a read-only audit. All paths below are relative to `UserApk/src/`.

**Theming, across all files:** none of the files in scope call `useTheme()`. All of them import the static `colors` from `../theme`: HomeScreen.js:38-46, BannerCarousel.js:11, Checkout.js:11, Common.js:20-28, FloatingCartBar.js:7, ListingCard.js:4, ModuleCard.js:10, SectionHeader.js:4, Skeleton.js:8, StateViews.js:4, UserGuideOverlay.js:23. SplashScreen and NetImage use only raw hex. **So dark mode and the accent picker (ThemeContext.js:59-102) have no effect on Home or on any shared component.** HomeScreen also builds `MODULES` and `FILTER_PILLS` colours once, at module load (HomeScreen.js:109-228).

**Orphaned components (never imported anywhere in src/ or App.js):** BannerCarousel, SectionHeader, Skeleton, plus `LoadingState` and `ErrorState` in StateViews.js, plus `brandGradient` and `gold` in Common.js:32-33. The loading and error building blocks exist, but no screen uses them.

---

## A. Screen inventory

| Screen | Route name | Data source | Key problems |
|---|---|---|---|
| HomeScreen | Tab `Home` (navigation/RootNavigator.js:138) | `products, restaurants, services, rides, img` from data/mock.js (HomeScreen.js:47). Local `DISHES` (73-107), `FILTER_PILLS` (109-131) and `MODULES` with promos and categories (134-228). `useAuth`, `useCart`, `useAddresses`, `useGuideTarget` | Veg toggle (482), category circles (517) and filter pills (577) do not filter anything. Fabricated MRP and discount (763 vs 797). Taxi pickup is hard-coded (856). The cart mixes shops and sources, and the order takes its shop from `items[0]` (CartContext.js:50-51). No loading, error or offline state. Static colours. Emoji in the UI (843, 969). |
| SplashScreen | Not a route. Overlay rendered by RootNavigator.js:160 | Bundled `assets/logo.png` and an SVG blob | Forced timeline of 3630 ms (`DONE_AT`, 25-38). It cannot be skipped (`pointerEvents="none"`, 93). No reduced-motion check. Includes a 1400 ms "white hold" (36). Uses `Dimensions` at module load (13), so rotation and foldables are not handled. |
| UserGuideOverlay (modal, App.js:36) | n/a | `useGuide()`, `STEPS` (UserGuideOverlay.js:28-44) | Step 3 spotlights the category strip, which does nothing (HomeScreen.js:519). Emoji in the CTAs. Top inset is hard-coded per platform (252) instead of using safe-area insets. |
| Shared components used by other screens | n/a | Checkout uses `useWallet` (Checkout.js:13). Common and FloatingCartBar use `useCart` and `useAuth` | See C to I |

---

## C. Action map

Status key: OK = does what it says, locally. dead = does nothing. fake = simulates something that is not real. missing backend = works in memory only.

### HomeScreen.js

| Control | file:line | Handler / route | Loading? | Success feedback | Failure / retry | Status |
|---|---|---|---|---|---|---|
| Location pill | HomeScreen.js:370 | `nav.navigate('Addresses',{select:true})` | n/a | Pill text updates from `selected` | n/a | OK (missing backend: no geolocation, "Current location" is only a label, 386-387) |
| Profile avatar | 399 | `nav.navigate('Profile')` | n/a | nav | n/a | OK, but shows stock photo `img.man` for any user (405) |
| Module tabs ×4 | 426 | `setActiveModuleKey`, `setActiveCat('all')` | n/a | Underline and colour change | n/a | OK |
| Search TextInput | 470 | `setSearchQuery`, filtering mock arrays on the client (307-323) | no | Lists filter as you type | "No X found" plus Clear (344-352) | fake/missing backend. In the Rides module it filters nothing and shows no no-results state (840-894), even though the placeholder says "Where to?" (164) |
| Mic icon | 479 | none (plain icon, not pressable) | n/a | n/a | n/a | dead affordance |
| VEG toggle | 482 | `setVegOnly`. `vegOnly` is never read in any filter (308-323) | n/a | Switch visual only | n/a | **fake** (restaurants do have a `veg` field, mock.js:93-146) |
| Category circles (4-6 per module) | 517 | `setActiveCat`. `activeCat` is never used to filter | n/a | Ring and colour | n/a | **fake** |
| Filter pills ×3 ("Trending Now", "99 Store", "Buy 1 Get 1 Free") | 577 | **no onPress** | n/a | Press scale only | n/a | **dead** |
| Promo CTA ("ORDER NOW", etc.) | 609 | `nav.navigate(activeModule.route)` | n/a | nav | n/a | fake (the offer is not applied anywhere and there are no terms for the "*") |
| Section "View All ›" | 269 (used at 626, 689, 736, 899) | `nav.navigate('Food' / 'Grocery' / 'Services')` | n/a | nav | n/a | OK |
| No-results "Clear search" | 349-350 (EmptyState) | `setSearchQuery('')` | n/a | List returns | n/a | OK |
| Dish card | 639 | `openItemSheet(dish)` | n/a | Sheet opens | n/a | OK (mock) |
| Dish "+" | 657 | `openItemSheet` | n/a | Sheet | n/a | OK (mock) |
| QtyStepper − / + (dish, product) | 234 / 248 | `dec(id)` / `add(item)` in CartContext | no | Qty number changes | none | missing backend. Adding from different shops is not blocked (see H) |
| Restaurant card | 701 | `nav.navigate('Restaurant',{id})` | n/a | nav | n/a | OK |
| Product card | 750 | `openItemSheet(itemObj)`, where `shop` is hard-coded to 'Dailyneeds Store' (747) | n/a | Sheet | n/a | OK (mock) |
| Product heart | 765 | `e => e.stopPropagation()` only | n/a | none | n/a | **dead** |
| Product "Add" | 811 | `openItemSheet` | n/a | Sheet | n/a | OK (mock) |
| Taxi pickup field | 848 | `nav.navigate('Taxi')` | n/a | nav | n/a | fake: "Current Location (Vijay Nagar)" is hard-coded (851, 856) and ignores `selected` |
| Taxi destination field | 859 | `nav.navigate('Taxi')` | n/a | nav | n/a | OK (looks like an input but is a link) |
| Ride cards ×3 | 874 | `nav.navigate('Taxi')`. The ride type is not passed | n/a | nav | n/a | fake: fares and ETAs come from mock `rides` (mock.js:304-308) and the selection is lost |
| "Book Ride Now" | 888 | `nav.navigate('Taxi')` | no | nav | n/a | OK (label overpromises) |
| Service card | 906 | `nav.navigate('Services')`. The service id is not passed | n/a | nav | n/a | fake: opens the generic Services screen, not this service |
| "BOOK" pill | 923-931 | Plain View, not pressable | n/a | n/a | n/a | dead affordance |
| Sheet back / dismiss | 949 | `setSelectedItem(null)` | n/a | close | n/a | OK |
| Sheet close X | 953 | `setSelectedItem(null)` | n/a | close | n/a | OK |
| Sheet qty − / + | 982 / 994 | `setModalQty`, minimum 1 | n/a | Number | n/a | OK, but you cannot get to 0 or remove an item from the sheet |
| Sheet "Add to Cart" | 1007 | `handleAddToCartFromSheet` applies the difference (333-341) | no `loading` | Sheet closes and FloatingCartBar appears. No toast | none | missing backend. The label stays "Add to Cart" when editing an existing quantity |
| FloatingCartBar | FloatingCartBar.js:17 | `nav.navigate('Cart')` | n/a | nav | n/a | OK. The ETA "Delivering in 15-20 mins" is fake (32) |

### Components

| Control | file:line | Handler / route | Loading? | Success | Failure | Status |
|---|---|---|---|---|---|---|
| Banner CTA | BannerCarousel.js:52 | `onPress` prop, the same for every banner. Ignores `item.to` (mock.js:65) | n/a | n/a | n/a | dead (orphan component, never rendered) |
| Payment method row | Checkout.js:36 | `onChange(k)`. Wallet is disabled when `balance < total` (33, 38) | n/a | Tick (57-60) | Reason shown: "Balance ₹x — not enough" (52) | fake: UPI and card have no gateway. Wallet balance is mock |
| PrimaryButton | Common.js:62 | `onPress`. Supports `loading` with a spinner (51-52) | yes, if callers pass it | n/a | n/a | OK (primitive). Home never passes `loading` |
| Header back | Common.js:105 | `nav.goBack()` | n/a | n/a | n/a | OK |
| Header cart | Common.js:116 | `nav.navigate('Cart')` | n/a | Badge count | n/a | OK |
| SearchBox TextInput | Common.js:138 | `onChangeText` prop | no | n/a | n/a | depends on the caller |
| AddButton ADD | Common.js:155 | `add(item)` | no | Turns into a stepper | none | missing backend |
| AddButton − / + | Common.js:173 / 182 | `dec` / `add` | no | qty | none | missing backend |
| GuestPrompt "Log in / Sign up" | Common.js:213-215 | `requireAuth(() => {})` | n/a | Goes to Login. Does nothing after login | n/a | **dead** (no-op continuation) |
| ListingCard | ListingCard.js:9 | `onPress` prop | n/a | n/a | n/a | OK |
| ListingCard heart | ListingCard.js:26 | View only (not pressable), `accessibilityElementsHidden` | n/a | n/a | n/a | dead affordance (looks like a favourite button) |
| ModuleCard | ModuleCard.js:23 | `onPress` prop | n/a | n/a | n/a | OK |
| SectionHeader "View All" | SectionHeader.js:12 | `onPress` prop | n/a | n/a | n/a | orphan |
| Guide "Skip" | UserGuideOverlay.js:199 | `dismissGuide` | n/a | Closes | n/a | OK |
| Guide Next / Start | UserGuideOverlay.js:220 | `nextStep` / `dismissGuide` | n/a | Next step | n/a | OK |
| Guide back-dismiss | UserGuideOverlay.js:150 | `dismissGuide` | n/a | n/a | n/a | OK |

**Counts** (one row per control site, repeated maps counted once): **48 controls**. 30 are in HomeScreen.js (including FloatingCartBar's usage there) and 18 are in components. Of the 48:
- **6 dead or dead-affordance**: mic icon, filter pills, product heart, BOOK pill, ListingCard heart, GuestPrompt `requireAuth(()=>{})`. The 2 controls in orphaned components (Banner CTA, SectionHeader) are counted separately.
- **8 fake**: veg toggle, category circles, promo CTA, taxi pickup, ride cards, service card, search on mock data, PaymentSelector.
- **Everything else is "missing backend"**: nothing in scope makes a network call.

---

## D. Dummy data

| file:line | What is fake | Likely real source |
|---|---|---|
| HomeScreen.js:73-107 | `DISHES`: names, prices, oldPrice, "save" values, prep times ("20-25 mins"), shops ("Pizza Hut") | Food catalogue / popular-items API (Backend-v2 food module) |
| HomeScreen.js:142-149, 167-173, 190-196, 213-219 | Promo copy "Get flat ₹200 OFF*", "Flat 25% OFF*", "Flat ₹100 OFF*… in 10 mins", "Flat ₹150 OFF*". The "*" has no terms anywhere | Admin banners and coupons endpoint |
| HomeScreen.js:150-226 | Category lists per module. Food has "Namkeen", "Desi Ghee", "Sweets" (grocery-style). Rides has "Auto, Bike, Mini, Sedan", all drawn with the `Car` icon (176-179), while mock `rides` is Mini, Sedan, SUV (mock.js:305-307) | Category API per vertical, and the Taxi vehicle-types API |
| HomeScreen.js:109-131 | Filter pills "Trending Now / 99 Store / Buy 1 Get 1 Free" | Collections / offers API |
| HomeScreen.js:405 | Avatar `img.man` (Unsplash stock) shown for every logged-in user | `user.avatar` |
| HomeScreen.js:411 | Always-green "online" dot, also shown for guests | Remove |
| HomeScreen.js:747 | `shop: 'Dailyneeds Store'` | Store id from the QC/grocery API |
| HomeScreen.js:763 | "13% OFF" badge on every product | Computed from MRP and price |
| HomeScreen.js:797 | Strike-through MRP = `price * 1.25`. That is a 20% discount, which contradicts the 13% badge | Real MRP field |
| HomeScreen.js:776-778 | Green veg mark on every product, including non-food items | `product.veg` / FSSAI flag |
| HomeScreen.js:785 | "12 MINS" ETA on every product | Store ETA by distance |
| HomeScreen.js:843-845 | "Book Your Ride 🚕", "Fast pickups & lowest fares guaranteed" (unbacked claim) | Copy |
| HomeScreen.js:851, 856 | "Current Location (Vijay Nagar)" | `selected` address / GPS |
| HomeScreen.js:873-883 | Ride fares and ETAs from mock `rides` | Taxi fare-estimate API |
| HomeScreen.js:363, 619, 646, 708, 758, 912 | Unsplash images (mock.js:1-20), including hero backgrounds that change per module | CDN / WebP uploads (per the project rule "images WebP only") |
| mock.js restaurants (used at 700-726) | Ratings "4.6", counts "2.4k", times, badges | Restaurant API |
| FloatingCartBar.js:32 | "Delivering in 15-20 mins" for any cart, including grocery and services | Quote from the cart or checkout API |
| Checkout.js:15 | "Appzeto Wallet" (the brand name does not match "SuperApp", ThemeContext.js:4) | Config |
| Checkout.js:95 | "GST (5%)" label is hard-coded whatever the vertical or rate | Tax lines from the bill API |
| Checkout.js:28 | Wallet balance from `useWallet` (in-memory) | Wallet API |
| UserGuideOverlay.js:31-42 | Marketing copy "track deliveries in minutes" | Copy |
| SplashScreen.js:36 | 1400 ms artificial hold "gives Home time to render" | Should end when the app is ready, not on a timer |

---

## E. Hard-coded style values

The counts come from grep per file. "raw hex/rgba" counts lines that contain a literal colour. No file in scope sets a numeric `fontSize`: all text uses `typography`.

| File | raw hex/rgba | numeric borderRadius | custom shadow props | raw pos/pad/margin | raw width/height | Worst examples |
|---|---|---|---|---|---|---|
| HomeScreen.js | 34 | 14 | 0 (uses token) | 5 | 43 | `glass` rgba set (61-70), `HERO_SHADE` (71), `'#1E3A8A'`/`'#065F46'`/`'#581C87'` (168, 191, 214), 13× `'#FFFFFF'` (e.g. 243, 389, 1059), `'rgba(0,0,0,0.65)'` (1386), `'rgba(0, 0, 0, 0.6)'` (1580). Radii 14/30/44/8/6/3/2 (1058, 1212, 1282, 1188, 1095, 1473, 1132). `paddingBottom: 130` (1025), `FloatingCartBar bottomOffset={78}` (941). Fixed sizes 148/170/96/100/104/220/112×52 (1334, 1373, 1342, 1381, 1421, 1603, 1647-1648). Hex alpha built by string concatenation `${p.fg}40` (582), `${semantic.info}33` (1563) |
| SplashScreen.js | 4 | 0 | 0 | 4 | 0 | `#000000` / `#FFFFFF` (96, 105, 126, 137). Logo sizes 220/280 (16-17). No theme |
| BannerCarousel.js | 4 | 0 | 0 | 2 | 3 | `'#0B1B33F2'…` (38), `#0B1B33` (74), `#E6ECF7` (91), `'#ffffff80'` (111). `width - 32` and `w + 12` (17, 27) instead of spacing tokens. `marginTop: -16` (108), `-2` (90). `fontWeight:'900'` override (90) |
| Checkout.js | 0 | 0 | 0 | 0 | 3 | Inline styles at 42, 47, 82. Tick 22×22 (117-118) |
| Common.js | 5 | 2 | 0 (uses shadowPrimary glow) | 2 | 13 | `'#FFFFFF'`/`'#fff'` mixed case (50, 179, 188, 258, 305). Radii 8 and 36 (252, 312). `minHeight: 52` (223), `height: 32` (283, 295). Inline style object for GuestPrompt (199-206) |
| FloatingCartBar.js | 8 | 2 | 8 | 5 | 5 | Off-palette greens `#0C4E36`, `#19875A`, `#B4F4D3` (38, 53, 56, 105, 124). Two ad-hoc shadows (62-66, 118-121). `left/right: 14` (48-49, off the 4 px grid), `top/right: -3` (83-84), `marginTop: 1` (108), icon 38×38 (73-74) |
| ListingCard.js | 1 | 1 | 0 | 0 | 3 | `'#FFFFFF'` (72), radius 12 (79), heart 24×24 (77-78) |
| ModuleCard.js | 0 | 0 | 0 | 3 | 7 | `right: -14, top: 26` (55-56). `lineHeight: 11` on a 10 px font (82). `height: 128` (47). Arrow 20×20 (74-75) |
| NetImage.js | 2 | 0 | 0 | 0 | 0 | `'#E9EEF7'` placeholder (6, 10). Does not follow dark mode |
| Pressable.js | 0 | 0 | 0 | 0 | 0 | Animation durations 90/120 (29, 33) |
| SectionHeader.js | 0 | 0 | 0 | 0 | 0 | clean |
| Skeleton.js | 0 | 0 | 0 | 0 | 0 | clean (unused) |
| StateViews.js | 0 | 1 | 0 | 0 | 2 | radius 36, 72×72 (76-78) |
| UserGuideOverlay.js | 6 | 1 | 4 | 5 | 5 | `DIM 'rgba(5, 18, 12, 0.88)'` (25), `'#0A1812'` (306), rgba whites (259, 322), `top: Platform.OS==='ios'?56:42` (252), `left/right: 20` (253, 271-272, off grid), custom shadow (299-303), `minWidth: 240` (296) |

Theme-level issue: `shadowPrimary` is hard-coded to orange `#FF6B00` (theme/index.js:32), so the PrimaryButton glow stays orange whatever accent is chosen.

---

## F. State coverage

| Screen / area | Loading | Empty | No-results | Error + retry | Offline | Disabled-with-reason |
|---|---|---|---|---|---|---|
| Home: Food | no | no | yes (630, 694) | no | no | no |
| Home: Dailyneeds | no | no | yes (740) | no | no | no |
| Home: Rides | no | no | **no** (search ignored) | no | no | no |
| Home: Services | no | no | yes (903) | no | no | no |
| Home: images (NetImage) | grey box only, no shimmer (NetImage.js:10) | n/a | n/a | grey box on fail, no retry (6) | no | n/a |
| Home: add-to-cart sheet | no | n/a | n/a | no | no | no (min-qty "−" gives no hint) |
| Splash | n/a | n/a | n/a | no fallback if the logo fails | n/a | n/a |
| Checkout.PaymentSelector | n/a | n/a | n/a | no | no | **yes** (Checkout.js:52) |
| StateViews / Skeleton primitives | exist (StateViews.js:59, Skeleton.js:11) but are **used nowhere** | EmptyState is used by Home and CheckoutScreens | n/a | ErrorState exists but is unused | none | n/a |

---

## G. Accessibility

**Missing or poor labels and roles**
- FloatingCartBar Press (FloatingCartBar.js:17): no `accessibilityLabel`. The reader announces "2 ITEMS • ₹… Delivering… View Cart" as one string. Uppercase "ITEMS" may be spelled out letter by letter.
- BannerCarousel CTA (BannerCarousel.js:52) and ModuleCard (ModuleCard.js:23): no label, they rely on child text.
- Guide Skip and Next use TouchableOpacity without `accessibilityRole` (UserGuideOverlay.js:199, 220). The "➔" and "🚀" are read aloud.
- PaymentSelector rows (Checkout.js:36): role is "button" (Press default), not `radio`, and `checked` is not exposed. A disabled row does not announce its reason.
- AddButton steppers say "Decrease quantity" with no item name (Common.js:177, 186). The Home sheet does the same (984, 996).
- Filter pills (HomeScreen.js:579) and category circles (520) are announced as buttons but do nothing.
- Mic icon (479) and the product veg square (776) carry no accessible info. The veg mark is visual only.
- Category circles have no `tab` role, although they behave as a single-select group (517-523).

**Touch targets under 44 dp** (visual size, and size with hitSlop)
- QtyStepper buttons 20×20 (HomeScreen.js:1319-1320) + hitSlop 8 = 36. Adjacent hitSlops overlap.
- Sheet stepper buttons 32×32 with no hitSlop (1652-1653).
- Filter pills `minHeight: 32` with no hitSlop (1242).
- Promo "ORDER NOW" `minHeight: 32` with no hitSlop (1273).
- "Add" capsule: roughly 24 high (padding 4 + caption 16) + 8 hitSlop = about 40 (1502-1510).
- "View All ›" link: caption 16 + hitSlop 8×2 = about 32 high (269-275).
- BannerCarousel CTA: about 36 high, no hitSlop (97-102).
- AddButton and stepper height 32 + hitSlop 8 = 48. That is OK, but the stepBtn hit areas overlap (Common.js:283, 295, 298).

**Contrast** (WCAG relative luminance, computed)
| Combination | Where | Ratio | Verdict |
|---|---|---|---|
| White on `#FF6B00` (gradient `#FF7A1A`→`#FF5100`) | PrimaryButton (Common.js:50, 70), circlePlusBtn icon (HomeScreen.js:666), cart badge 10 px (Common.js:253, 258), Banner CTA (BannerCarousel.js:97, 103) | about 2.9:1 | **FAIL** (also fails 3:1 for large text) |
| White on gold `#F59E0B` | ListingCard badge 10 px (ListingCard.js:67, 72) | about 2.2:1 | **FAIL** |
| `colors.gold` on `#FFFBEB` | "99 Store" pill 12 px (HomeScreen.js:121-122) | about 2.1:1 | **FAIL** |
| `#D97706` on `#FFFBEB` | "Trending Now" pill (114-115) | about 3.1:1 | FAIL (12 px) |
| `muted #9CA3AF` on white | Bill line labels (Checkout.js:129), payment subtext including the disabled reason (115), placeholders (HomeScreen.js:474), ModuleCard sub (82) | about 2.5:1 | **FAIL** |
| White on `#059669` | "13% OFF" 10 px (1429, 1435), "Add" 12 px (1506, 1511), stepper digits | about 3.8:1 | FAIL for small text |
| White on `#EF4444` | ListingCard "OFF" badge 10 px (20, 72) | about 3.8:1 | FAIL |
| White .85 on hero photo plus `HERO_SHADE` middle stop 0.1 | locSub, inactive module labels (65, 69, 71) | depends on the image | risk (centre band is only 10% black) |

**Text scaling** (no `maxFontSizeMultiplier` anywhere in scope)
- ModuleCard `lineHeight: 11` for a 10 px font, inside a fixed `height: 128` (ModuleCard.js:47, 82). Clips even at 1.0×.
- BannerCarousel fixed `height: 190` holding chip, h1, 28 px display text and 2 lines of sub plus CTA (69). Overflows at 1.3×.
- Veg toggle `height: 48` with two stacked rows (HomeScreen.js:1166).
- Search wrap `height: 48` (1149), sheet stepper `height: 52` (1648), badges `height: 16` (Common.js:251, FloatingCartBar.js:88).
- Category label width 64 with `numberOfLines={1}` (1208, 551): "Dairy & Milk" and "All Services" truncate already.
- Fixed card widths 148 and 170 (1334, 1373).

**Motion**: the Splash blob (SplashScreen.js:53-74), the infinite PulseRing (UserGuideOverlay.js:76-82), the Skeleton pulse, and the scale effect on every Press all ignore Reduce Motion (`AccessibilityInfo.isReduceMotionEnabled` is never checked).

---

## H. UX issues (Nielsen heuristics)

| Sev | Issue | Evidence | Heuristic |
|---|---|---|---|
| High | The cart silently mixes restaurants and verticals. Dish d1 (Joy Restaurant), d3 (Pizza Hut) and grocery items can all sit in one cart, and the order takes `source` and `shop` from `items[0]` | HomeScreen.js:84-105, 746-747, 337. CartContext.js:50-51 | Error prevention |
| High | Controls that look functional do nothing: VEG toggle, categories, filter pills, heart, mic, BOOK | 482, 517, 577, 765, 479, 923 | System matches the real world; user control |
| High | Misleading prices: MRP is `price*1.25` (20% off) but the badge says 13%. Every product is marked veg and "12 MINS" | 763, 797, 776, 785 | Match between system and real world (also a legal risk under Indian consumer law) |
| High | Theme and accent settings are ignored on Home and every shared component (static `colors`) | see the header note | Consistency |
| High | No loading, error or offline state anywhere. A failed image is a blank grey box | NetImage.js:6. StateViews unused | Visibility of system status |
| Med | Taxi pickup is hard-coded to "Vijay Nagar" while the header shows the user's chosen address | 856 vs 392-394 | Consistency |
| Med | Ride and service cards lose the selection (no params passed) | 878, 910 | User control / recognition |
| Med | Search placeholder says "Where to?" in Rides, but typing does nothing | 164, 840-894 | Visibility of system status |
| Med | The search query persists across module switches. The new placeholder hides the old query intent | 431-434 (`searchQuery` not reset) | Consistency |
| Med | No confirmation after Add to Cart. The sheet only closes. You cannot reach qty 0 from the sheet. The label does not change to "Update" | 983, 1007-1012, 340 | Visibility / user control |
| Med | Splash forces 3.6 s, cannot be skipped, and includes a 1.4 s artificial white hold | SplashScreen.js:36-38, 93 | Flexibility and efficiency |
| Med | Promo "*" asterisks with no terms. Promo CTA claims an offer that is never applied | 145, 169, 192, 215 | Help and documentation |
| Med | Cart bar ETA "15-20 mins" applies to every vertical, and its green clashes with the orange brand | FloatingCartBar.js:32, 53 | Consistency |
| Low | Naming drift: "Dailyneeds" vs route `Grocery` vs ModuleCard "Grocery". "Rides" vs `Taxi`. "Appzeto Wallet" vs "SuperApp" | 183-189, ModuleCard.js:17, Checkout.js:15 | Consistency |
| Low | ALL-CAPS section headings, "View All ›" vs "View All →" (SectionHeader) | 627, 274, SectionHeader.js:18-19 | Aesthetic / consistency |
| Low | Guide skip button position is hard-coded (42/56) and can collide with notches or cutouts | UserGuideOverlay.js:252 | Aesthetic |
| Low | Online dot on the avatar carries no meaning | 411 | Minimalist design |
| Low | GuestPrompt login does nothing after login completes | Common.js:215 | User control |

---

## I. "Vibe-coded" tells

| Tell | file:line |
|---|---|
| Glassmorphism token set, used on the hero | HomeScreen.js:60-70, 1048, 1102-1113 |
| Gradients without a functional reason: hero shade, promo gradients per module, gradient primary button with an orange glow, banner gradient | HomeScreen.js:71, 367, 600-605. Common.js:70-74 (`shadowPrimary`, theme/index.js:31-37). BannerCarousel.js:37-42 |
| Emoji used as icons or copy | HomeScreen.js:843 "🚕", 969 "🏪". UserGuideOverlay.js:32, 37 "➔", 42 "🚀" |
| Unicode glyphs as icons, mixed with lucide | HomeScreen.js:120 "₹" glyph-as-icon, 274 "›" |
| Decorative dots | HomeScreen.js:411 (online dot), 490-495 (veg dot plus a fake switch), 853-866 (pickup/drop dots), BannerCarousel dots (59-63), guide dots (228-232) |
| Fake counters, ratings and discounts | HomeScreen.js:723 (rating/count from mock), 763 "13% OFF", 785 "12 MINS", 797 ×1.25 MRP, FloatingCartBar.js:32 |
| Banners with fake offers | HomeScreen.js:145, 169, 192, 215. mock.js banners (56+) "FLAT 50% OFF" |
| Motion on everything | Pressable.js:28-34 (every press scales), SplashScreen.js blob timeline, UserGuideOverlay.js:73-101 infinite pulse, Skeleton pulse |
| Inconsistent radii | Tokens mixed with raw values 2/3/6/8/12/14/30/36/44 (see E). Promo `radius.md` vs hero `radius.xl` vs module bar `radius.lg` vs cart bar `radius.lg` vs Skip `radius.lg` |
| Inconsistent shadows | `shadow` token, `shadowPrimary` glow, FloatingCartBar's two ad-hoc shadows (62-66, 118-121), guide button shadow (UserGuideOverlay.js:299-303) |
| Off-palette colours per area | FloatingCartBar dark green `#0C4E36`. Banner navy `#0B1B33`. Promo navy, emerald and violet gradients (HomeScreen.js:168, 191, 214). Guide `#0A1812` |
| Vague or hype copy | "lowest fares guaranteed" (845), "mouth-watering treats" (146), "Everything you need, all in one Super App" (UserGuideOverlay.js:31) |
| Stock photography as UI | Unsplash hero backgrounds that change on every tab switch (363), stock avatar (405) |
| Component-header comments that do not match | Common.js:149 "Blinkit/Zepto-style". ModuleCard.js:19 sized for "~73dp" |
| Dead exports and aliases | `GoldButton = PrimaryButton`, `gold = brandGradient` (Common.js:33, 98) |

---
# Part 2 – Commerce: Food, Grocery, Services, Taxi, Checkout, Orders

Scope: `src/screens/FoodScreens.js` (FS), `GroceryServicesTaxi.js` (GST), `ServiceBookingScreen.js` (SB), `CheckoutScreens.js` (CK), `OrderScreens.js` (OS); support: `utils/pricing.js`, `navigation/CartContext.js`, `OrdersContext.js`, `WalletContext.js`, `components/Common.js`, `components/Checkout.js`, `screens/AccountScreens.js` (CartScreen). Read-only; no project file changed.

**Theme:** all 5 screen files plus `components/Checkout.js` and `components/Common.js` import the static `colors` from `../theme` (FS:13, GST:30, SB:15, CK:28, OS:25). None calls `useTheme()`, so **dark mode and the accent picker have no effect on any commerce screen**. They also contain raw `'#FF6B00'` (OS:59,79,375,485,533; CK:142) and `'#7C3AED'` (SB:165) values that skip even the static tokens.

---

## A. Screen inventory

| Screen | Route | Data source | Key problems |
|---|---|---|---|
| FoodScreen | `Food` (RootNavigator:168) | `restaurants`, `cuisines`, `img` from mock.js (FS:14) | "Nearby" filter does nothing (FS:32-35 has no branch for it). The Veg filter checks the restaurant's `veg` flag, not the menu (FS:33). The promo "FLAT 50% OFF" can't be tapped and no coupon backs it (FS:69-83). The "South Indian" cuisine sets the search to "South", which returns 0 results (FS:114). |
| RestaurantScreen | `Restaurant` {id} | `restaurants.find` with a silent fallback to `restaurants[0]` (FS:139) | **Every restaurant has the same 5-dish menu** (mock.js:88-124 `menu(p)`). "Pizza Hut" (mock.js:136, `veg:true`) sells Chicken Biryani. Dishes have no description, customization, open/closed state or "Bestseller" tag. The cart has no single-restaurant rule. |
| GroceryScreen | `Grocery` | `products`, `groceryCats` (GST:31-37) | Category circles call `setQ('')`, so they do nothing (GST:118). No FloatingCartBar, unlike Food. Store name hard-coded as `'SuperApp Dailyneeds'` (GST:150). No stock or out-of-stock state, no category pages. |
| ServicesScreen | `Services` | `services`, `serviceCats` | The "Plumbing" chip searches "Plumbing", which doesn't match "Plumber", so 0 results (GST:199; mock.js:303 vs :285). Price is shown as "From ₹" but a fixed price is charged (GST:212, SB:52). |
| TaxiScreen | `Taxi` | `rides` (mock.js:304), static SVG map (GST:238-296) | Pickup is fixed text "Current Location" (GST:353), but the order stores the selected saved address as pickup (GST:333). Two overlapping selectors: tier Economy/Comfort/XL × vehicle Mini/Sedan/SUV (GST:302,373,389). Fake map. **Book has no loading state or double-tap guard** (GST:310-340). |
| ServiceBookingScreen | `ServiceBooking` {id} | `services`, `timeSlots` (SB:16) | Slots earlier than now can be booked for "Today" (SB:137-145). The UPI/card "payment" is a 600 ms timer and the order is marked `paid` (SB:61,84). Silent fallback to `services[0]` (SB:44). |
| CartScreen (AccountScreens) | `Cart` | CartContext | Login is required at checkout (AccountScreens:73). Mixed food + grocery + multi-restaurant carts are allowed (CartContext:50-51 takes source/shop from `items[0]`). |
| CheckoutScreen | `Checkout` | CartContext, AddressContext, Wallet, `computeBill` (CK:57) | **The checkout never lists the items or the restaurant being ordered.** The "Processing UPI" step is a fake 1200 ms timer (CK:85-114). If the wallet can't cover the total, the method silently switches to UPI (CK:62-64). The timeout keeps running after you leave the screen, so the order is still placed. |
| CouponsScreen | `Coupons` {subtotal} and tab `Top Deals` (RootNavigator:139) | `coupons` (mock.js:309) | In browse mode (the tab) the coupons can't be applied or copied (CK:288). A back arrow is shown on a tab root (Common.js:105). The coupon border colour is hard-coded. |
| OrderSuccessScreen | `OrderSuccess` {id} | OrdersContext | For grocery orders it says "The restaurant has been notified" (CK:346). `gestureEnabled:false` only stops the iOS swipe; Android hardware back still works. |
| OrdersList (embedded in OrdersScreen tab) | tab `Orders` | OrdersContext (in-memory) | Lost on app restart. "Order Now" always opens Food (OS:136). |
| OrderTrackingScreen | `OrderTracking` {id} | OrdersContext; stage advances on a 7 s `setInterval` (OrdersContext:30,59-76) | Fake ETA `left*6+4` (OS:52). Fake rider dot (OS:147-204). Fake partner and phone (OrdersContext:39-45). Random OTP (OrdersContext:86). |
| OrderDetailScreen | `OrderDetail` {id} | OrdersContext | Reorder wipes the current cart with no confirmation (OS:436-442). "Pay on delivery" is shown for unpaid rides paid by UPI (OS:510). |

## B. Journey map (as coded today)

Entry points: Home module cards / promo CTA (`HomeScreen.js:612`, `nav.navigate(activeModule.route)`), Home "View all" links (`HomeScreen:628,692,738,901`), Home restaurant cards (`HomeScreen:703`), Explore ModuleCard (`AccountScreens:158`). Splash shows Home as a guest; **Login (modal) is pushed only by `requireAuth`** (`AuthContext.js:21-27`). After login the pending action re-runs (`AuthContext:30-35`).

| Module | Route sequence | Login gate |
|---|---|---|
| Food | Tabs/Home > `Food` > `Restaurant`{id} > ADD (cart) > FloatingCartBar / header cart / "View cart" > `Cart` > **[requireAuth]** > `Checkout` > (`Addresses`{select} / `AddAddress`, `Coupons`{subtotal} > back) > Pay > `OrderSuccess` (replaces Checkout) > `OrderTracking` (replace) > `OrderDetail` > Reorder > `Cart` | AccountScreens:73 (Cart "Checkout") |
| Grocery | Home > `Grocery` > ADD > header cart > `Cart` > **[requireAuth]** > `Checkout` > `OrderSuccess` > `OrderTracking` (same pipeline as Food; type = `items[0].source`) | AccountScreens:73 |
| Services | Home > `Services` > Book **[requireAuth]** (GST:171-172) > `ServiceBooking`{id} > (`Addresses`/`AddAddress`) > Confirm > `OrderSuccess` (replace) > `OrderTracking` > `OrderDetail` | GST:172 |
| Taxi | Home > `Taxi` > type drop + pick tier + vehicle + payment > Book (drop validation first, GST:311) **[requireAuth]** (GST:313) > `OrderSuccess` (replace) > `OrderTracking` ("Your ride", OTP) > `OrderDetail` | GST:313 |
| Coupons | (a) tab `Top Deals` = browse only, no action. (b) `Checkout` > "Apply coupon" > `Coupons`{subtotal} > APPLY > goBack | none (Checkout is already gated) |
| Orders | tab `Orders` > GuestPrompt if logged out (AccountScreens:167-173) > `OrderTracking` (active) / `OrderDetail` (finished) (OS:72-76) | GuestPrompt |

Back-stack notes: Checkout, ServiceBooking and Taxi are `replace`d by OrderSuccess, which is then `replace`d by OrderTracking. Android back from Tracking goes to the empty Cart (food/grocery), Services, or Home.

## C. Action map

Status key: **OK** = works locally; **dead** = no-op or misleading; **fake** = simulates something that isn't real; **MB** = missing backend (works only against in-memory or mock data).

| # | Control | file:line | Handler / route / action | Validation | Loading? | Success | Failure / retry | Status |
|---|---|---|---|---|---|---|---|---|
| 1 | Header back (all screens) | Common.js:105 | `nav.goBack()` | - | - | pops | - | OK (on `Top Deals` tab root it is odd) |
| 2 | Header cart icon (Food, Restaurant, Grocery) | Common.js:116 | navigate `Cart` | - | - | Cart | - | OK |
| 3 | Food search | FS:46 | local filter name+tags | - | - | live filter | "No restaurants match" FS:91 | MB |
| 4 | Food chip All/Offers/Veg/Non-Veg | FS:57 | `setFilter` | - | - | filter | empty text | MB (Veg uses restaurant flag) |
| 5 | Food chip **Nearby** | FS:57 (no branch FS:32-35) | returns all | - | - | nothing changes | - | **dead** |
| 6 | Promo "FLAT 50% OFF" banner | FS:69-83 | not pressable | - | - | - | - | **fake** (offer claim, no coupon) |
| 7 | Restaurant card | FS:95-99 | navigate `Restaurant`{id} | - | image only | screen | - | MB |
| 8 | Heart on ListingCard | ListingCard.js:26 | none (`accessibilityElementsHidden`) | - | - | - | - | **dead** (looks tappable) |
| 9 | Cuisine circles ×5 | FS:112-114 | `setQ(first word)` | - | - | filter | "South" gives 0 results | partial **dead** |
| 10 | FloatingCartBar (Food, Restaurant) | FS:132,225; FloatingCartBar.js:17 | navigate `Cart` | - | - | Cart | - | OK; "Delivering in 15-20 mins" is **fake** (FloatingCartBar:32) |
| 11 | ADD dish | FS:201 → Common.js:155 | `cart.add` | none (no restaurant conflict check) | - | turns into stepper | - | MB |
| 12 | Stepper − / + | Common.js:173,182 | `dec` / `add` | no max qty | - | qty changes; at 0 the row is removed | - | MB |
| 13 | "View cart" link | FS:215 | navigate `Cart` | - | - | Cart | - | OK (duplicates the cart bar) |
| 14 | Grocery search | GST:95 | local filter | - | - | filter | "No products found." | MB |
| 15 | Grocery category circles ×5 | GST:113-118 | `setQ('')` | - | - | nothing | - | **dead** |
| 16 | Grocery ADD / stepper | GST:143 | `cart.add` / `dec` | none | - | stepper | - | MB |
| 17 | Services search | GST:180 | local filter | - | - | filter | "No services found." | MB |
| 18 | Service category circles ×4 | GST:194-199 | `setQ(first word)` | - | - | filter | "Plumbing" gives 0 results | partial **dead** |
| 19 | Service "Book" | GST:227 | `requireAuth` → `ServiceBooking` | auth | - | screen | - | OK |
| 20 | Taxi drop TextInput | GST:361 | `setDrop` | free text, no geocode or autocomplete | - | - | - | MB |
| 21 | Taxi tier chips ×3 | GST:374 | `setTier` (×1 / 1.25 / 1.6, GST:302) | - | - | fare changes | - | **fake** pricing |
| 22 | Ride cards Mini/Sedan/SUV | GST:390 | `setRide` | - | - | selected | - | **fake** (static ETA `r.eta`) |
| 23 | Saved-address drop chips | GST:409-411 | `setDrop(line1, area)` | - | - | fills drop | - | MB |
| 24 | Taxi PaymentSelector cod/wallet/upi | GST:420; Checkout.js:36 | `setMethod` | wallet disabled if balance < fare | - | - | - | **fake** (UPI has no flow; order `paid:false`, GST:330) |
| 25 | **Book Ride** | GST:426 → `book` GST:310 | drop check → `requireAuth` → `pay` → `placeOrder` → replace `OrderSuccess` | drop non-empty only | **none** | OrderSuccess | Alert "Wallet balance too low" | **fake** (simulated driver). **Double-submit risk: no busy flag or ref; a double tap creates 2 rides and can double-debit the wallet** (WalletContext:39 compares against the stale `balance`) |
| 26 | Day chips ×6 | SB:119 | `setDay` | - | - | - | - | MB |
| 27 | Time slot chips ×6 | SB:138 | `setSlot` | **no past-time check for Today** | - | - | - | MB |
| 28 | Address "Change/Add" | SB:152 | navigate `Addresses`{select} | - | - | - | - | MB |
| 29 | Address card | SB:157 | `Addresses` or `AddAddress` | - | - | - | - | MB |
| 30 | Problem notes input | SB:174 | `setNotes` | none, no max length | - | - | - | MB |
| 31 | Service PaymentSelector wallet/upi/card/cod | SB:185 | `setMethod` | wallet low → row disabled | - | - | - | **fake** (upi/card marked `paid`, SB:84) |
| 32 | **Confirm booking** | SB:204 → `confirm` SB:55 | address check → ref guard SB:58 → 600 ms `setTimeout` → `pay` / `placeOrder` → replace | address | yes (`loading={busy}`) | OrderSuccess | wallet-low Alert, then retry | **fake** (fake processing beat). Double-submit guarded |
| 33 | Checkout "Change/Add" | CK:129 | `Addresses`{select} | - | - | - | - | MB |
| 34 | Checkout address card | CK:134 | `Addresses` / `AddAddress` | - | - | - | - | MB |
| 35 | Note chips ×3 | CK:153 | toggle `note` | - | - | - | - | OK |
| 36 | Delivery-instruction input | CK:164 | `setNote` | none | - | - | - | MB |
| 37 | "Apply coupon" card | CK:174 | navigate `Coupons`{subtotal} | - | - | - | - | MB |
| 38 | Remove coupon (X) | CK:192 | `setCoupon(null)` | no confirm (fine) | - | - | - | OK (nested Press inside a Press; no a11y label) |
| 39 | Checkout PaymentSelector wallet/upi/card/cod | CK:202 | `setMethod` | wallet disabled if low; silent auto-switch CK:63 | - | - | - | **fake** (no gateway) |
| 40 | **Pay / Place order** | CK:224 → `place` CK:78 | address check → ref guard CK:81 → `setTimeout` 300/1200 ms → `pay` → `placeOrder` → `clear` → replace | address | yes (spinner + "Processing UPI…" CK:214-222) | OrderSuccess | wallet-low Alert only. No payment-failure, decline or timeout path. Timer not cleared on unmount | **fake** payment. Double-submit guarded by ref (CK:56,81) |
| 41 | Coupon code input | CK:257 | `setCode` | - | - | - | - | MB |
| 42 | Manual APPLY | CK:265 | `manual` → `apply` | exists + min subtotal | - | goBack | Alert "Invalid code" / "not applicable" | MB |
| 43 | Coupon row APPLY | CK:292 | `apply(c)` | `disabled={!!err}` | - | goBack | reason shown in row | MB |
| 44 | Coupon rows in browse mode (`Top Deals` tab) | CK:288 | no action | - | - | - | - | **dead** (no copy, no apply, no "shop now") |
| 45 | OrderSuccess "Track order/ride" | CK:349 | replace `OrderTracking` | - | - | - | - | **fake** (tracking is a timer) |
| 46 | "Back to home" | CK:353 | navigate Tabs/Home | - | - | - | - | OK |
| 47 | Orders tabs Active/Past | OS:115 | `setTab` | - | - | - | - | MB |
| 48 | OrderCard | OS:70 | `OrderDetail` / `OrderTracking` | - | - | - | - | MB |
| 49 | "Order Now" (empty) | OS:134 | navigate `Food` | - | - | - | - | OK (always Food) |
| 50 | Call partner | OS:256 | `tel:9800000000` | - | - | opens dialer | none | **fake** (dials a hard-coded number; label always says "delivery partner") |
| 51 | "View full details" | OS:370 | `OrderDetail` | - | - | - | - | OK |
| 52 | Rate stars ×5 (Tracking + Detail) | OS:397 (used OS:379,515) | `rateOrder` | one-shot, no undo or comment | - | "Thanks for rating!" | - | **fake** (local only) |
| 53 | Cancel order/ride | OS:382 → OS:285 | Alert confirm → `cancelOrder`; wallet refund | stage ≤ CANCEL_UNTIL (OS:48) | - | hero says "Refunded…" / "Refund arrives in 3-5 working days" | - | **fake** (refund promise for UPI/card is fake). Confirmation present. No reason picker. No cancellation fee shown |
| 54 | OrderDetail "Track order" | OS:518 | `OrderTracking` | - | - | - | - | OK |
| 55 | **Reorder** | OS:525 → OS:436 | `clear()` then re-add → `Cart` | **no confirm before wiping the current cart**; old prices reused | - | Cart | - | MB, destructive |
| 56 | "Need help with this order?" | OS:531 | `Help` (generic FAQ) | - | - | - | - | OK (no order context passed) |

**Totals: 56 controls/control groups. Dead: 6** (#5, #8, #15, #44 fully dead; #9, #18 partly dead). **Fake: 14** (#6, #10 ETA, #21, #22, #24, #25, #31, #32, #39, #40, #45, #50, #52, #53). Every other control is OK-local or "missing backend": the app makes no network calls.

**Double-submit summary:** Pay/Place order is guarded (CK:56,81). Confirm booking is guarded (SB:51,58). **Book Ride is NOT guarded** (GST:310-340): no busy flag, no ref, no spinner. `WalletContext.pay` (WalletContext:37-45) checks `amt > balance` against the closure's `balance`, so two quick calls both pass and the balance can go negative. Nothing anywhere carries an idempotency key.

## D. Dummy data

| file:line | What is fake | Real backend likely? |
|---|---|---|
| mock.js:88-124 | One shared 5-dish menu for every restaurant (fixed prices 249/219/169/299/149) | Yes (`/food` menu API) |
| mock.js:125-170 | 4 restaurants, fixed ratings/counts/ETAs ("25-30 mins"); a real brand name "Pizza Hut" | Yes |
| mock.js:202-257 | 6 grocery products, fixed price/unit/rating, no stock | Yes (QC catalogue) |
| mock.js:265-302 | 4 services with flat prices and durations | Yes |
| mock.js:304-308 | Ride fares 78/112/168 and ETAs 4/6/8 min, no distance | Yes (taxi fare estimate) |
| GST:302 | Tier multiplier 1 / 1.25 / 1.6 | Yes |
| GST:238-296, OS:147-204 | Hand-drawn SVG grid "maps"; rider dot jumps along 7 fixed points | Needs maps SDK + live location |
| GST:353 | "Current Location" text with no GPS | Needs geolocation |
| mock.js:309-340 | 4 coupons with client-side validation (pricing.js:5-10) | Yes (server validation) |
| pricing.js:1-3 | Delivery ₹30, free above ₹499, GST 5% flat for all categories (grocery GST varies) | Yes (server bill) |
| SB:25 | Visit fee ₹49 constant | Yes |
| CK:85-114 | 300/1200 ms "payment processing" timer; UPI/card marked `paid:true` (CK:106) | Payment gateway |
| SB:61-90, SB:84 | 600 ms timer; upi/card marked `paid` | Payment gateway |
| OrdersContext:30,59-76 | Status auto-advances every 7 s until "Delivered" / "Completed" | Socket / FCM |
| OrdersContext:39-45, mock.js:411-416 | Random driver name, rating 4.4-4.9, phone `9800000000`, vehicle plates "MP09 CD 4821" / "MP09 AB 1234" | Yes |
| OrdersContext:86 | Random 4-digit ride OTP made on the client | Server |
| OrdersContext:47-50 | Order id `AZ` + last 6 digits of `Date.now()` + counter | Server |
| OS:52 | ETA `left*6+4` min | Server ETA |
| OS:319 | "Refund arrives in 3-5 working days" | Gateway refund |
| WalletContext:20 | Opening balance ₹1250 + `seedTransactions` | Wallet ledger |
| FloatingCartBar.js:32 | "Delivering in 15-20 mins" | Yes |
| FS:79 | "FLAT 50% OFF" promo with no matching coupon | CMS banners |
| GST:150 | Grocery shop name "SuperApp Dailyneeds" | Store API |
| Unsplash URLs mock.js:1-21 | Network images; the same image is reused for different items | CDN / WebP uploads |

## E. Hard-coded style values

| File | Raw colours (hex/rgba) | Raw numeric dims | Inline `style={{}}` | Worst examples |
|---|---|---|---|---|
| FoodScreens.js | 6 | ~17 | 10 | `'#111317'` FS:248; gradient `#111317F2…` FS:72; `rgba(255,107,0,0.15)` FS:257 is fixed orange that ignores the accent; `width:64` FS:115; chip `height:34` FS:232 |
| GroceryServicesTaxi.js | 19 (incl. SVG) | ~25 | 15 | tint arrays GST:117,198; hero gradients GST:104,189; map `fill="#EAF1E4"` GST:247; `tierOn borderColor:'#C58A12'` GST:550 (gold border on purple); `<View style={{height:12}}/>` GST:100,185 |
| ServiceBookingScreen.js | 1 | ~10 | 5 | `color={'#7C3AED'}` SB:165; `width:84,height:84` SB:103; `day width:62` SB:231; inline row style SB:107 |
| CheckoutScreens.js | 3 | ~20 | 7 | `'#FF6B00'` MapPin icon CK:142; coupon border `'#F2D79A'` CK:443; `'#FFF1E3'` CK:451; `paddingTop: insets.top + 40` CK:320; `successRing 110` CK:458 |
| OrderScreens.js | 10 | ~28 | 21 | `'#FF6B00'` ×5 (OS:59,79,375,485,533) so the status/accent colour ignores the theme; OTP box `'#FFF8E8'/'#F2D79A'/'#B07A0E'` OS:581-589; `'#ffffffCC'` OS:575; long inline `showPartner` logic OS:284 |

All five use the static `colors` import, so dark palette and accent are never applied (see header).

## F. State coverage per screen

| Screen | Loading | Empty | No-results | Error+retry | Offline | Disabled-with-reason | Destructive confirm |
|---|---|---|---|---|---|---|---|
| Food | no (images only) | n/a | yes FS:91 | no | no | no | n/a |
| Restaurant | no | no (empty menu not handled) | n/a | no (unknown id silently shows r1, FS:139) | no | no (closed / sold-out absent) | n/a |
| Grocery | no | n/a | yes GST:124 | no | no | no (out of stock absent) | n/a |
| Services | no | n/a | yes GST:205 | no | no | no | n/a |
| Taxi | no | n/a | n/a | Alert only (GST:312,315) | no | no (Book always enabled; reason given only after tap) | n/a |
| ServiceBooking | yes (button spinner) | n/a | n/a | wallet Alert only | no | wallet row "not enough" (Checkout.js:52) | n/a |
| Cart | no | yes (AccountScreens:57-71) | n/a | no | no | no | **no** (stepper at 1 → removes silently) |
| Checkout | yes (processing bar CK:214) | yes CK:65-77 | n/a | wallet Alert only; no payment-failure state | no | wallet row "not enough"; Pay never disabled when there is no address (Alert after tap) | coupon remove has no confirm (acceptable) |
| Coupons | no | no (empty list unhandled) | n/a | Alert | no | APPLY disabled + reason in row (CK:285,292) | n/a |
| OrderSuccess | no | id missing → blank subtitle (CK:335-339), still says "Order placed!" | n/a | no | no | n/a | n/a |
| OrdersList | no | yes OS:127-139 | n/a | no | no | n/a | n/a |
| OrderTracking | no | "Order not found." with no action (OS:273-281) | n/a | no | no | Cancel hidden after the cutoff, no reason given (OS:381) | **yes** (OS:286) |
| OrderDetail | no | "Order not found." (OS:426-434) | n/a | no | no | n/a | **no** for Reorder wiping the cart (OS:437) |

## G. Accessibility

- **Icon-only controls without a label:** remove-coupon X (CK:192-194). ListingCard heart (ListingCard:26) is hidden but looks tappable. The veg/non-veg dot (FS:180-194) is colour-only, has no label or `accessibilityLabel`, and doesn't follow the FSSAI convention (non-veg should be a brown triangle). The Call button is labelled "Call delivery partner" even for a driver or professional (OS:258).
- **Missing selected state:** Food chips (FS:57), tier (GST:374), ride cards (GST:390), day/slot chips (SB:119,138), note chips (CK:153), order tabs (OS:115) and PaymentSelector rows (Checkout.js:36) set no `accessibilityState.selected` and no radio role. Press defaults to `button` (Pressable.js:9).
- **Targets under 44 dp:** Food chip h34 (FS:232); tier h38 (GST:542); coupon row "APPLY" text link with no padding or hitSlop (CK:292); "Change/Add" text links (CK:129, SB:152); "View cart" link (FS:215); remove-coupon X ~34 (CK:192); order tabs ~36 (OS:547-554); Call button 42 (OS:608); rating stars 34 with no hitSlop (OS:397-399); drop chips ~36 (GST:437). AddButton h32 and stepper buttons 28 rely on `hitSlop` 8 (Common.js:158,176), which is borderline OK.
- **Contrast:** `colors.muted #9CA3AF` on white `#FFFFFF` is about 2.5:1. It is used for every caption: prices "From ₹", ratings, ETAs, the "not enough" wallet text, bill line labels (Checkout.js:129), and placeholders. **Fails AA.** White text on primary `#FF6B00` (chips FS:62, CK:158, coupon APPLY CK:432, processing bar CK:412) is about 2.9:1 and fails AA for 12-14 px text. AddButton "ADD" 12 px in `#059669` on white is about 3.8:1 and fails AA for small text. `'#ffffffCC'` on orange hero (OS:575) is under 3:1.
- **Text scaling:** fixed heights clip at large font scale: chip 34 (FS:232), tier 38 (GST:542), AddButton/stepper 32 (Common.js:283,295), input 46 (CK:392), processing 50 (CK:404), cancel 50 (OS:651), promo/hero 120/112 (FS:243, GST:447) with unbounded titles, and `day width:62` (SB:231). The ride card row splits 3 across with `flex:1` (GST:554); at large text the prices wrap.
- The OTP (OS:334) is not announced as one value (8 px letterSpacing, read digit by digit), and there is no copy action.

## H. UX issues (Nielsen)

| Sev | Issue | Heuristic | Where |
|---|---|---|---|
| High | Checkout shows no item list or restaurant: the user pays without reviewing what they're buying | Visibility, error prevention | CK:116-231 |
| High | Fake payment: UPI/card show "Processing…" then mark the order paid. No failure, decline, pending or retry path | Error recovery, match real world | CK:85-114, SB:61-90 |
| High | Book Ride has no loading or double-tap guard, so duplicate rides and double wallet debit are possible | Error prevention | GST:310-340, WalletContext:39 |
| High | Mixed cart across restaurants and grocery, no "replace cart?" prompt; order typed and titled from `items[0]` only | Error prevention, consistency | CartContext:25-32,50-51; CK:93-94 |
| High | Identical menu at every restaurant; a veg-flagged restaurant sells chicken. The Veg filter is therefore wrong | Match real world | mock.js:88-124, FS:33 |
| High | Taxi pickup shows "Current Location" but the order records the saved address as pickup | Consistency | GST:353 vs 333 |
| High | Order status advances by itself every 7 s; ETA, map and partner are invented. The Call button dials a real-format number | Match real world, trust | OrdersContext:30-76, OS:52,257 |
| Med | No Indian digit grouping: every amount is `₹${n}` (e.g. CK:225, OS:91, Checkout.js:52 "₹1250"). No `toLocaleString('en-IN')` / `Intl` in these files | Consistency/standards | all files |
| Med | Fees are not shown before Checkout: the Restaurant and Grocery screens and the cart bar show only the subtotal. Delivery fee, free-delivery threshold ₹499 and GST appear only in Cart/Checkout. There's no "add ₹X for free delivery" nudge and no packaging/platform fee | Visibility | FloatingCartBar:30, pricing.js:1-3 |
| Med | Taxi fare has no breakdown (base, distance, GST, surge) and no estimate disclaimer; tier × vehicle is a confusing double choice | Visibility, minimalist design | GST:302-309,372-404 |
| Med | Wallet method silently switches to UPI when the total rises | Visibility of system status | CK:62-64 |
| Med | Service time slots in the past are bookable for Today; "From ₹" price is shown but a fixed price is charged | Error prevention, match | SB:137-145, GST:212 |
| Med | Reorder wipes the current cart without confirmation and reuses old prices | User control | OS:436-442 |
| Med | Grocery category circles and the Food "Nearby" chip do nothing; "Plumbing" and "South Indian" give empty results | Consistency, feedback | GST:118, FS:32-35, GST:199, FS:114 |
| Med | OrderSuccess copy says "restaurant notified" for grocery | Match real world | CK:346 |
| Med | The `Top Deals` tab shows coupons you can't act on, plus a back arrow on a tab root | User control | CK:288, Common.js:105 |
| Med | Stepper: decrementing at 1 removes the item silently; no max quantity; no undo (snackbar) | User control | CartContext:33-39, Common.js:173 |
| Low | Duplicate "View cart" link plus the FloatingCartBar; the cart bar can cover the last menu row (paddingBottom 40 vs absolute bar) | Minimalist | FS:146,215,225 |
| Low | Cancellation shows no reason picker, no fee and no refund-amount line | Help users recover | OS:285-296 |
| Low | Rating is one-tap, irreversible, with no comment | User control | OS:392-407 |
| Low | Payment status for ride + UPI shows "Pay on delivery" | Match | OS:510, GST:330 |
| Low | Veg marker is colour-only and doesn't follow FSSAI shapes; no veg toggle on the Restaurant menu | Standards | FS:180-194 |

## I. "Vibe-coded" tells

- Comment admits the fake: "Online methods get a short 'processing' beat; the real gateway replaces this" CK:84; "How long (ms) the demo waits…" OrdersContext:29; "Orders live in memory and advance on a timer" OrdersContext:52-55.
- Placeholder brand mix: "Appzeto Wallet" (Checkout.js:15), "Thanks for choosing Appzeto" (OS:321), order id prefix `AZ` (OrdersContext:49), vs "SuperApp Dailyneeds" (GST:150). Real trademark "Pizza Hut" (mock.js:136).
- Names that don't match what they do: `GoldButton = PrimaryButton` alias (Common.js:98), and `gold = brandGradient` (Common.js:33) even though the button is orange. Style keys `tierOn` purple with gold `#C58A12` border (GST:550). Booking colours are `colors.purple` while the rest is orange (GST:508, SB:242).
- Copy-pasted SVG map in two files with slightly different coordinates (GST:238-296 vs OS:147-204).
- `Math.random()` for ratings and OTP in UI state (OrdersContext:38-41,86); hard-coded phone `9800000000` (OrdersContext:42).
- Silent fallbacks to the first mock record on a bad id (FS:139, SB:44, GST:303).
- Magic ETA formula `left*6+4` (OS:52). Magic tier multipliers (GST:302).
- Category handlers that clear the search (`setQ('')`) instead of filtering (GST:118).
- Spacer views `<View style={{ height: 12 }} />` (GST:100,185). Long nested ternaries in JSX (OS:313-321, CK:328-346).
- Static `colors` import everywhere even though a `useTheme()` provider exists (ThemeContext.js), so the theme switcher in Settings is cosmetic for these screens.
- The "Blinkit/Zepto-style" comment (Common.js:149) reads like a prompt copied into code.

---
# Part 3 – Auth, Account, More, Address, Wishlist, Tab bar

Scope: `src/screens/{AuthScreens,AccountScreens,MoreScreens,AddressScreens,WishlistScreen}.js`, `src/navigation/{RootNavigator,AuthContext,AddressContext,WalletContext,WishlistContext,GuideContext}.js`, plus theme files. Read-only; nothing was modified.
Paths are relative to `UserApk/src/`. Every line number below was checked against the file.

**Theme rule:** all six screen/nav files import the static `colors` from `../theme` (`theme/index.js:4-12`, built from `USER_ACCENT_PRESETS[0]` and the light palette). Only `AccountScreens.js` and `MoreScreens.js` call `useTheme()`, and only for the "Appearance & Theme" cards. So **dark mode and accent change nothing app-wide**. `ThemeProvider` (`theme/ThemeContext.js:62-63`) is plain `useState`: it is not persisted, ignores the system theme (no `useColorScheme`/`Appearance` anywhere in src), and `StatusBar` is fixed to `dark-content` (`App.js:25`).

**Persistence rule:** there is no AsyncStorage or secure storage anywhere in src. Auth, addresses, wallet, wishlist, theme and the guide's "seen" flag all reset on cold start.

---

## A. Screen inventory

| Screen | Route (RootNavigator.js) | Data source | Key problems |
|---|---|---|---|
| LoginScreen (AuthScreens.js:158) | `Login` modal :194-198 | none; `completeLogin` with name `'Friend'` (:213) | No OTP is sent; any 6 digits log you in; every returning user is named "Friend"; Android back on the OTP step closes the whole modal; no close button on the phone step (`back` undefined, :174) |
| SignupScreen (:219) | `Signup` :199 (card pushed over the modal) | local form state | No duplicate-account check; same fake OTP; errors are one shared string (:226), not per field |
| OtpStep (:91) | inside Login/Signup | local | Resend only resets the timer (:146); no SMS autofill (`textContentType="oneTimeCode"` / `autoComplete="sms-otp"` missing, :117-125); no paste; no attempt limit |
| CartScreen (AccountScreens.js:51) | `Cart` :173 | CartContext | Checkout is allowed while a coupon error is showing (:117-121); stepper 28px (:607-611); empty-state CTA is "Browse Food" only, although Grocery and Wishlist also add to the cart; GST fixed at "5%" (:114) |
| ExploreScreen (:140) | `Explore` :193 | `modules` mock | **Unreachable**: nothing calls `navigate('Explore')`. SearchBox is not wired (:154). No back header on a stack screen; `paddingBottom:120` for a tab bar that is not shown |
| OrdersScreen (:164) | Tab `Orders` :140 | OrdersContext via OrdersList | Guest gate OK. No loading/error states |
| WalletScreen (:188) | `Wallet` :192 (stack) | WalletContext: balance 1250 hard-coded (WalletContext.js:20), `seedTransactions` | **Unreachable**: the Profile menu calls `navigate('Tabs',{screen:'Wallet'})` (AccountScreens.js:534-537), but Wallet is not a tab (:138-142). No back header. No empty state for txns |
| ProfileScreen (:265) | Tab `Profile` :142 | AuthContext | Guest view is a non-scrolling `View` (:277-405), so its theme card and menu can sit under the floating tab bar. "Premium User" badge shown to everyone (:426-429). Appearance block copy-pasted twice (:301-399 and :432-530). `openGuide` (:272) is unreachable because no menu item has `to:'Guide'`. Logout has no confirmation (:550) |
| NotificationsScreen (MoreScreens.js:47) | `Notifications` :186 | `seedNotifications` in screen `useState` (:48) | **Unreachable** (nothing navigates to it). "Clear all" is local, so the seed returns on the next visit. Cards are not tappable; no read/unread |
| HelpScreen (:84) | `Help` :187 | `faqs` mock | Placeholder phone `1800 123 4567` (:93); `Linking.openURL` has no `.catch` (:93, :101); brand "appzeto" vs "SuperApp"; no ticket/chat/order-specific help |
| EditProfileScreen (:135) | `EditProfile` :189 | AuthContext.updateUser | Validation by `Alert` (:141-143); no inline errors; no unsaved-changes guard; the locked mobile field gives no reason |
| SettingsScreen (:175) | `Settings` :188 | local useState toggles (:179-181) | Toggles are lost on unmount; Logout has no confirmation (:182-184); "Delete account" only signs out (:191) although the dialog says "cannot be undone" (:188); Version "1.0.0" hard-coded (:303) |
| AddMoneyScreen (:342) | `AddMoney` :190 | WalletContext.topUp | Fake gateway: `setTimeout` 1000ms then credit (:358-366). The amount field cannot be cleared (`custom \|\| String(amt)`, :383). No failure path. Only reachable from the unreachable Wallet screen |
| ReferScreen (:424) | `Refer` :191 | code built from the user's name (:426) | The "copy" icon shows an Alert and copies nothing (:443-450); its label says "Share" (:444). Offer copy contradicts Profile (Profile :545 vs Refer :439) |
| AddressesScreen (AddressScreens.js:28) | `Addresses` :183 | AddressContext (`seedAddresses`, mock.js:341) | Pressable nested inside a Pressable (:59/:82/:88); pencil has no a11y label (:82-87); action targets 34px (:248-253); the card press does nothing when not picking (:62) |
| AddAddressScreen (:112) | `AddAddress` :184 | AddressContext.save | "Use my current location" fills hard-coded Vijay Nagar/Indore/452010 (:119-125); city defaults to Indore (:108); no receiver name/phone, no map pin or lat/lng; no double-tap guard on Save (:126-138); an unknown `id` param silently becomes the Add form (:116-117) |
| WishlistScreen (WishlistScreen.js:34) | Tab `Wishlist` :141 | WishlistContext `INITIAL_WISHLIST` (WishlistContext.js:6-51) | New users see 4 fake saved items. Cards do not open the item. Remove has no undo (:124-130). "Book Service" opens the generic Services screen (:159). No visible feedback on Add to Cart. FloatingCartBar uses a fixed `bottomOffset={82}` (:193) |
| Tab bar (RootNavigator.js:77-131) | Tabs | n/a | Colours hard-coded `'#FF6B00'`/`'#6B7280'` (:79), so accent and dark mode are ignored; bar background is static `colors.surface` (:211). No `accessibilityState.selected` and no tab role. Does not emit `tabPress`, so there is no scroll-to-top or pop-to-root. Haptic fires even on the active tab (:93-96) |

## B. Journey maps

### Auth
```
Splash (RootNavigator.js:160) -> Tabs/Home as guest -> first-run guide (setTimeout 400, :155)
  hasSeenGuide is not persisted (GuideContext.js:27), so the guide runs on EVERY cold start
Guest taps a gated action -> requireAuth(action) (AuthContext.js:21-28)
  -> pending.current = action; navigationRef.navigate('Login') (no isReady check)
  -> Login (modal): phone (+91 prefix, digits only, 10 max) -> Send OTP (validPhone /^[6-9]\d{9}$/, AuthScreens.js:157)
      -> NO API, NO loading -> OtpStep (30s timer starts at mount)
      -> any 6 digits -> completeLogin({name:'Friend', phone}) (:213)
      -> closeAuthScreens() pops Login/Signup (ref.js:7-17) -> pending action runs (setTimeout 0)
  -> "Create account" -> Signup (card pushed over the modal) -> name/phone/email -> OTP -> completeLogin({name, phone})
      email is collected (:224) but NOT passed to completeLogin (:293), so it is lost
Dismiss Login without logging in: pending.current is never cleared (AuthContext.js:24),
  so a stale action (e.g. navigate Checkout) runs on a later, unrelated login.
GuestPrompt / Profile "Log in / Sign up" pass requireAuth(() => {}) (Common.js:215, AccountScreens.js:298)
Logout (Profile :550, Settings :309): no confirmation -> signOut resets the stack to [Tabs, Login] (AuthContext.js:40),
  so a Login modal appears straight after logout
Cold restart = logged out (no token, no storage).
```

### Profile / Settings
```
Profile tab (guest)  -> menu MENU.slice(3): Offers&Coupons -> Coupons | Help | Settings
Profile tab (user)   -> My Orders -> Tabs/Orders OK
                     -> My Addresses -> Addresses OK
                     -> Wallet & Payments -> Tabs/{screen:'Wallet'} DEAD (Wallet is not a tab)
                     -> Offers / Help / Settings OK
                     -> Refer -> Share sheet OK, copy icon fake
                     -> Logout (no confirmation)
                     -> no Edit Profile entry here; it exists only inside Settings (MoreScreens.js:198-206)
Settings -> Edit profile -> Save (Alert validation, in-memory) -> goBack
         -> toggles (local only) / theme (only the card itself) / Delete account (confirm -> signOut only)
```

### Wallet
```
Wallet screen is unreachable in the UI -> AddMoney is therefore unreachable too.
If reached: Add Money -> amount (chips or typed; field cannot be emptied) -> UPI/Card selector
  -> "Add ₹X" -> 1s spinner -> topUp (no gateway, no failure) -> Alert -> goBack
Wallet is debited in Checkout/Taxi/Service (CheckoutScreens.js:90 etc.), so the balance is a fake 1250 seed.
```

### Address
```
Home location (HomeScreen.js:372) / Checkout (CheckoutScreens.js:129,138) / ServiceBooking (:152,161)
  -> Addresses {select:true} -> tap card -> select + goBack
  Guests can reach this from Home (no auth gate)
Profile (user) -> Addresses (manage mode: card tap is a no-op) -> pencil -> AddAddress {id}
  -> "+ Add new address" -> AddAddress -> optional fake "current location" -> label chips
  -> fields -> Save (Alert validation; pincode /^\d{6}$/) -> save() also SELECTS the new address (AddressContext.js:33) -> goBack
Delete -> Alert confirm -> remove; if it was selected, the selection falls back to addresses[0] (AddressContext.js:41-42)
```

## C. Action map

Status key:
- **OK**: works in-memory.
- **OK\***: works in-memory but needs a backend.
- **dead**: no-op, or `requireAuth(() => {})`.
- **fake**: simulates something that does not happen.
- **unreach**: the control works but its screen cannot be reached.

| # | Control | file:line | Handler / route | Validation | Loading | Success | Failure / retry | Status |
|---|---|---|---|---|---|---|---|---|
| 1 | Shell back | AuthScreens.js:58 | `back` prop | n/a | n/a | step or screen back | n/a | OK (36px target) |
| 2 | Login phone input | :179-187 | setPhone digits, max 10 | on submit only | n/a | n/a | n/a | OK |
| 3 | Send OTP | :189 | `send` :164-169 sets step 'otp' | validPhone | **none** | goes to OTP step | inline err :188 | **fake** (no SMS) |
| 4 | Create account link | :204 | navigate('Signup') | n/a | n/a | n/a | n/a | OK (small target) |
| 5 | OTP box row | :110 | focus hidden input | n/a | n/a | n/a | n/a | OK (no a11y label) |
| 6 | Hidden OTP input | :117-125 | setCode digits | len 6 | n/a | n/a | n/a | OK (no autofill/label) |
| 7 | Verify & Continue | :126-139 | onVerify, then completeLogin :213/:293 | length==6 only | **none** | logged in | **none** (no wrong-OTP path) | **fake** |
| 8 | Resend code | :146 | setLeft(30) | n/a | n/a | timer restarts | n/a | **fake** |
| 9 | Change number | :151 | onBack | n/a | n/a | n/a | n/a | OK |
| 10 | Signup name | :245 | setName | >=2 chars on submit | n/a | n/a | n/a | OK |
| 11 | Signup phone | :253 | digits | validPhone | n/a | n/a | n/a | OK |
| 12 | Signup email | :263 | setEmail | regex if set | n/a | n/a | n/a | OK (value discarded later) |
| 13 | Signup Continue | :272 | `next` :227-235 | name/phone/email | none | OTP step | inline err | **fake** (no account created) |
| 14 | Signup "Log in" link | :284 | goBack | n/a | n/a | n/a | n/a | OK |
| 15 | Cart empty "Browse Food" | AccountScreens.js:64 | navigate('Food') | n/a | n/a | n/a | n/a | OK |
| 16 | Cart minus | :94 | dec(id) | n/a | n/a | qty-1 / removed | no confirm at 0 | OK* (28px) |
| 17 | Cart plus | :98 | add(item) | no max qty | n/a | qty+1 | n/a | OK* (28px) |
| 18 | Checkout | :126 | requireAuth(navigate Checkout) :73 | **ignores couponError** | n/a | Checkout | n/a | OK |
| 19 | Explore SearchBox | :154 | no value/onChangeText | n/a | n/a | n/a | n/a | **dead** + unreach |
| 20 | Explore module cards x4 | :158 | navigate(m.key) | n/a | n/a | n/a | n/a | OK, unreach |
| 21 | Orders guest "Log in / Sign up" | Common.js:215 (used at AccountScreens.js:169) | requireAuth(() => {}) | n/a | n/a | re-renders after login | n/a | **dead** (by the rule) |
| 22 | Wallet guest "Log in / Sign up" | Common.js:215 (used at :195) | requireAuth(() => {}) | n/a | n/a | n/a | n/a | **dead**, unreach |
| 23 | Wallet "Add Money" | :222 | navigate('AddMoney') | n/a | n/a | n/a | n/a | OK, unreach |
| 24 | Profile guest "Log in / Sign up" | :296-300 | requireAuth(() => {}) | n/a | n/a | n/a | n/a | **dead** (by the rule) |
| 25 | Profile guest Light | :327-346 | setThemeMode('light') | n/a | n/a | only the card changes | n/a | **fake** |
| 26 | Profile guest Dark | :348-367 | setThemeMode('dark') | n/a | n/a | only the card changes | n/a | **fake** |
| 27 | Profile guest accent x5 | :378-394 | setAccent | n/a | n/a | only the card changes | n/a | **fake** (32px) |
| 28-30 | Guest menu: Offers / Help / Settings | :401-404 via Menu :565 | navigate(to); dead branches for 'Guide'/'Addresses' | n/a | n/a | n/a | n/a | OK |
| 31 | Profile user Light | :458-477 | setThemeMode | n/a | n/a | only the card | n/a | **fake** |
| 32 | Profile user Dark | :479-498 | setThemeMode | n/a | n/a | only the card | n/a | **fake** |
| 33 | Profile user accent x5 | :509-525 | setAccent | n/a | n/a | only the card | n/a | **fake** |
| 34 | My Orders | :258 / :536 | Tabs → Orders | n/a | n/a | n/a | n/a | OK |
| 35 | My Addresses | :259 / :537 | navigate('Addresses') | n/a | n/a | n/a | n/a | OK |
| 36 | Wallet & Payments | :260 / :535-536 | navigate('Tabs',{screen:'Wallet'}); Wallet not in Tabs | n/a | n/a | **does not reach Wallet** | n/a | **dead** (confirm on device; RN logs "not handled" or stays on the tab) |
| 37-39 | Offers & Coupons / Help / Settings | :261-263 | navigate | n/a | n/a | n/a | n/a | OK |
| 40 | Refer & Earn card | :540 | navigate('Refer') | n/a | n/a | n/a | n/a | OK |
| 41 | Logout (Profile) | :550 | signOut | **no confirm** | n/a | reset to [Tabs, Login] | n/a | OK* (no token revoke) |
| 42 | Notifications "Clear all" | MoreScreens.js:60 | setList([]) local | no confirm/undo | n/a | list empty | comes back on remount | **fake**, unreach |
| 43 | Call us | :91-98 | Linking tel:18001234567 | n/a | n/a | dialer | no `.catch` | OK (placeholder number) |
| 44 | Email us | :99-106 | Linking mailto | n/a | n/a | mail app | no `.catch` (crash-free but unhandled reject) | OK |
| 45 | FAQ row x5 | :115-125 | toggle open | n/a | n/a | expands | n/a | OK (no expanded a11y state) |
| 46 | EditProfile name | :155 | setName | non-empty | n/a | n/a | n/a | OK (no a11y label) |
| 47 | EditProfile mobile | :157-161 | editable=false | n/a | n/a | n/a | n/a | disabled, no reason given |
| 48 | EditProfile email | :163-169 | setEmail | regex | n/a | n/a | n/a | OK |
| 49 | EditProfile Save | :170 | `save` :140-146 then updateUser | Alert-based | **none** | goBack, no toast | Alert only | OK* (in-memory) |
| 50 | Settings "Edit profile" | :199 | navigate('EditProfile') | n/a | n/a | n/a | n/a | OK |
| 51-53 | Toggles: Order updates / Offers / SMS | :209-211 (Switch :334) | local useState :179-181 | n/a | n/a | flips | lost on leave | **fake** x3 |
| 54 | Settings Light | :226-245 | setThemeMode | n/a | n/a | card only | n/a | **fake** |
| 55 | Settings Dark | :247-266 | setThemeMode | n/a | n/a | card only | n/a | **fake** |
| 56 | Settings accent x5 | :276-292 | setAccent | n/a | n/a | card only | n/a | **fake** |
| 57 | Settings Logout | :309 | logout → signOut :182-184 | **no confirm** | n/a | reset | n/a | OK* |
| 58 | Delete account | :314 | Alert, then `logout` :185-193 | confirm | none | **only signs out** | n/a | **fake** |
| 59 | Amount input | :382-387 | setCustom digits | 10..50000 on submit | n/a | n/a | **cannot clear; reverts to preset** | OK (buggy) |
| 60 | Amount chips x5 | :390-401 | setAmt, clear custom | n/a | n/a | n/a | n/a | OK |
| 61 | Payment method UPI/Card | :406-411 (Checkout.js:36) | setMethod | n/a | n/a | n/a | n/a | OK (nothing processes it) |
| 62 | "Add ₹X" | :415-419 | `add` :352-367, setTimeout then topUp | range | yes (busy + ref guard) | Alert, goBack | **no failure path** | **fake** (no gateway), unreach |
| 63 | Copy referral code | :443-450 | Alert.alert(code) | n/a | n/a | Alert | n/a | **fake** (no clipboard) |
| 64 | Invite friends | :453-457 | Share.share | n/a | n/a | OS share sheet | promise not handled | OK (code is not real) |
| 65 | Address card | AddressScreens.js:59-66 | select + goBack if picking | n/a | n/a | selected | **no-op in manage mode** | **dead** in manage mode |
| 66 | Edit pencil | :82-87 | navigate('AddAddress',{id}) | n/a | n/a | n/a | n/a | OK (no a11y label, 34px) |
| 67 | Delete address | :88-90 | confirmDelete :34-38 | confirm | n/a | removed | no undo | OK* |
| 68 | "+ Add new address" | :96-99 | navigate('AddAddress') | n/a | n/a | n/a | n/a | OK |
| 69 | Use my current location | :149-152 | `useCurrent` :119-125 fills hard-coded values | n/a | **none** | fills Vijay Nagar | no permission flow | **fake** |
| 70 | Label chips x3 | :156-165 | set('label') | n/a | n/a | n/a | n/a | OK |
| 71-75 | Fields: line1 / area / landmark / city / pincode | :167-190 | set(k) | line1+area required, pincode 6 digits | n/a | n/a | n/a | OK (labels not linked for a11y) |
| 76 | Save address | :192-196 | `submit` :126-138 | Alert-based | **none, no double-tap guard** | goBack | Alert | OK* (double tap can save a duplicate and goBack twice) |
| 77 | Wishlist filter pills x4 | WishlistScreen.js:72-82 | setActiveTab | n/a | n/a | n/a | n/a | OK |
| 78 | Empty "Explore Home & Deals" | :106-110 | navigate('Home') | n/a | n/a | n/a | n/a | OK |
| 79 | Remove from wishlist | :124-130 | removeWishlist | no confirm/undo | n/a | removed | n/a | OK* (28px) |
| 80 | Book Service | :158-166 | navigate('Services') generic | n/a | n/a | lands on the generic list | n/a | OK (loses item context) |
| 81 | Add to Cart | :168-183 | add({...}) | no stock/shop check | n/a | silent (only the cart bar appears) | n/a | OK* |
| 82 | Tab item x5 | RootNavigator.js:99-110 | haptic, then navigate(r.name) | n/a | n/a | n/a | n/a | OK (no a11y selected state) |

**Totals:** 82 control definitions (about 120 rendered instances, counting accent swatches x15, menu rows and chips).
- dead: 6 (#19, 21, 22, 24, 36, 65-manage-mode)
- fake: 21 (#3, 7, 8, 13, 25, 26, 27, 31, 32, 33, 42, 51, 52, 53, 54, 55, 56, 58, 62, 63, 69)
- unreachable screens: Explore, Wallet, AddMoney, Notifications. Controls on them: #19, 20, 22, 23, 42, 59-62.

## D. Dummy data

| file:line | What is fake | Real backend likely? |
|---|---|---|
| AuthScreens.js:213 | Login user name `'Friend'` | Yes: GET /me after OTP verify |
| AuthScreens.js:126-128, :146 | OTP accepted without verification; resend is a no-op | Yes: Backend-v2 `core/otp` exists (modified in git status) |
| AuthScreens.js:249 | Placeholder "Aman Kuril" (real developer name) | n/a; use a generic placeholder |
| AuthContext.js:17-19 | In-memory session, no token | Yes |
| AccountScreens.js:426-429 | "Premium User" badge for every user | Membership API, or remove |
| AccountScreens.js:545 vs MoreScreens.js:437-439 | Referral offer copy (50%) contradicts itself | Referral config from admin |
| AccountScreens.js:114 | "GST (5%)" label fixed | Server-side tax calculation |
| WalletContext.js:20 | Balance `1250` | Yes: wallet ledger |
| mock.js:361-365 | `seedTransactions` | Yes |
| MoreScreens.js:358-366 | Payment gateway replaced by setTimeout 1000 | Yes: Razorpay/UPI intent |
| MoreScreens.js:426 | Referral code built from the name: `APPZ{4 letters}50` | Yes |
| MoreScreens.js:93, :97, :101, :105 | Support phone 1800 123 4567, support@appzeto.com | Admin platform settings (Backend has platformProfile) |
| MoreScreens.js:303 | Version "1.0.0" hard-coded | Read from the native build (DeviceInfo) |
| MoreScreens.js:179-181 | Notification preference toggles | Yes: user prefs API |
| MoreScreens.js:48 / mock.js:366-388 | `seedNotifications` | Yes: notification inbox (push.js only does topic alerts) |
| mock.js:389+ | `faqs` | CMS (backend has CMS pages) |
| AddressContext.js:24-25 / mock.js:341-360 | Seeded Home/Work addresses in Indore | Yes |
| AddressScreens.js:119-125 | "Current location" = Vijay Nagar / Indore / 452010 | Geolocation + reverse geocode |
| AddressScreens.js:108 | Default city 'Indore' | Should come from geolocation or zone |
| WishlistContext.js:6-51 | 4 pre-filled wishlist items (incl. "12 Mins" badge) | Yes, and the list should start empty |
| FloatingCartBar.js:32 | "Delivering in 15-20 mins" fixed ETA (shown on Wishlist) | ETA API |
| GuideContext.js:27 | `hasSeenGuide` not persisted | Local storage, no backend needed |
| ThemeContext.js:62-63 | Theme/accent not persisted | Local storage |

## E. Hard-coded style values

Counts from grep. "Raw nums" = numeric literals on width/height/position/padding/margin/shadow/letterSpacing/border/icon-size props. "Inline objs" = `style={{` occurrences.

| File | Hex/rgba literals | Raw nums | Inline style objs | Worst examples |
|---|---|---|---|---|
| AuthScreens.js | 15 | 42 | 2 | Gradient `['#1A1C23','#111317','#0A0B0E']` :48 (fixed dark hero ignores theme); `rgba(255,107,0,…)` brand orange baked in at :315, :348, :350; `shadowColor:'#FF6B00'` :437; `#FFFDFB` focus bg :428, :501 (white in dark mode); `marginTop:-24` :402; fixed heights 54/52 :424, :444, :491 |
| AccountScreens.js | 7 | 44 | **45** | Wallet card `#16181F` :630 and text `#C9D6F2` :211; txn bubbles `#E7F8EF`/`#FDECEC` :234; premium `#FEF3C7`/`#D97706` :665, :671; `paddingBottom:120` (:149, :206, :414) magic tab-bar clearance; ~70-line appearance block duplicated (:301-399 vs :432-530) |
| MoreScreens.js | 7 | 32 | 23 | `KIND` map mixes `'#FF6B00'` with `colors.orange` :43-45; `#FFF8E8`/`#F2D79A` refer hero :569, :572; `#C9D6F2` :376; Switch track `colors.blueBright` :337 (blue, not brand); chipOn blueBright :565; `paddingVertical:80` :467 |
| AddressScreens.js | 2 | 19 | 9 | Icon `color={'#FF6B00'}` :69, :150 on a blue `semantic.infoLight` bubble (:233, :259); `cardOn` border blueBright :228; `chipOn` = primary bg + blueBright border :289; `lineHeight:17` off-grid :238 |
| WishlistScreen.js | 3 | 21 | 2 | `'#F3F4F6'` :204 and `'#E5E7EB'` :221 duplicate palette tokens; `shadowColor:'#000'` :298; `width:'48%'` grid :256; `paddingBottom:130` :94; `bottomOffset={82}` :193; emoji in labels :29-31, :51, :139 |
| RootNavigator.js | 2 | 7 | 0 | `focused ? '#FF6B00' : '#6B7280'` :79; `left/right:12` :207-208, `height:64` :209 |

## F. State coverage

Y = present; N = missing; P = partial; n/a = not applicable.

| Screen | Loading | Empty | Error + retry | Offline | Disabled w/ reason | Destructive confirm | Other |
|---|---|---|---|---|---|---|---|
| Login | N (Send OTP has no spinner) | n/a | P (inline phone err) | N | N | n/a | +91 prefix Y (:181); live validation N |
| OTP step | N | n/a | **N** (no wrong-code state) | N | P (Verify dimmed :129, no reason) | n/a | Resend timer Y (30s, :93-99) but resend is fake; no attempt cap; no autofill |
| Signup | N | n/a | P (single err line) | N | N | n/a | +91 Y (:255) |
| Cart | n/a | Y (:56-72) | P (coupon err, checkout not blocked) | N | N | N (dec to 0 removes silently) | n/a |
| Explore | N | N | N | N | n/a | n/a | n/a |
| Orders | N | Y (OrderScreens.js:127-139) | N | N | n/a | n/a | guest gate Y |
| Wallet | N | **N** (txns) | N | N | n/a | n/a | guest gate Y |
| Profile | n/a | n/a | n/a | N | n/a | **N** (Logout :550) | guest view does not scroll |
| Notifications | N | Y (:53-57) | N | N | n/a | **N** (Clear all) | n/a |
| Help | n/a | N | N (`openURL` failure unhandled) | N | n/a | n/a | n/a |
| EditProfile | N | n/a | P (Alerts) | N | P (mobile locked, no reason) | N (discard changes) | n/a |
| Settings | n/a | n/a | n/a | N | n/a | Logout **N**; Delete **Y** (but fake) | n/a |
| AddMoney | Y (busy :417) | n/a | **N** (no failure branch) | N | N | n/a | double-tap guard Y (:350-356) |
| Refer | n/a | n/a | N (Share rejection) | N | n/a | n/a | n/a |
| Addresses | N | Y (:48-54) | N | N | n/a | Delete **Y** (:34-38), no undo | n/a |
| AddAddress | N (locate) | n/a | P (Alerts) | N | N | N (discard) | no double-tap guard |
| Wishlist | N | Y (:97-111), but seeded so new users never see it | N | N | n/a | **N** (remove, no undo) | n/a |

No screen has an offline state. Every one of these screens lacks error + retry. The app has no network calls, so there are no failure paths to handle at all.

## G. Accessibility

**Icon-only controls without `accessibilityLabel`**
- AddressScreens.js:82 (pencil).
- AuthScreens.js:110 (OTP row: unlabelled and does not announce digits).
- AuthScreens.js:117 (hidden OTP input).
- Tab items RootNavigator.js:99: these have a text label, so they are readable, but `accessibilityRole` is 'button' rather than 'tab' and there is no `accessibilityState.selected`.
- Labelled correctly: Shell back :58, Cart steppers :94, :98, Wishlist remove :126, accent swatches.

**Unlinked form labels:** Field components (AuthScreens.js:20-35, AddressScreens.js:201-212) render the label as a separate `Text` and pass no `accessibilityLabel` to the `TextInput`. EditProfile inputs :155, :157, :163 have none either. The amount input :382 is also unlabelled.

**Targets under 44pt (TOUCH_TARGET=44 is defined in theme/index.js:78 but not used):**
- Cart stepper 28x28 (AccountScreens.js:607-611), no hitSlop.
- Wishlist remove 28x28 (WishlistScreen.js:288-302).
- Address edit/delete 34x34 (AddressScreens.js:248-253).
- Auth back 36x36 (AuthScreens.js:336-343).
- Accent swatches 32x32 (AccountScreens.js:382-383, :513-514; MoreScreens.js:280-281).
- Refer copy icon: an 18px icon with no padding (MoreScreens.js:443-450).
- Text links "Create account" :204, "Log in" :284, "Resend code" :146, "Change number" :151, "Clear all" MoreScreens.js:60: about 20px tall.
- Wishlist action button: paddingVertical 8 + caption, about 32px (:348-358).

**Contrast (WCAG AA 4.5:1 for normal text; computed):**

| Pair | Ratio | Where |
|---|---|---|
| White on `#FF6B00` | 2.86 | Cart stepper qty and icons (AccountScreens.js:604, :613); avatar initial :655, :659; address chipOn text (AddressScreens.js:161, :289); Wishlist badge 10px (:278, :284); accent "check" swatch |
| White on gradient `#FF7A1A`→`#FF5100` | 2.61-3.27 | Every GoldButton/PrimaryButton label (Common.js:50, :71), so every primary CTA in these screens: Send OTP, Verify, Continue, Checkout, Save, Add ₹, Save address, Invite. 16px/800 is not "large text", so this FAILS |
| `#FF6B00` text on `#F8F9FA` / white | 2.71 / 2.86 | Links `s.link` (AuthScreens.js:464, MoreScreens.js:466); active tab label (RootNavigator.js:79, :104); Wishlist actionBtnText (:359-362) |
| `#FF6B00` on `#FFF4EC` | 2.64 | Active wishlist pill (:236-247) |
| `colors.muted #9CA3AF` on white / bg | 2.54 / 2.41 | All `s.muted` captions; `s.hint` OTP timer (AuthScreens.js:463); legal text :451-456; Delete account :316; placeholders; Version |
| `#D97706` on `#FEF3C7` | 2.86 | "Premium User" (AccountScreens.js:665, :671) |
| `#EF4444` on `#FEF2F2` | 3.44 | Logout text (AccountScreens.js:553, MoreScreens.js:310) |
| `#059669` on white | 3.77 | Wallet credit amounts (AccountScreens.js:248) |
| Inactive tab `#6B7280` | 4.83 | Passes |

**Text scaling:** no `allowFontScaling` or `maxFontSizeMultiplier` anywhere, so text scales, but containers have fixed heights and will clip at 1.3x+:
- field 54 (AuthScreens.js:424), ctaGradient 52 (:444), otpBox 54 (:491)
- input 48 (MoreScreens.js:507, AddressScreens.js:272), amountInput 60 (MoreScreens.js:546), logout 50 (AccountScreens.js:693)
- tab bar 64 with `numberOfLines={1}` labels (RootNavigator.js:105, :209)

**Tab bar colour:** the active colour is hard-coded `'#FF6B00'` (RootNavigator.js:79), so accent is ignored. The active dot uses static `colors.primary` (:225), which is also stuck on orange. The bar background is static white (:211), so it stays white in dark mode.

**Other:**
- FAQ rows lack `accessibilityState.expanded` (MoreScreens.js:115).
- Toggles: the `Switch` has no `accessibilityLabel` tied to its row text (:334).
- Decorative emoji in headers is read aloud ("My Wishlist red heart", WishlistScreen.js:51).

## H. UX issues ranked (Nielsen heuristic)

| Sev | Issue | file:line | Heuristic |
|---|---|---|---|
| High | OTP is fake: any 6 digits log in; no SMS, no wrong-code path; Resend does nothing | AuthScreens.js:126-149, :213 | Error prevention / Security |
| High | Wallet & Payments menu item does not reach Wallet; Wallet and AddMoney are unreachable | AccountScreens.js:534-537; RootNavigator.js:138-142 | Visibility / Match |
| High | Notifications and Explore have no entry point | RootNavigator.js:186, :193 | Visibility |
| High | Theme/accent controls appear in 3 places but change only their own card; nothing is persisted; system theme ignored | AccountScreens.js:301-399, :432-530; MoreScreens.js:214-297; theme/index.js:4 | Consistency / System status |
| High | "Delete account" says "cannot be undone" but only logs out | MoreScreens.js:185-193 | Match real world / Trust |
| High | Add Money credits the wallet with no payment; no failure path | MoreScreens.js:358-366 | System status / Error recovery |
| High | Nothing persists: session, addresses, wallet, wishlist, guide; the guide replays on every launch | AuthContext.js:19; GuideContext.js:27 | User control |
| High | Returning users are renamed "Friend"; Signup email discarded | AuthScreens.js:213, :293 | Match / Error prevention |
| High | Stale `pending` auth action runs on a later login after a dismissed Login | AuthContext.js:24, :31-34 | User control |
| Med | Logout (both places) has no confirmation and immediately re-opens the Login modal | AccountScreens.js:550; MoreScreens.js:309; AuthContext.js:40 | Error prevention / User control |
| Med | Settings toggles reset on leave | MoreScreens.js:179-181 | System status |
| Med | "Use my current location" fills a fixed Indore address | AddressScreens.js:119-125 | Match / Trust |
| Med | Checkout allowed with a coupon error showing | AccountScreens.js:117-128 | Error prevention |
| Med | Copy icon does not copy; labelled "Share" | MoreScreens.js:443-450 | Consistency |
| Med | AddMoney amount field cannot be cleared | MoreScreens.js:383 | User control |
| Med | Wishlist is pre-filled for brand-new users; cards are not tappable; Book Service loses context | WishlistContext.js:6-51; WishlistScreen.js:159 | Match / Recognition |
| Med | Guest Profile does not scroll; content can sit under the floating tab bar | AccountScreens.js:277-405 | Aesthetic / Flexibility |
| Med | Android hardware back on the OTP step dismisses the whole Login instead of returning to the phone step | AuthScreens.js:162, :174 | User control |
| Med | Validation via `Alert` dialogs, not inline (EditProfile, AddAddress, AddMoney) | MoreScreens.js:141-143, :354; AddressScreens.js:128-130 | Error recognition |
| Med | FloatingCartBar fixed `bottomOffset 82` overlaps the tab bar when `insets.bottom > 14` (tab top = max(inset,8)+4+64) | WishlistScreen.js:193; RootNavigator.js:117, :209 | Aesthetic |
| Med | Wallet/Explore stack screens have no back header | AccountScreens.js:144-152, :201-209 | User control |
| Low | Edit Profile is reachable only via Settings, not Profile | AccountScreens.js:417-431 | Recognition |
| Low | Brand inconsistency: "SuperApp" (Auth/Wallet) vs "Appzeto" (Help, Refer, Checkout wallet label) | MoreScreens.js:101, :429; AccountScreens.js:211; Checkout.js:15 | Consistency |
| Low | Blue selection colour (blueBright) mixed with orange brand in chips/cards/switches | MoreScreens.js:337, :565; AddressScreens.js:228, :289 | Consistency |
| Low | Address card in manage mode animates on press but does nothing | AddressScreens.js:59-66 | Feedback |
| Low | Notifications not tappable; no read state | MoreScreens.js:66-75 | Flexibility |
| Low | Tab re-press does not scroll to top or pop to root; haptic on the active tab | RootNavigator.js:93-96, :125 | Flexibility |
| Low | Add to Cart from Wishlist gives no toast or haptic | WishlistScreen.js:168-183 | System status |

## I. "Vibe-coded" tells

| Tell | file:line |
|---|---|
| ~70-line Appearance/Theme block copy-pasted 3x with only label differences ("Brand Accent Color" vs "Accent Theme") | AccountScreens.js:301-399, :432-530; MoreScreens.js:216-295 |
| `useTheme()` bolted onto a static-`colors` codebase: only the new card is dynamic | AccountScreens.js:35, :268; MoreScreens.js:35, :178 |
| Unreachable dead branches: `to === 'Guide'` and `to === 'Addresses'` in the guest menu, though MENU.slice(3) has neither | AccountScreens.js:403 |
| `openGuide` defined, never reachable | AccountScreens.js:272-275 |
| Unused code (verified by grep): imports `Sparkles` (AccountScreens.js:28), `Palette` (MoreScreens.js:30), `Clock` and `ShoppingBag` (WishlistScreen.js:15-16), `shadow` (AuthScreens.js:16); unused style `brand` (AuthScreens.js:352); Version info row reuses the `toggleRow` style (MoreScreens.js:300) | as listed |
| Decorative "ambient glow" comments and blobs | AuthScreens.js:51-53, :308-325 |
| Emoji-as-iconography in labels | WishlistScreen.js:29-31, :51, :139; AuthScreens.js:65 ("⚡ SUPER APP") |
| "Premium User" badge for all | AccountScreens.js:426-429 |
| Developer's own name as placeholder | AuthScreens.js:249 |
| Mixed style systems: tokens plus raw hex plus 45 inline style objects in one file | AccountScreens.js |
| Fake async (`setTimeout` 1000ms) dressed as a payment, with a "gateway goes here" comment | MoreScreens.js:358-359 |
| Inconsistent context patterns: Auth/Address/Wallet use useCallback/useMemo; Wishlist recreates its value every render, no memo | WishlistContext.js:56-91 |
| `useWishlist` throws without a provider, while other hooks have defaults | WishlistContext.js:94-99 |
| Wrong-colour mixes: orange icon on blue info bubble | AddressScreens.js:69 + :233 |
| `paddingBottom: 120` magic number on stack screens that have no tab bar | AccountScreens.js:149, :206 |
| Profile Menu `onPress` ternary chains instead of route config | AccountScreens.js:403, :534-538 |
