import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useSyncExternalStore, useState, useMemo } from 'react';
import { loadPref, savePref } from '../utils/storage';

const MODE_KEY = 'pref.themeMode';
const ACCENT_KEY = 'pref.accent';

export const USER_ACCENT_PRESETS = [
  { id: 'orange', name: 'Aodo Orange', color: '#FF6B00', dark: '#E05500', light: '#FFF4EC', gradient: ['#FF7A1A', '#FF5100'] },
  { id: 'green', name: 'Fresh Emerald', color: '#059669', dark: '#047857', light: '#ECFDF5', gradient: ['#10B981', '#059669'] },
  { id: 'blue', name: 'Speed Sapphire', color: '#2563EB', dark: '#1D4ED8', light: '#EFF6FF', gradient: ['#3B82F6', '#1D4ED8'] },
  { id: 'purple', name: 'Elite Violet', color: '#7C3AED', dark: '#6D28D9', light: '#F5F3FF', gradient: ['#8B5CF6', '#6D28D9'] },
  { id: 'rose', name: 'Cherry Ruby', color: '#E11D48', dark: '#BE123C', light: '#FFF1F2', gradient: ['#F43F5E', '#BE123C'] },
];

export const userLightPalette = {
  bg: '#F8F9FA',
  surface: '#FFFFFF',
  cardBg: '#FFFFFF',
  text: '#111827',
  textSecondary: '#4B5563',
  muted: '#9CA3AF',
  border: '#E5E7EB',
  borderLight: '#F3F4F6',
  gold: '#F59E0B',
  dark: '#111827',
  darkGlass: 'rgba(18, 18, 22, 0.75)',
  navy: '#1E293B',
  blue: '#2563EB',
  blueBright: '#1F6BFF',
  green: '#059669',
  greenLight: '#ECFDF5',
  purple: '#7C3AED',
  purpleLight: '#F5F3FF',
  danger: '#EF4444',
  dangerLight: '#FEF2F2',
  onPrimary: '#FFFFFF',
  overlay: 'rgba(0,0,0,0.5)',
  floatingPill: 'rgba(17, 24, 39, 0.72)', // see-through button floating over content
  floatingShadow: '0px 4px 12px rgba(0, 0, 0, 0.18)', // drawn outside the shape, so it does not show through a see-through fill
  inputBg: '#FFFFFF',
  chipBg: '#F3F4F6',
  success: '#059669',
  // the bottom tab bar is the same on every tab: neutral, never tinted by an accent
  navPill: 'rgba(17, 24, 39, 0.08)',
  onDarkSoft: 'rgba(255, 255, 255, 0.16)', // a soft light disc on the dark cart bar
  // one colour per service. `hero` is the Home header gradient (white text on it), `pill` the bright fill of the Home service switcher. `color` is the fill, `onColor` the text on it (dark on yellow), `ink` is safe as text on the page (>= 4.5:1)
  verticals: {
    food: { color: '#DC2626', dark: '#B91C1C', tint: '#FEF2F2', onColor: '#FFFFFF', ink: '#B91C1C', hero: ['#E23744', '#C81E3A', '#9B1030'], pill: '#F43F5E' },
    taxi: { color: '#FACC15', dark: '#CA8A04', tint: '#FEFCE8', onColor: '#111827', ink: '#854D0E', hero: ['#CA8A04', '#A16207', '#713F12'], pill: '#F59E0B' },
    grocery: { color: '#15803D', dark: '#166534', tint: '#F0FDF4', onColor: '#FFFFFF', ink: '#166534', hero: ['#16A34A', '#12803B', '#0B5D2E'], pill: '#16A34A' },
    services: { color: '#7C3AED', dark: '#6D28D9', tint: '#F5F3FF', onColor: '#FFFFFF', ink: '#6D28D9', hero: ['#8B5CF6', '#7C3AED', '#5B21B6'], pill: '#8B5CF6' },
  },
};

