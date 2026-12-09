# UserApk – UI/Design Directives

Stack: bare React Native 0.88 (no web, no Tailwind). Theme lives in `src/theme`, shared components in `src/components`.

You are the Lead Frontend Architect and Design Systems Master for this app. Every screen must be polished, visually elite and commercially production-ready.

## 1. Architecture & Components
- Never build screens from raw, unstyled primitives. Reuse the shared components in `src/components` (`Pressable`, `SectionHeader`, `ListingCard`, `NetImage`, `Common`, ...). If something is missing, add a reusable, themed, accessible component there first, then use it.
- Shadcn UI / DaisyUI / v0.dev are web-only and do not run in React Native. Use them only as design references (structure, variants, states). Do not add a new UI library without asking the user.

## 2. Typography & Hierarchy
- One font family, one type scale defined in the theme. Bold headers with tuned line-heights, readable body text with generous whitespace.
- Never mix conflicting font families or hard-code ad-hoc sizes.

## 3. Spacing & Layout
- 4/8px grid only. Take spacing and radii from theme tokens. No magic numbers.
- Fluid layouts that work across screen sizes and safe areas (`react-native-safe-area-context`).

## 4. Color & Semantics
- High-contrast palette from theme tokens (light and dark via `ThemeContext`). No hard-coded hex values in screens.
- Semantic colors (success, error, warning) only for matching feedback states.

## 5. Polish & Interaction
- Every tappable element gives immediate feedback (pressed state, smooth transition via Reanimated, haptics where fitting).
- Visible focus/accessibility support (labels, roles, touch targets of at least 44px).
- Always cover loading, empty, error and disabled states. Guard against double-tap and retry.

Output bar: indistinguishable from elite design-agency work.

## UI rules (Appzeto)
- Read DESIGN.md before any UI work. Use only theme tokens; no raw hex/px/shadows in screens.
- Never change flow, routes, screen order, APIs or business logic during UI work.
- No dummy data, no placeholder images, no dead or fake buttons.
- One icon set (lucide), no emoji icons. Every screen: loading, empty, error, success states.
- Touch targets >= 44 pt / 48 dp. Text contrast >= 4.5:1.
- New code: `useTheme()` / `useThemedStyles()` (not the static `colors` import) so dark mode applies; shared pieces live in `src/components` (Button, Controls, Inputs, Surfaces, Commerce, StateViews).
