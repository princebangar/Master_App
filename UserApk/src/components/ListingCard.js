import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Heart, Star, Clock } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';
import Press from './Pressable';
import NetImage from './NetImage';
export default function ListingCard({ item, width = 160, onPress }) {
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  return (
    <Press onPress={onPress} style={[s.card, { width }]}>
      <View>
        <NetImage uri={item.image} style={s.img} />
        {item.badge && (
          <View
            style={[
              s.badge,
              item.badge.includes('OFF') && { backgroundColor: colors.danger },
            ]}
          >
            <Text style={s.badgeText}>{item.badge}</Text>
          </View>
        )}
        <View style={s.heart}>
          <Heart size={14} color={colors.muted} />
        </View>
      </View>
      <View style={{ padding: 10 }}>
        <Text style={s.name} numberOfLines={1}>
          {item.name}
        </Text>
        <Text style={s.tags} numberOfLines={1}>
          {item.tags}
        </Text>
        <View style={s.meta}>
          <Star size={12} color={colors.gold} fill={colors.gold} />
          <Text style={s.metaText}>
            {item.rating} ({item.count})
          </Text>
          <Clock size={12} color={colors.muted} style={{ marginLeft: 6 }} />
          <Text style={s.metaText} numberOfLines={1}>
            {item.time}
          </Text>
        </View>
      </View>
    </Press>
  );
}
const makeStyles = colors => StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    overflow: 'hidden',
    ...shadow,
  },
  img: { width: '100%', height: 90 },
  badge: {
    position: 'absolute',
    left: 6,
    top: 6,
    backgroundColor: colors.gold,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  badgeText: { color: colors.onPrimary, fontSize: 9, fontWeight: '600' },
  heart: {
    position: 'absolute',
    right: 6,
    top: 6,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  name: { fontSize: 13, fontWeight: '600', color: colors.text },
  tags: { fontSize: 10, color: colors.muted, marginTop: 2 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 6 },
  metaText: { fontSize: 10, color: colors.muted, flexShrink: 1 },
});
