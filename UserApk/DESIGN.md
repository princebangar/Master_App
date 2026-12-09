# UserApk – Design Direction (DESIGN.md)

Status: **Draft for approval** (Phase 2) · 31 Oct 2026
Read this before any UI work in UserApk. Tokens live in `src/theme`; screens use tokens only.

## 0. Ground rules for this phase

- **Flow is frozen.** The routes, screen order and journeys in `AUDIT.md` (section B of Parts 2 and 3) stay the same. Flow fixes such as the unreachable Wallet screen or the single cart that mixes shops are listed separately for approval and are not slipped into styling batches.

## 1. Personality

**Fast · Warm · Trustworthy**
- *Fast*: the next action is always obvious and in thumb reach. No artificial waits; for example the 1.4 s splash hold goes.
- *Warm*: food-and-home tone with warm neutrals, friendly type, human copy ("Your order is being prepared"). No cold SaaS greys.
- *Trustworthy*: real numbers in tabular figures, prices that add up, honest states, nothing that looks tappable but isn't.

## 2. References (patterns only, never copied)

| We study | For | Because |
|---|---|---|
| Swiggy | In-place service switching on Home, ADD → stepper morph, restaurant cards | Closest to our Home model: one feed per vertical, same app |
| Blinkit | Product grid density, sticky cart bar that never hides the last row, large steppers | Grocery module needs fast repeat-add with one thumb |
| Rapido / Uber | Vehicle selection list (icon, seats, ETA, fare), calm searching state, OTP card | Taxi screen is currently a generic form |
| Google Pay | Payment-method rows and the single, plain pay button | Checkout trust |

## 3. Colour

**Brand stays orange.** But `#FF6B00` on white is **2.86:1**. That fails 4.5:1 for text and even 3:1 for icons, so it becomes a *decorative* brand colour (logo, splash, illustrations, large fills behind dark text). Interactive orange moves to a deeper shade.

### Light

| Token | Value | Contrast | Use |
|---|---|---|---|
| `brand` | `#FF6B00` | 2.86 on white | Logo, splash, illustration accents only. Never text or thin icons |
| `primary` | `#C2410C` | 5.18 (white text on it) | Primary buttons, links, active tab, selected states |
| `primaryPressed` | `#9A3412` | 7.31 | Pressed state |
| `primaryContainer` | `#FFF1E6` | – | Selected chip background, tinted cards (text on it = `primary`) |
| `onPrimary` | `#FFFFFF` | – | Text and icons on primary |
| `background` | `#FAF8F5` | – | Screen canvas (warm off-white) |
| `surface` | `#FFFFFF` | – | Cards, sheets |
| `surfaceMuted` | `#F5F3F0` | – | Input fills, skeletons, image fallback |
| `textPrimary` | `#1C1917` | 17.5 | Headings and body |
| `textSecondary` | `#57534E` | 7.6 | Supporting text |
| `textTertiary` | `#78716C` | 4.8 | Captions and placeholders. Replaces `#9CA3AF` (2.5:1 today) |
| `textDisabled` | `#A8A29E` | – | Disabled text only. Never needs to be read to proceed |
| `border` | `#E7E5E4` | – | Card and input borders |
| `divider` | `#F0EEEB` | – | Row separators |
| `overlay` | `rgba(28,25,23,0.48)` | – | Sheet and dialog scrim |
| `focus` | `#1D4ED8` | – | Focus ring (keyboard, TalkBack) |
| `success` fg/bg/border | `#15803D` / `#F0FDF4` / `#BBF7D0` | 5.0 | Paid, delivered, veg marker |
| `warning` fg/bg/border | `#A15C07` / `#FFFBEB` / `#FDE68A` | 5.2 | Low balance, delays |
| `error` fg/bg/border | `#B42318` / `#FEF3F2` / `#FECDCA` | 6.6 | Errors, non-veg marker, logout |
| `info` fg/bg/border | `#1D4ED8` / `#EFF6FF` / `#BFDBFE` | 6.7 | Info banners |
| `rating` | `#B45309` text on `#FFFBEB` | 5.0 | Rating chips. Replaces white-on-gold (2.2:1) |

### Module accents (super-app: you always know where you are)

Used only on that module's tab indicator, category tiles, section header icon and promo tint. Never for primary buttons; checkout always uses `primary`.

| Module | Accent (light) | Contrast | Container | Accent (dark) |
|---|---|---|---|---|
| Food | `#C2410C` | 5.18 | `#FFF1E6` | `#FF8A3D` |
| Taxi | `#1D4ED8` | 6.70 | `#EFF4FF` | `#7AA2FF` |
| Services | `#0F766E` | 5.47 | `#ECFDF8` | `#2DD4BF` |
| Grocery | `#6D28D9` | 7.10 | `#F5F0FF` | `#B794F6` |

