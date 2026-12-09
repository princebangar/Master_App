import React, { useMemo } from 'react';
import { Check, ChevronDown, ChevronUp, Eye, EyeOff, Info, X } from 'lucide-react-native';
import { MD3DarkTheme, MD3LightTheme, PaperProvider } from 'react-native-paper';
import { useTheme } from './index';

// Paper draws a few built-in icons (clear, check, show-password eye) by Material icon NAME, which needs a font linked into the
// native app. The app draws every icon with lucide, so the few names Paper asks for are mapped to it instead (no native font).
const ICONS = { check: Check, close: X, 'menu-down': ChevronDown, 'menu-up': ChevronUp, eye: Eye, 'eye-off': EyeOff, information: Info };
const renderIcon = ({ name, color, size }) => {
  const Icon = ICONS[name] || Info;
  return <Icon color={color} size={size} />;
};

/**
 * The Material 3 theme every form control is drawn with (react-native-paper), same as the partner app. Built from the app's own
 * palette, so the admin's accent colour and the rider's light / dark choice reach the Material controls too.
 */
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
        secondaryContainer: colors.primaryLight,
        onSecondaryContainer: colors.primary,
        background: colors.bg,
        onBackground: colors.text,
        surface: colors.cardBg,
        onSurface: colors.text,
        surfaceVariant: colors.borderLight,
        onSurfaceVariant: colors.textSecondary,
        surfaceDisabled: colors.borderLight,
        onSurfaceDisabled: colors.textMuted,
        outline: colors.border,
        outlineVariant: colors.borderLight,
        error: colors.danger,
        errorContainer: colors.dangerLight,
        elevation: { ...base.colors.elevation, level0: 'transparent', level1: colors.cardBg, level2: colors.cardBg, level3: colors.cardBg },
        backdrop: 'rgba(0,0,0,0.45)',
      },
    };
  }, [colors, isDark]);
}

export function PaperThemeProvider({ children }) {
  return <PaperProvider theme={usePaperTheme()} settings={{ icon: renderIcon }}>{children}</PaperProvider>;
}
