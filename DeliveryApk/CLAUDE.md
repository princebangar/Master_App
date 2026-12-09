# DeliveryApk: Appzeto Delivery Partner app (React Native 0.88, bare)

One APK, two businesses: **Food** and **Quick Commerce (QC)**. A rider is a separate account per business (`food_delivery_partners`, `qc_delivery_partners`), approved separately by each admin panel. The app keeps up to two sessions and calls `/api/v1/food/...` or `/api/v1/qc/...` (same route table) with that business's token. Taxi is NOT in this app yet (paused): no Taxi screens, no vehicle switcher.

Vehicle rule (for later): two-wheeler -> Food + QC (+ Taxi later); auto / cab -> Taxi only. Right now sign-up is for two-wheeler riders (Food + QC).

## Architecture (read these before writing a screen)
- `src/config.js` API_URL + VERTICALS.
- `src/api/client.js` multi-session client: `api(vertical, path, opts)`, `verticalPublic(vertical, path, opts)`, `publicApi(path)`. Errors are `ApiError {message,status,code,data}`; `status 0` = no connection. Writes are never auto-retried.
- `src/api/rider.js` one function per backend endpoint, first arg = vertical. `src/api/auth.js` sign-in. `src/api/mappers.js` raw order/trip/profile -> UI shapes (`mapOrder`, `mapTrip`, `mapProfile`, `withDistances`).
- `src/context/AuthContext.js` `useAuth()` -> `{ stage, profiles, profile, verticals, enabledVerticals, prefs, linkNote, signIn(vertical, tokens), signOut, reloadProfiles, relink, setEnabled(vertical,on) }`.
- `src/context/DutyContext.js` `useDuty()` -> online/offline, position, offers, `active` delivery, `today`, actions.
- `src/context/ToastContext.js` `const { toast } = useToast(); toast({type:'success'|'error'|'warning'|'info', title, message})`.
- `src/context/ThemeContext.js` + `src/theme/index.js` -> `useTheme()` (`colors`, `isDark`), tokens `space`, `radius`, `type`, `shadows`, `TOUCH`, `verticalColor(colors, 'food'|'qc')`, `useThemedStyles`.
- `src/components/*` shared kit: `AppText`, `Button`, `Card`, `Badge`, `Pressable`, `Field`, `Sheet`, `Screen`, `Segmented`, `Row`, `OfflineBanner`, `States` (`Skeleton`, `EmptyState`, `ErrorState`). **Use these; do not hand-roll buttons/inputs/cards.**
- `src/utils/*` `format.js` (rupees, dateLabel, timeLabel, dateTimeLabel, initials, maskAccount), `geo.js`, `nav.js` (openDirections, callNumber), `location.js`, `inputRules.js` (sanitizers + validators), `network.js`.

## Navigation (src/navigation/AppNavigator.js; do not rename routes)
Tabs: `Home`, `Wallet`, `History`, `Profile`. Stack routes above the tabs: `ActiveDelivery`, `TripDetail {trip}`, `Withdraw`, `Notifications`, `PersonalDetails`, `Documents`, `Vehicle`, `BankDetails`, `Support`, `Referral`, `OrderSettings`, `Legal {kind}`, `Incentives`.
A screen file default-exports a component that receives `{ navigation, route }`.

## UI rules (the standard for every screen)
- Premium, calm, high contrast. Light and dark both work: colours only from `useTheme().colors`, spacing from `space`, radius from `radius`, text via `<AppText variant=...>`. No raw hex, no magic spacing numbers, no emoji icons. Icons are `lucide-react-native` only.
- Food = `colors.food` (orange), QC = `colors.qc` (violet); show a `Badge tone="food"|"qc"` wherever an order or earning belongs to one.
- Touch targets >= 48dp. Every tappable gives pressed feedback (the kit does this).
- Every data screen has ALL of: loading (Skeleton), empty (EmptyState), error with retry (ErrorState; `offline` when `e.status === 0`), success feedback (toast), disabled/loading buttons. Pull-to-refresh on lists.
- Guard against double-tap: use `Button loading`; never fire a write twice. Money writes (withdraw) send an `Idempotency-Key`.
- No dummy data, no placeholder images, no dead buttons. If the backend cannot do something, say so honestly in the UI (or leave the control out).
- Images the rider uploads are sent as multipart (`FormData`); the server stores WebP.
- Do not add new native libraries. Available: async-storage, geolocation, image-picker (`react-native-image-picker`), webview, firebase messaging, reanimated, svg, linear-gradient, gesture-handler, safe-area, lucide.

## Backend facts you can rely on
- OTP in dev: `123456` (rider flows). Admin: admin@superapp.dev / Admin@12345.
- Rider endpoints: see `src/api/rider.js`. Money is in rupees in responses. Status words: trips `completed|cancelled`.
- History: food and QC are separate lists; the app fetches both and merges by time.