export const userDarkPalette = {
  bg: '#080A11',
  surface: '#1E293B',
  cardBg: '#1E293B',
  text: '#F8FAFC',
  textSecondary: '#94A3B8',
  muted: '#64748B',
  border: '#334155',
  borderLight: '#1E293B',
  gold: '#F59E0B',
  dark: '#080A11',
  darkGlass: 'rgba(8, 10, 17, 0.85)',
  navy: '#080A11',
  blue: '#3B82F6',
  blueBright: '#60A5FA',
  green: '#10B981',
  greenLight: 'rgba(16, 185, 129, 0.15)',
  purple: '#A855F7',
  purpleLight: 'rgba(168, 85, 247, 0.15)',
  danger: '#F87171',
  dangerLight: 'rgba(248, 113, 113, 0.15)',
  onPrimary: '#FFFFFF',
  overlay: 'rgba(0,0,0,0.65)',
  floatingPill: 'rgba(2, 6, 23, 0.72)',
  floatingShadow: '0px 4px 12px rgba(0, 0, 0, 0.35)',
  inputBg: '#080A11',
  chipBg: '#334155',
  success: '#10B981',
  navPill: 'rgba(248, 250, 252, 0.12)',
  onDarkSoft: 'rgba(255, 255, 255, 0.16)',
  verticals: {
    food: { color: '#DC2626', dark: '#B91C1C', tint: 'rgba(220, 38, 38, 0.16)', onColor: '#FFFFFF', ink: '#FCA5A5', hero: ['#E23744', '#C81E3A', '#9B1030'], pill: '#F43F5E' },
    taxi: { color: '#FACC15', dark: '#CA8A04', tint: 'rgba(250, 204, 21, 0.14)', onColor: '#111827', ink: '#FDE047', hero: ['#CA8A04', '#A16207', '#713F12'], pill: '#F59E0B' },
    grocery: { color: '#15803D', dark: '#166534', tint: 'rgba(21, 128, 61, 0.2)', onColor: '#FFFFFF', ink: '#86EFAC', hero: ['#16A34A', '#12803B', '#0B5D2E'], pill: '#16A34A' },
    services: { color: '#7C3AED', dark: '#6D28D9', tint: 'rgba(124, 58, 237, 0.18)', onColor: '#FFFFFF', ink: '#C4B5FD', hero: ['#8B5CF6', '#7C3AED', '#5B21B6'], pill: '#8B5CF6' },
  },
};

