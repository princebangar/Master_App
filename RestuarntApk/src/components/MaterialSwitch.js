import React from 'react';
import { Switch as PaperSwitch } from 'react-native-paper';

/**
 * The Material 3 switch, a drop-in for React Native's `Switch` (same `value`, `onValueChange`, `disabled`, `accessibilityLabel`).
 * Its colours come from the Material theme; the old `trackColor` / `thumbColor` props are accepted and ignored so every switch matches.
 */
export default function MaterialSwitch({ value, onValueChange, disabled, accessibilityLabel, testID, style }) {
  return (
    <PaperSwitch
      value={!!value}
      onValueChange={onValueChange}
      disabled={disabled}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="switch"
      testID={testID}
      style={style}
    />
  );
}
