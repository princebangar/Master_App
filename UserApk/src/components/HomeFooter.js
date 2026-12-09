import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useTheme, useVertical } from '../theme';
import { useAppConfig } from '../navigation/AppConfigContext';

/**
 * The closing line at the very end of the Food, Dailyneeds and Rides home pages: the brand name in large, faint letters (a watermark), a short
 * accent bar in the service's colour, and a tagline. The words come from the admin (Master > Platform settings > Customer app > Home
 * page footer); with nothing set the built-in words show, and the admin can switch the footer off.
 */
export default function HomeFooter({ service }) {
  const { colors } = useTheme();
  const v = useVertical(service);
  const { footer } = useAppConfig();
  if (!footer || footer.enabled === false) return null;
  const tagline =
    service === 'grocery'
      ? footer.dailyneeds
      : service === 'taxi'
      ? footer.rides
      : service === 'services'
      ? footer.services || 'Verified home professionals at your doorstep.'
      : footer.food;
  if (!footer.brand && !tagline) return null;
  return (
    <View style={styles.wrap} accessible accessibilityLabel={[footer.brand, tagline].filter(Boolean).join('. ')}>
      {footer.brand ? (
        <Text style={[styles.brand, { color: colors.text }]} numberOfLines={1} adjustsFontSizeToFit>
          {footer.brand}
        </Text>
      ) : null}
      <View style={[styles.bar, { backgroundColor: v.color }]} />
      {tagline ? <Text style={[styles.tagline, { color: colors.textSecondary }]}>{tagline}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', paddingHorizontal: 24, paddingTop: 44, paddingBottom: 20 },
  brand: { fontSize: 46, fontWeight: '700', letterSpacing: -1.5, opacity: 0.13 },
  bar: { width: 28, height: 3, borderRadius: 2, marginTop: 6, opacity: 0.85 },
  tagline: { marginTop: 12, fontSize: 13, fontWeight: '500', textAlign: 'center', lineHeight: 19 },
});
