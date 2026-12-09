import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

export const DRIVER_ACCENT_PRESETS = [
  { id: 'green', name: 'Partner Emerald', color: '#059669', dark: '#047857', light: '#ECFDF5' },
  { id: 'orange', name: 'Express Amber', color: '#FF6B00', dark: '#E05500', light: '#FFF4EC' },
  { id: 'gold', name: 'Taxi Gold', color: '#D97706', dark: '#B45309', light: '#FEF3C7' },
  { id: 'blue', name: 'Fleet Sapphire', color: '#2563EB', dark: '#1D4ED8', light: '#EFF6FF' },
  { id: 'purple', name: 'Luxe Purple', color: '#7C3AED', dark: '#6D28D9', light: '#F5F3FF' },
];

export const driverLightPalette = {
  bg: '#F8FAFC',
  surface: '#FFFFFF',
  cardBg: '#FFFFFF',
  cardBorder: '#E2E8F0',
  border: '#E2E8F0',
  borderLight: '#F1F5F9',
  text: '#0F172A',
  textSecondary: '#475569',
  textMuted: '#94A3B8',
  white: '#FFFFFF',
  black: '#000000',
  food: '#FF6B00',
  foodLight: '#FFF4EC',
  taxi: '#D97706',
  taxiLight: '#FEF3C7',
  taxiAccent: '#F59E0B',
  grocery: '#059669',
  groceryLight: '#ECFDF5',
  qc: '#7C3AED',
  qcLight: '#F3EEFF',
  ink: '#0B1220',
  success: '#10B981',
  successLight: '#D1FAE5',
  warning: '#F59E0B',
  warningLight: '#FEF3C7',
  danger: '#EF4444',
  dangerLight: '#FEE2E2',
  info: '#2563EB',
  infoLight: '#DBEAFE',
};

export const driverDarkPalette = {
  bg: '#0A0D14',
  surface: '#111827',
  cardBg: '#161F30',
  cardBorder: '#243048',
  border: '#243048',
  borderLight: '#1E293B',
  text: '#FFFFFF',
  textSecondary: '#94A3B8',
  textMuted: '#64748B',
  white: '#FFFFFF',
  black: '#000000',
  food: '#FF7A1A',
  foodLight: 'rgba(255, 122, 26, 0.15)',
  taxi: '#F59E0B',
  taxiLight: 'rgba(245, 158, 11, 0.15)',
  taxiAccent: '#FBBF24',
  grocery: '#10B981',
  groceryLight: 'rgba(16, 185, 129, 0.15)',
  qc: '#A78BFA',
  qcLight: 'rgba(167, 139, 250, 0.16)',
  ink: '#05080F',
  success: '#10B981',
  successLight: 'rgba(16, 185, 129, 0.2)',
  warning: '#F59E0B',
  warningLight: 'rgba(245, 158, 11, 0.2)',
  danger: '#EF4444',
  dangerLight: 'rgba(239, 68, 68, 0.2)',
  info: '#3B82F6',
  infoLight: 'rgba(59, 130, 246, 0.2)',
};

const ThemeContext = createContext();

const HEX = /^#[0-9a-fA-F]{6}$/;
const isHexColor = h => typeof h === 'string' && HEX.test(h);
const channels = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const darken = (hex, k = 0.16) => `#${channels(hex).map(c => Math.round(c * (1 - k)).toString(16).padStart(2, '0')).join('')}`;
/** An accent built from a colour the admin chose in Master settings. */
const accentFromHex = hex => ({ id: 'brand', name: 'Brand', color: hex, dark: darken(hex), light: `rgba(${channels(hex).join(', ')}, 0.14)` });

/** The top bar when the admin has set no colours. */
export const DEFAULT_HEADER = ['#064E3B', '#059669'];
const PREF_KEY = 'delivery.theme.v1';

export const ThemeProvider = ({ children }) => {
  const [isDark, setIsDark] = useState(false);
  // The rider only picks light or dark. The brand colour and top bar colours come from the admin (AppConfigContext).
  const [brandColor, setBrandColor] = useState('');
  const [adminHeader, setAdminHeader] = useState(['', '']);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(PREF_KEY);
        const saved = raw ? JSON.parse(raw) : null;
        if (saved && (saved.mode === 'dark' || saved.mode === 'light')) setIsDark(saved.mode === 'dark');
      } catch { /* default light */ }
      setLoaded(true);
    })();
  }, []);

  useEffect(() => {
    if (!loaded) return;
    AsyncStorage.setItem(PREF_KEY, JSON.stringify({ mode: isDark ? 'dark' : 'light' })).catch(() => {});
  }, [loaded, isDark]);

  const activeAccent = useMemo(() => (isHexColor(brandColor) ? accentFromHex(brandColor) : DRIVER_ACCENT_PRESETS[0]), [brandColor]);
  const headerGradient = useMemo(() => (isHexColor(adminHeader[0]) && isHexColor(adminHeader[1]) ? adminHeader : DEFAULT_HEADER), [adminHeader]);

  const colors = useMemo(() => {
    const base = isDark ? driverDarkPalette : driverLightPalette;
    const [r, g, b] = channels(activeAccent.color);
    // In the dark the pale tint (#ECFDF5...) would glare on a dark card: use a see-through tint of the accent, like the other "Light" colours there.
    const primaryLight = isDark ? `rgba(${r}, ${g}, ${b}, 0.18)` : activeAccent.light;
    // Food AND Quick Commerce both follow the brand colour the admin chose, so a QC screen is never a different (fixed violet) theme.
    // The two businesses stay apart by their labels and badges ("Food" / "Quick Commerce"), not by colour.
    return {
      ...base,
      primary: activeAccent.color,
      primaryDark: activeAccent.dark,
      primaryLight,
      primaryGlow: `rgba(${r}, ${g}, ${b}, 0.25)`,
      food: activeAccent.color,
      foodLight: primaryLight,
      // legacy keys no screen uses: follow the brand too, so no fixed orange / amber can leak in
      taxi: activeAccent.color,
      taxiLight: primaryLight,
      taxiAccent: activeAccent.color,
      grocery: activeAccent.color,
      groceryLight: primaryLight,
      qc: activeAccent.color,
      qcLight: primaryLight,
    };
  }, [isDark, activeAccent]);

  // Stable identities: screens list these in effect dependencies.
  const toggleTheme = useCallback(() => setIsDark(prev => !prev), []);
  const setThemeMode = useCallback(mode => setIsDark(mode === 'dark'), []);

  const value = useMemo(() => ({
    isDark,
    mode: isDark ? 'dark' : 'light',
    toggleTheme,
    setThemeMode,
    accent: activeAccent,
    headerGradient,
    setBrandColor,
    setAdminHeader,
    colors,
  }), [isDark, toggleTheme, setThemeMode, activeAccent, headerGradient, colors]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};

export const useTheme = () => {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    return {
      isDark: false,
      mode: 'light',
      toggleTheme: () => {},
      setThemeMode: () => {},
      accent: DRIVER_ACCENT_PRESETS[0],
      headerGradient: DEFAULT_HEADER,
      setBrandColor: () => {},
      setAdminHeader: () => {},
      colors: {
        ...driverLightPalette,
        primary: DRIVER_ACCENT_PRESETS[0].color,
        primaryDark: DRIVER_ACCENT_PRESETS[0].dark,
        primaryLight: DRIVER_ACCENT_PRESETS[0].light,
        primaryGlow: 'rgba(5, 150, 105, 0.2)',
      },
    };
  }
  return ctx;
};