// How the theme reaches components. Not through a context VALUE (React walked every mounted page when it changed, even hidden ones that
// were meant to keep the old colours: ~1,000 needless re-renders per switch). Each part of the app reads a tiny store instead: the store of
// its "zone". A zone's context value never changes, so a switch re-renders only the components that subscribed to a store that changed.
const createStore = (initial) => {
  let value = initial;
  const subs = new Set();
  return {
    get: () => value,
    subscribe: (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    set: (v) => {
      if (v === value) return;
      value = v;
      subs.forEach((cb) => cb());
    },
  };
};
const ZoneContext = createContext(null);
const noSubscribe = () => () => {};

// One colours object per (mode, accent), built once and reused. A new object on every toggle would miss the style cache in
// useThemedStyles and rebuild every StyleSheet of every mounted screen; with a stable object, flipping back is a cache hit.
const colorsCache = new Map();
function buildColors(isDark, accent) {
  const key = `${isDark ? 'd' : 'l'}:${accent.id}`;
  let c = colorsCache.get(key);
  if (!c) {
    const base = isDark ? userDarkPalette : userLightPalette;
    const rgb = `${parseInt(accent.color.slice(1, 3), 16)}, ${parseInt(accent.color.slice(3, 5), 16)}, ${parseInt(accent.color.slice(5, 7), 16)}`;
    c = {
      ...base,
      primary: accent.color,
      primaryDark: accent.dark,
      // a pale tint of the accent on light; on dark it must stay dark, or white text on it disappears
      primaryLight: isDark ? `rgba(${rgb}, 0.16)` : accent.light,
      primaryGradient: accent.gradient,
      primaryGlow: `rgba(${rgb}, 0.25)`,
      orange: accent.color,
    };
    colorsCache.set(key, c);
  }
  return c;
}

export const ThemeProvider = ({ children }) => {
  const [isDark, setIsDark] = useState(false);
  const [accentId, setAccentId] = useState('orange');
  // the customer's choice is kept on the phone
  useEffect(() => {
    loadPref(MODE_KEY, 'light').then(m => setIsDark(m === 'dark'));
    loadPref(ACCENT_KEY, 'orange').then(a => setAccentId(a));
  }, []);

  const activeAccent = useMemo(() => {
    return USER_ACCENT_PRESETS.find((a) => a.id === accentId) || USER_ACCENT_PRESETS[0];
  }, [accentId]);

  const colors = useMemo(() => buildColors(isDark, activeAccent), [isDark, activeAccent]);

  // stable functions and a memoized value: nearly every component reads this context, so a new object on each render would re-render them all
  // the flip itself is the only thing done before the repaint; saving the choice waits until the new colours are on screen
  const darkRef = useRef(false);
  darkRef.current = isDark;
  const toggleTheme = useCallback(() => {
    const next = !darkRef.current;
    darkRef.current = next;
    setIsDark(next);
    setTimeout(() => savePref(MODE_KEY, next ? 'dark' : 'light'), 0);
  }, []);
  const setThemeMode = useCallback((mode) => {
    setIsDark(mode === 'dark');
    savePref(MODE_KEY, mode === 'dark' ? 'dark' : 'light');
  }, []);
  const setAccent = useCallback((id) => {
    setAccentId(id);
    savePref(ACCENT_KEY, id);
  }, []);
  const themeValue = useMemo(
    () => ({
      isDark,
      mode: isDark ? 'dark' : 'light',
      toggleTheme,
      setThemeMode,
      accent: activeAccent,
      setAccent,
      accents: USER_ACCENT_PRESETS,
      colors,
    }),
    [isDark, toggleTheme, setThemeMode, activeAccent, setAccent, colors],
  );

  // the root zone: its store holds the live theme, and is told after the commit so the open page repaints first
  const liveStore = useRef(null);
  if (!liveStore.current) liveStore.current = createStore(themeValue);
  useLayoutEffect(() => {
    liveStore.current.set(themeValue);
  }, [themeValue]);

  return <ZoneContext.Provider value={liveStore.current}>{children}</ZoneContext.Provider>;
};

/**
 * Re-colours the brand inside one part of the app (the log in and sign up screens use the admin's colours). `brand` is
 * { primary, dark, light, gradient: [from, to], glow }; anything missing keeps the app's own colour. Light/dark mode is untouched.
 */
export const ThemeOverride = ({ brand, children }) => {
  const parent = useContext(ZoneContext);
  const store = useMemo(() => {
    if (!parent || !brand) return parent;
    let lastIn = null;
    let lastOut = null;
    const derive = (p) => {
      if (p === lastIn) return lastOut;
      const c = { ...p.colors };
      if (brand.primary) { c.primary = brand.primary; c.orange = brand.primary; }
      if (brand.dark) c.primaryDark = brand.dark;
      if (brand.light) c.primaryLight = p.isDark ? brand.glow || c.primaryLight : brand.light;
      if (brand.gradient) c.primaryGradient = brand.gradient;
      if (brand.glow) c.primaryGlow = brand.glow;
      lastIn = p;
      lastOut = { ...p, colors: c };
      return lastOut;
    };
    return { get: () => derive(parent.get()), subscribe: parent.subscribe };
  }, [parent, brand]);
  return <ZoneContext.Provider value={store}>{children}</ZoneContext.Provider>;
};

/**
 * Wraps a part of the app that is not in front (a hidden Home tab, another bottom tab, the sections below the fold). Its own zone store
 * follows the zone above it: at once while `active` (this part is in front), a moment later while it is not, so the part in front repaints
 * first and the rest catches up in the background. Each hidden zone waits a little longer than the one before, so they do not all
 * re-render in one block.
 */
const CATCH_UP_MS = 350;
let zoneCount = 0;
export const DeferredTheme = ({ active, lag, children }) => {
  const parent = useContext(ZoneContext);
  const mine = useRef(null);
  if (!mine.current) mine.current = { store: createStore(parent ? parent.get() : null), n: (zoneCount += 1) };
  const activeRef = useRef(active);
  activeRef.current = active;
  const lagRef = useRef(lag);
  lagRef.current = lag;
  // re-render together with the store (one pass with the components inside), and keep the children of the last up-to-date render while
  // this part still waits for the colours: a parent that re-renders during the wait must not drag everything below it through a render
  // with the old colours (it would be done again when they arrive)
  useSyncExternalStore(mine.current.store.subscribe, mine.current.store.get);
  const frozen = useRef(children);
  const waiting = !!parent && mine.current.store.get() !== parent.get();
  if (!waiting) frozen.current = children;
  useEffect(() => {
    if (!parent) return undefined;
    const { store, n } = mine.current;
    let timer;
    const follow = () => {
      clearTimeout(timer);
      // `lag` (ms) marks a part of the page in front that may follow a moment after the rest (the cards under the header): it waits only that
      // long, and the sections inside it keep their own, longer wait instead of joining it
      store.hidden = (!activeRef.current && lagRef.current == null) || !!parent.hidden;
      // a part that is in front, or sits inside a part that is already waiting, updates in the same moment as the zone above it, so a hidden
      // page re-renders once (not once for the page and again for each section inside it)
      if (activeRef.current || parent.hidden) store.set(parent.get());
      else timer = setTimeout(() => store.set(parent.get()), lagRef.current != null ? lagRef.current : CATCH_UP_MS + (n % 6) * 120);
    };
    follow();
    const off = parent.subscribe(follow);
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [parent]);
  // coming to the front: take the live colours at once
  useEffect(() => {
    if (!parent) return;
    mine.current.store.hidden = (!active && lag == null) || !!parent.hidden;
    if (active) mine.current.store.set(parent.get());
  }, [active, parent]);
  return <ZoneContext.Provider value={parent ? mine.current.store : null}>{frozen.current}</ZoneContext.Provider>;
};

const FALLBACK = {
  isDark: false,
  mode: 'light',
  toggleTheme: () => {},
  setThemeMode: () => {},
  accent: USER_ACCENT_PRESETS[0],
  setAccent: () => {},
  accents: USER_ACCENT_PRESETS,
  colors: {
    ...userLightPalette,
    primary: USER_ACCENT_PRESETS[0].color,
    primaryDark: USER_ACCENT_PRESETS[0].dark,
    primaryLight: USER_ACCENT_PRESETS[0].light,
    primaryGradient: USER_ACCENT_PRESETS[0].gradient,
    primaryGlow: 'rgba(255, 107, 0, 0.25)',
    orange: USER_ACCENT_PRESETS[0].color,
  },
};
const getFallback = () => FALLBACK;

export const useTheme = () => {
  const store = useContext(ZoneContext);
  const ctx = useSyncExternalStore(store ? store.subscribe : noSubscribe, store ? store.get : getFallback);
  return ctx || FALLBACK;
};

/**
 * Styles that follow the theme: `const s = useThemedStyles(makeStyles)` where `const makeStyles = colors => StyleSheet.create({...})`.
 * The styles are built again only when the light/dark mode or the accent colour changes.
 */
// one StyleSheet per (style factory, palette), shared by every instance: thirty cards on a list build their styles once, not thirty times
const styleCache = new WeakMap();
export const useThemedStyles = (makeStyles) => {
  const { colors } = useTheme();
  return useMemo(() => {
    let byColors = styleCache.get(makeStyles);
    if (!byColors) {
      byColors = new WeakMap();
      styleCache.set(makeStyles, byColors);
    }
    let styles = byColors.get(colors);
    if (!styles) {
      styles = makeStyles(colors);
      byColors.set(colors, styles);
    }
    return styles;
  }, [makeStyles, colors]);
};

/** The colours of one service ('food' | 'taxi' | 'grocery'): { color, dark, tint, onColor, ink }. */
export const useVertical = (key) => {
  const { colors } = useTheme();
  return colors.verticals[key] || colors.verticals.food;
};
