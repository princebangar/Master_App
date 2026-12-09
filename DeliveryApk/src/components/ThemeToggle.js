import React from 'react';
import { Moon, Sun } from 'lucide-react-native';
import { useTheme } from '../theme';
import Pressable from './Pressable';

/** Light / dark switch for the top bar. `onBrand` = sits on the coloured gradient (white icon on a translucent disc). */
export default function ThemeToggle({ onBrand = true, style }) {
  const { colors, isDark, toggleTheme } = useTheme();
  const Icon = isDark ? Sun : Moon;
  return (
    <Pressable
      accessibilityLabel={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
      onPress={toggleTheme}
      style={[{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: onBrand ? 'rgba(255,255,255,0.18)' : colors.borderLight }, style]}
    >
      <Icon size={20} color={onBrand ? '#FFFFFF' : colors.text} />
    </Pressable>
  );
}
