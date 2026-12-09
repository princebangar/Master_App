import React, { useMemo } from 'react';
import { Calendar, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Clock, Eye, EyeOff, Info, X } from 'lucide-react-native';
import { MD3DarkTheme, MD3LightTheme, PaperProvider } from 'react-native-paper';
import { useTheme } from './ThemeContext';

// Paper draws its few built-in icons (clear, show-password eye, check) by Material icon NAME, which needs a font linked into the native app.
// The app draws every icon with lucide already, so the handful of names Paper asks for are mapped to it instead (no font, no native change).
const ICONS = {
  check: Check, close: X, 'close-circle': X, calendar: Calendar, 'chevron-left': ChevronLeft, 'chevron-right': ChevronRight,
  'menu-down': ChevronDown, 'menu-up': ChevronUp, 'clock-outline': Clock, eye: Eye, 'eye-off': EyeOff, information: Info,
};
const renderIcon = ({ name, color, size }) => {
  const Icon = ICONS[name] || Info;
  return <Icon color={color} size={size} />;
};

/** The Material 3 theme the form fields are drawn with. Built from the app's own palette, so light / dark and the accent colour reach them. */
export function usePaperTheme() {
  const { colors, isDark } = useTheme();
  return useMemo(() => {
    const base = isDark ? MD3DarkTheme : MD3LightTheme;
    return {
      ...base,
      roundness: 12,
      colors: {
        ...base.colors,
        primary: colors.primary,
        onPrimary: '#FFFFFF',
        primaryContainer: colors.primaryLight,
        onPrimaryContainer: colors.primary,
        background: colors.bg,
        onBackground: colors.text,
        surface: colors.cardBg || colors.surface,
        onSurface: colors.text,
        surfaceVariant: colors.chipBg || colors.borderLight,
        onSurfaceVariant: colors.textSecondary,
        outline: colors.border,
        outlineVariant: colors.borderLight,
        error: colors.danger,
        errorContainer: colors.dangerLight,
      },
    };
  }, [colors, isDark]);
}

export function PaperThemeProvider({ children }) {
  return (
    <PaperProvider theme={usePaperTheme()} settings={{ icon: renderIcon }}>
      {children}
    </PaperProvider>
  );
}
