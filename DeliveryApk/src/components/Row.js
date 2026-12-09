import React from 'react';
import { View } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import { radius, space, useTheme } from '../theme';
import AppText from './AppText';
import Pressable from './Pressable';

/** A list row: icon tile, title, optional subtitle, optional right text or node, chevron when tappable. */
export default function Row({ icon: Icon, title, subtitle, value, right, onPress, tint, danger, divider = true, badge }) {
  const { colors } = useTheme();
  const fg = danger ? colors.danger : tint || colors.primary;
  const content = (
    <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 60, paddingVertical: space.sm, borderBottomWidth: divider ? 1 : 0, borderBottomColor: colors.borderLight }}>
      {Icon ? (
        <View style={{ width: 40, height: 40, borderRadius: radius.md, backgroundColor: danger ? colors.dangerLight : tint ? `${tint}22` : colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}>
          <Icon size={20} color={fg} strokeWidth={2} />
        </View>
      ) : null}
      <View style={{ flex: 1 }}>
        <AppText variant="bodyStrong" color={danger ? 'danger' : 'text'}>{title}</AppText>
        {subtitle ? <AppText variant="small" color="textSecondary" numberOfLines={2}>{subtitle}</AppText> : null}
      </View>
      {badge}
      {value ? <AppText variant="smallStrong" color="textSecondary" style={{ marginLeft: space.sm }}>{value}</AppText> : null}
      {right}
      {onPress && !right ? <ChevronRight size={20} color={colors.textMuted} style={{ marginLeft: space.xs }} /> : null}
    </View>
  );
  return onPress ? <Pressable onPress={onPress} accessibilityLabel={title} pressedOpacity={0.6}>{content}</Pressable> : content;
}
