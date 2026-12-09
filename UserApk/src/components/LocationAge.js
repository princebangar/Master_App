import React, { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { useTheme } from '../theme';
import { locationAge } from '../utils/locationAge';

/** "Live location" / "Location updated 20 sec ago" / a warning when it is old. `at`: when the position was taken (ms). */
export default function LocationAge({ at, style }) {
  const { colors } = useTheme();
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick(x => x + 1), 5000);
    return () => clearInterval(t);
  }, []);
  const { text, old } = locationAge(at);
  if (!text) return null;
  return (
    <Text style={[{ fontSize: 12, textAlign: 'center', marginTop: 8, color: old ? colors.danger : colors.textSecondary }, style]} accessibilityLiveRegion="polite">
      {text}
    </Text>
  );
}
