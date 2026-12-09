import React, { createContext, useContext, useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { useColorScheme } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

// Branding is managed by the platform admin (Master settings), never by the partner.
// These are only the built-in fallbacks used until/unless the admin sets colours.
// Branding is managed by the platform admin (Master settings), never by the partner.
// These are only the built-in fallbacks used until/unless the admin sets colours.
export const ACCENT_PRESETS = [
  // Premium look: deep teal top bar with an emerald accent.
  { id: 'emerald', name: 'Deep Emerald', color: '#0F8F7D', dark: '#0B6F61', light: 'rgba(15, 143, 125, 0.12)' },
];
export const DEFAULT_HEADER = ['#062C2B', '#0E5A52'];

export const darkPalette = {
  bg: '#0D0F14',
  surface: '#151821',
  surfaceLight: '#1E2330',
  cardBg: '#181C26',
  cardBorder: '#272E3F',
  border: '#272E3F',
  borderLight: '#1F2432',
  text: '#FFFFFF',
  textSecondary: '#94A3B8',
  textMuted: '#64748B',
  white: '#FFFFFF',
  black: '#000000',
  success: '#10B981',
  successLight: 'rgba(16, 185, 129, 0.15)',
  warning: '#F59E0B',
  warningLight: 'rgba(245, 158, 11, 0.15)',
  danger: '#EF4444',
  dangerLight: 'rgba(239, 68, 68, 0.15)',
  info: '#3B82F6',
  infoLight: 'rgba(59, 130, 246, 0.15)',
  purple: '#8B5CF6',
  purpleLight: 'rgba(139, 92, 246, 0.15)',
};

export const lightPalette = {
  bg: '#F8FAFC',
  surface: '#FFFFFF',
  surfaceLight: '#F1F5F9',
  cardBg: '#FFFFFF',
  cardBorder: '#E2E8F0',
  border: '#E2E8F0',
  borderLight: '#F1F5F9',
  text: '#0F172A',
  textSecondary: '#475569',
  textMuted: '#94A3B8',
  white: '#FFFFFF',
  black: '#000000',
  success: '#059669',
  successLight: '#DCFCE7',
  warning: '#D97706',
  warningLight: '#FEF3C7',
  danger: '#DC2626',
  dangerLight: '#FEE2E2',
  info: '#2563EB',
  infoLight: '#DBEAFE',
  purple: '#7C3AED',
  purpleLight: '#EDE9FE',
};

export const ThemeContext = createContext();

export const isHexColor = (v) => /^#[0-9a-fA-F]{6}$/.test(String(v || ''));
const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export const darken = (hex, k = 0.14) =>
  `#${channels(hex).map((c) => Math.round(c * (1 - k)).toString(16).padStart(2, '0')).join('')}`;

/** An accent built from a colour the admin chose in Master settings. */
export const accentFromHex = (hex) => ({
  id: 'brand',
  name: 'Brand',
  color: hex,
  dark: darken(hex),
  light: `rgba(${channels(hex).join(', ')}, 0.12)`,
});

const PREF_KEY = 'partner_theme_prefs_v1';

export const ThemeProvider = ({ children }) => {
  // The only thing a partner controls: 'light' | 'dark' | 'system'.
  const [modePref, setModePref] = useState('light');
  const systemScheme = useColorScheme();
  const systemRef = useRef(systemScheme);
  systemRef.current = systemScheme;
  // Home-services worker screens have no theme switch: while one is open it follows the phone's own theme.
  // Not saved, so a restaurant's own choice on the same phone is untouched.
  const [followSystem, setFollowSystem] = useState(false);
  const isDark = followSystem || modePref === 'system' ? systemScheme === 'dark' : modePref === 'dark';
  // Brand colour and top bar colours come from the admin's Master settings (AppConfigContext).
  const [brandColor, setBrandColor] = useState('');
  const [adminHeader, setAdminHeader] = useState(['', '']);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(PREF_KEY);
        if (raw) {
          const saved = JSON.parse(raw);
          if (['light', 'dark', 'system'].includes(saved.modePref)) setModePref(saved.modePref);
        }
      } catch (e) {}
      setLoaded(true);
    })();
  }, []);

  useEffect(() => {
    if (!loaded) return;
    AsyncStorage.setItem(PREF_KEY, JSON.stringify({ modePref })).catch(() => {});
  }, [loaded, modePref]);

  const activeAccent = useMemo(
    () => (isHexColor(brandColor) ? accentFromHex(brandColor) : ACCENT_PRESETS[0]),
    [brandColor],
  );

  const headerGradient = useMemo(
    () => (isHexColor(adminHeader[0]) && isHexColor(adminHeader[1]) ? adminHeader : DEFAULT_HEADER),
    [adminHeader],
  );

  const colors = useMemo(() => {
    const base = isDark ? darkPalette : lightPalette;
    const [r, g, bl] = channels(activeAccent.color);
    return {
      ...base,
      primary: activeAccent.color,
      primaryDark: activeAccent.dark,
      primaryLight: activeAccent.light,
      primaryGlow: 'rgba(' + r + ', ' + g + ', ' + bl + ', 0.25)',
    };
  }, [isDark, activeAccent]);

  // These two must keep one identity for the life of the app: RestaurantContext lists setThemeMode in the
  // dependencies of its full reload, so a new function on every theme change re-ran every API call.
  const toggleTheme = useCallback(() => setModePref(m => {
    const dark = m === 'system' ? systemRef.current === 'dark' : m === 'dark';
    return dark ? 'light' : 'dark';
  }), []);
  const setThemeMode = useCallback(mode => setModePref(mode), []);

  const value = useMemo(() => ({
    isDark,
    mode: isDark ? 'dark' : 'light',
    modePref,
    toggleTheme,
    setThemeMode,
    setFollowSystem,
    accent: activeAccent,
    setBrandColor,
    setAdminHeader,
    headerGradient,
    colors,
  }), [isDark, modePref, toggleTheme, setThemeMode, activeAccent, headerGradient, colors]); // setFollowSystem is a state setter: stable

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};

export const useTheme = () => {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    return {
      isDark: false,
      mode: 'light',
      modePref: 'light',
      toggleTheme: () => {},
      setThemeMode: () => {},
      setFollowSystem: () => {},
      accent: ACCENT_PRESETS[0],
      setBrandColor: () => {},
      setAdminHeader: () => {},
      headerGradient: DEFAULT_HEADER,
      colors: {
        ...lightPalette,
        primary: ACCENT_PRESETS[0].color,
        primaryDark: ACCENT_PRESETS[0].dark,
        primaryLight: ACCENT_PRESETS[0].light,
        primaryGlow: 'rgba(15, 143, 125, 0.25)',
      },
    };
  }
  return ctx;
};
