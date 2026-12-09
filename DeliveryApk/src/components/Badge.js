import React from 'react';
import { View } from 'react-native';
import { radius, space, useTheme, verticalColor } from '../theme';
import AppText from './AppText';

/** A small pill. `tone`: 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'food' | 'qc' | 'taxi' | 'parcel'. */
export default function Badge({ label, tone = 'neutral', icon: Icon, style }) {
  const { colors } = useTheme();
  const t = tone === 'food' || tone === 'qc' || tone === 'taxi' || tone === 'parcel'
    ? verticalColor(colors, tone)
    : tone === 'neutral' ? { fg: colors.textSecondary, bg: colors.borderLight } : { fg: colors[tone], bg: colors[`${tone}Light`] };
  return (
    <View style={[{ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', backgroundColor: t.bg, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: space.xs + 1 }, style]}>
      {Icon ? <Icon size={12} color={t.fg} strokeWidth={2.5} style={{ marginRight: space.xs }} /> : null}
      <AppText variant="caption" color={t.fg}>{String(label).toUpperCase()}</AppText>
    </View>
  );
}
