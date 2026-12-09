import React, { useMemo } from 'react';
import { Calendar, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Clock, Eye, EyeOff, Info, Keyboard, Pencil, X } from 'lucide-react-native';
import { MD3DarkTheme, MD3LightTheme, PaperProvider, configureFonts } from 'react-native-paper';
import { en, registerTranslation } from 'react-native-paper-dates';
import { useTheme } from './index';
import { fontFamily } from './typography';

registerTranslation('en', en);

// Paper draws its built-in icons (the chip check, the date picker arrows, the show-password eye) by Material icon NAME, which needs a font linked
// into the native app. The app already draws every icon with lucide, so the few names Paper asks for are mapped to it instead.
const ICONS = {
  check: Check, close: X, calendar: Calendar, 'calendar-blank': Calendar, 'chevron-left': ChevronLeft, 'chevron-right': ChevronRight,
  'menu-down': ChevronDown, 'menu-up': ChevronUp, 'pencil-outline': Pencil, pencil: Pencil, keyboard: Keyboard, 'keyboard-outline': Keyboard,
  'clock-outline': Clock, eye: Eye, 'eye-off': EyeOff, information: Info,
};
const renderIcon = ({ name, color, size }) => {
  const Icon = ICONS[name] || Info;
  return <Icon color={color} size={size} />;
};

/**
 * The Material 3 theme every form control is drawn with (react-native-paper). It is built from the app's own palette, so the
 * admin's accent colour and the light / dark choice reach the Material controls too; nothing is coloured twice.
 */
export function usePaperTheme() {
  const { colors, isDark } = useTheme();
  return useMemo(() => {
    const base = isDark ? MD3DarkTheme : MD3LightTheme;
    return {
      ...base,
      roundness: 12,
      fonts: configureFonts({ config: { fontFamily } }),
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
        surfaceVariant: colors.surfaceLight,
        onSurfaceVariant: colors.textSecondary,
        surfaceDisabled: colors.surfaceLight,
        onSurfaceDisabled: colors.textMuted,
        outline: colors.cardBorder,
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