These keep the hue families users already see today (orange, blue, green, purple), tuned for contrast.

### Dark

| Token | Value | Note |
|---|---|---|
| `background` | `#14161A` | |
| `surface` | `#1E2127` | Raised = lighter, not shadowed |
| `surfaceElevated` | `#272B32` | Sheets and dialogs |
| `textPrimary` / `textSecondary` | `#E7E5E4` / `#A8A29E` | 14.4 / 7.2 on background |
| `primary` | `#FF8A3D` with `onPrimary` `#1C1917` | 7.7 on bg; dark text on button 7.5 |
| `success` / `error` / `warning` | `#4ADE80` / `#F87171` / `#FBBF24` | All ≥ 5.8 on surface |
| `border` | `#2E333B` | |

**Theme mode:** follows the system (`useColorScheme`), with a System / Light / Dark override in Settings.

> ⚠️ **Needs your approval: the accent picker.** The 5 accent presets (Emerald, Sapphire, Violet, Ruby) let users recolour the whole brand. Every preset would need its own contrast-tuned set, and a purple or rose SuperApp is not a brand. Recommendation: remove the picker and keep System / Light / Dark. This is a visible behaviour change, so it waits for your yes.

> ⚠️ **Needs your approval: persistence.** Remembering the theme choice (and the guide's "seen" flag) across app restarts needs `@react-native-async-storage/async-storage`, which is not installed. Without it the choice resets on every launch. Recommendation: add it (standard, small). This is a new library, so it waits for your yes.

**Rules:**
- Primary colour covers at most ~10% of any screen.
- Status is never shown by colour alone (icon + text).
- No raw hex in screens. All screens move from the static `colors` import to `useTheme()` so dark mode actually applies; today it applies nowhere (AUDIT #3).

## 4. Typography

**Family: Plus Jakarta Sans** (Google Fonts, OFL licence), bundled as assets in `android/app/src/main/assets/fonts` and linked through `react-native.config.js`. No npm library is added.
- *Why:* friendly rounded geometry fits food and home services, it is clearly distinct from the system Roboto, its numerals are clean, and it reads well at 12 px on mid-range screens.
- *Weights loaded:* 400, 500, 600, 700 only. Today's `800` weights go away.
- *Numerals:* `fontVariant: ['tabular-nums']` for prices, totals, ETAs, OTPs, counters and the wallet. Phase 3 checks that the font honours `tnum` on Android; if it doesn't, numerals fall back to the system font for those roles only.
- *Hindi:* the app is English-only today. When Hindi copy arrives, pair it with Noto Sans Devanagari. Nothing is loaded now.
- *OTP:* the same family with tabular figures and wide letter-spacing. No mono font is needed.

| Role | Size / line height | Weight | Letter-spacing |
|---|---|---|---|
| `display` | 30 / 38 | 700 | -0.4 |
| `title` (screen) | 24 / 30 | 700 | -0.3 |
| `section` | 18 / 24 | 700 | -0.2 |
| `bodyLg` | 16 / 24 | 400 | 0 |
| `body` | 14 / 20 | 400 | 0 |
| `bodyStrong` | 14 / 20 | 600 | 0 |
| `label` (buttons, chips) | 14 / 20 or 16 / 24 | 600 | 0 |
| `caption` | 12 / 16 | 500 | 0 |
| `micro` | 11 / 14 | 600 | 0.2 | Only for badges like "BESTSELLER"; never essential info |
| `price` | 16 / 22 or 14 / 20 | 700 | tabular |

The current `overline` 10 px / 800 / all-caps section titles ("POPULAR DISHES", "RESTAURANTS NEAR YOU") become sentence-case `section` titles. Shouting caps is one of the vibe-coded tells.

Text scaling: allow OS scaling up to `maxFontSizeMultiplier = 1.3` on body roles. No fixed heights on anything that contains text; use `minHeight`.

## 5. Spacing

4/8 grid: `4, 8, 12, 16, 20, 24, 32, 40, 48, 64` (tokens `xs` … `5xl`). The current `xxs: 2` is kept only for hairline offsets, never for layout.
- Phone gutter: **16**.
- Gap between items in a section: 12.
- Gap between sections: **28 → rounded to 24 or 32**, using 32 between major Home sections.
- Respect safe areas. Bottom content padding = tab bar height + inset + 16, so the floating bar never covers the last row.

## 6. Shape

| Token | Value | Use |
|---|---|---|
| `radius.control` | 10 | Buttons, inputs, steppers, small tiles (buttons and inputs share it) |
| `radius.card` | 16 | **The** card radius, app-wide |
| `radius.sheet` | 24 | Bottom sheets and dialogs (top corners) |
| `radius.pill` | 999 | Only real chips (filters, status) and the location pill |
| `radius.image` | 12 | Images inside cards (card radius minus inner padding) |

The current 6/10/16/22/28 mix and the 14 raw radii in HomeScreen collapse into this set.

## 7. Elevation

Three levels. Light comes from above. Shadow colour is `#1C1917` in light mode; dark mode uses surface steps instead of shadows.

| Level | Use | Spec |
|---|---|---|
| 0 | Most cards | Border `border` 1px, no shadow |
| 1 | Floating: tab bar, sticky cart bar, location pill on images | y 2, blur 8, opacity 0.08, elevation 3 |
| 2 | Sheets and dialogs | y -4, blur 16, opacity 0.12, elevation 8 |

- No card gets a border **and** a big shadow together.
- `shadowPrimary` (an orange glow) is removed.

## 8. Icons and imagery

- **lucide-react-native only.** Sizes 16 / 20 / 24, stroke 2 (active tab: filled-looking 2.25 + label weight 600).
- **No emoji** anywhere in UI or copy. The guide overlay and Home rows currently use emoji.
- Icon-only buttons get an `accessibilityLabel` and a 44×44 hit area (`hitSlop` where the visual is smaller).
- Decorative icons get `accessible={false}`.
- **Image ratios:**
  - Food dish and restaurant: 4:3 in lists, 1:1 for the dish thumbnail on the right.
  - Grocery product: 1:1 on a `surfaceMuted` square.
  - Promo: 2:1.
  - Service: 4:3.
- **Image loading:** `surfaceMuted` skeleton while loading. On error, a branded fallback (module icon on the module container colour), never a grey void.
- No image is shown stretched.
- **Empty states:** one lucide icon in a 64 px container circle + one-line reason + one action. No illustration library is added; one consistent style.

## 9. Motion and haptics

- **Durations:** 120 ms press, 200 ms standard, 300 ms sheets. Nothing over 400 ms.
- **Easing:** ease-out entering, ease-in exiting, spring only for sheet drag.
- **Animate** only transform and opacity.
- **Reduce Motion:** respected through Reanimated `useReducedMotion()`; when it is on, scale and slide become instant fades.
- **Press feedback:** the existing `Press` (scale 0.97) stays. It is the single source of press feedback.
- **Splash:** brand mark only, under 1 s after JS is ready. Remove the 1.4 s artificial hold (current total is 3.6 s).
- **Haptics:**
  - Use the existing `Vibration` API (no new library). Light tick on add-to-cart, stepper, toggle and pull-to-refresh trigger.
  - Success pattern on order or ride placed. Error pattern on payment failure.
  - **Remove the vibration on every tab tap.**

## 10. India specifics

- `formatINR(n)` in `src/utils/pricing.js`: `₹1,250`, `₹1,25,000` (en-IN grouping), paise shown only when non-zero. Used for every price; today there is no grouping.
- Phone: fixed `+91` prefix, 10-digit numeric keypad, OTP with `textContentType="oneTimeCode"` / `autoComplete="sms-otp"`, resend timer (already exists).
- UPI is first in the payment list.
- Layout checked at **360 dp** width (smallest target) and at 1.3× text.

## 11. Shared components (Phase 3 builds or refactors these in `src/components`)

- **Basics:**
  - Button: primary, secondary, ghost, destructive and icon variants; heights 36/44/52; loading and disabled states; double-tap guard built in.
  - IconButton, Chip/FilterChip, SegmentedControl (module switcher), Card, ListItem, Badge.
  - RatingChip, Price (MRP strike + derived discount %), QtyStepper (ADD morphs to −/+, 44 dp targets).
- **Inputs:** Input (persistent label, helper, inline error), PhoneInput (+91), OtpInput, SearchBar.
- **Surfaces:** BottomSheet (built on Reanimated + gesture-handler, already installed), Dialog (replaces most of the 19 `Alert.alert` calls for destructive confirmations), Toast.
- **States:** Skeleton, EmptyState, ErrorState (retry), OfflineBanner. `StateViews.js` and `Skeleton.js` already exist and get extended.
- **Commerce:** StatusTimeline, StickyCartBar, AddressPill, SectionHeader ("See all"), VegMark, PaymentMethodRow, DateSlotPicker.

## 12. Home – two layout options (most important screen)

**Option A – Calm header + in-place module switcher (recommended)**
```
┌──────────────────────────────┐
│ ◉ Home ▾  Vijay Nagar, Indore   (◯) │ ← AddressPill + avatar on `background`, no photo
│ ┌──────────────────────────┐ │
│ │ ⌕ Search biryani, pizza… │ │ ← SearchBar, mic removed (dead)
│ └──────────────────────────┘ │
│ [Food][Taxi][Services][Grocery]│ ← SegmentedControl, module accent underline
│  ○ ○ ○ ○ ○  categories        │ ← tinted squares, module container colour
│ [Veg only ◐] [Rating 4+] …    │ ← FilterChips that really filter (or removed)
│ ┌ promo 2:1 (one) ─────────┐ │
│ Popular dishes        See all │
│ [card][card]                  │
│ Restaurants near you          │
│ [4:3 card full width] …       │
└──────────────────────────────┘
```
- Keeps today's behaviour exactly: Home switches its feed in place, and the promo CTA opens the module screen.
- Drops the photo hero with glass bar (vibe tell, poor contrast for white text on photos).
- Content starts ~180 dp higher, so more food is visible above the fold.

**Option B – Service tiles grid + rails**
Four equal tiles (Food / Taxi / Services / Grocery) that navigate to each module screen, then "Order again" and "Book a ride home" rails.
- Rejected for now: it **changes the flow**. Today tapping Food switches the Home feed; in B it would navigate away.
- It is also less useful without real order history, since the rails would be empty.
- Goes to the report as a flow idea.

**Pick: A.** Same flow, removes the biggest vibe-coded surface, and fixes contrast and density.

## 13. Anti-template self-critique (against banned patterns)

| Risk in this proposal | Decision |
|---|---|
| Gradients | Kept only where they carry meaning: none on buttons (flat `primary`), none on promo (module container tint + image). Removes all `LinearGradient` CTAs |
| Glassmorphism | Removed (hero glass bar, darkGlass) |
| Everything in the same rounded card | Lists of restaurants and dishes use cards; settings, profile, bills and addresses use plain grouped rows on `surface` with dividers |
| Same radius and shadow everywhere | Level-0 border cards by default; shadows only on floating elements |
| Decorative dots | Remove the tab "active dot" and the avatar "online dot" (meaningless for a customer) |
| Fake badges | "13% OFF", "12 MINS", "BESTSELLER" are shown only when derived from the record |
| Emoji icons | All replaced with lucide |
| Shouting caps titles | Sentence case |
| Vague copy | Status copy names the thing: "Restaurant is preparing your order", not "Status: preparing" |
| Motion everywhere | Tab icon spring bounce removed; only press scale, sheets and success moments animate |

## 14. Batches (Phase 4 order, one commit each)

0. **Foundation:** tokens (light + dark), fonts, `useTheme` everywhere, shared components.
1. Shell: tab bar, splash, guide overlay, Auth (Login / OTP / Signup).
2. Home.
3. Food: Food, Restaurant, item sheet.
4. Grocery + Services + ServiceBooking.
5. Taxi.
6. Cart, Checkout, Coupons/Top Deals, OrderSuccess.
7. Orders, OrderTracking, OrderDetail.
8. Profile, Settings, EditProfile, Addresses, Wallet, AddMoney, Refer, Help, Notifications, Wishlist.

**Bug and flow items for separate approval** (not hidden in batches):
- Book Ride double-tap guard
- Wallet menu route
- Notifications and Explore entry points
- Mixed-shop cart guard
- Items list on Checkout
- Logout confirmation
- Stale pending login action
- Delete-account = logout

---

## v5 additions: devices, positioning, ledger

**Brand check (v5 §3.2):** the app's brand is the orange in the repo (`#FF6B00`). The hue is kept; only lightness is adjusted where contrast needs it (`#C2410C` for text, buttons, links). `#FF6B00` stays for logo, splash and large fills.

**Device matrix (v5 §4.1):** every screen is captured at 320x568 (XS), 360x640, 360x800, 393x852, 430x932, in light and dark, at 130% text on every screen and 200% on the key journeys. Tablet/landscape: the single column is centred with a max content width of 640 so it is not stretched; no 2-pane layout (not in scope for a phone-first app, listed as an owner decision).

**Positioning rules applied to every screen:**
- All screens read insets from `react-native-safe-area-context`; no magic offsets. Android 15 edge-to-edge: the status bar style follows the theme.
- Scroll content bottom padding = tab bar height + inset + 16 (+ cart bar height when it shows). Sticky CTA / cart bar sit above the inset with 12 to 16 extra.
- No fixed heights on anything that holds text (`minHeight` only). Prices never truncate; names max 2 lines.
- Keyboard: forms scroll so the focused field and the CTA stay visible.
- Bottom sheets: top radius 24, handle, max height 90%, footer actions above the inset.

**Score (100 points per screen):** layout and positioning on the device matrix 25 · states and feedback 20 · tokens and consistency 15 · accessibility (targets, labels, contrast, 200% text) 20 · every control real 10 · copy and hierarchy 10. A screen needs ≥ 90 and no critical defect (overflow, clipped CTA, dead control, double-submit) to be marked done.
