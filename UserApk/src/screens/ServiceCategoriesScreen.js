import React, { useMemo, useState } from 'react';
import { View, Text, ScrollView, StyleSheet } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Search, Wrench } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';
import { ScreenHeader, SearchBox } from '../components/Common';
import Press from '../components/Pressable';
import NetImage from '../components/NetImage';
import { EmptyState, ErrorState, Skeleton } from '../components/Kit';
import { useAsync } from '../hooks/useAsync';
import { useDeliveryPoint } from '../hooks/useDeliveryPoint';
import { listCatalog } from '../api/services';

const keyOf = point => (point ? `${point.lat.toFixed(3)},${point.lng.toFixed(3)}` : 'none');

/**
 * All service categories (30 seeded categories) displayed 4 per row with square image tiles and names beneath.
 */
export default function ServiceCategoriesScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const sv = colors.verticals.services;
  const nav = useNavigation();
  const insets = useSafeAreaInsets();
  const where = useDeliveryPoint(true);
  const [q, setQ] = useState('');
  const ready = !!where.point || where.status !== 'detecting';
  const pkey = keyOf(where.point);
  const catalog = useAsync(`services:catalog:${pkey}::`, () => listCatalog({ at: where.point }), { enabled: ready });
  const categories = useMemo(() => catalog.data?.categories || [], [catalog.data]);

  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    if (!term) return categories;
    return categories.filter(c => (c.name || '').toLowerCase().includes(term));
  }, [categories, q]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title="All Service Categories" />
      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 14, paddingBottom: 32 + insets.bottom }}
      >
        <SearchBox placeholder="Search categories" value={q} onChangeText={setQ} />

        {!ready || (catalog.loading && !catalog.data) ? (
          <View style={s.grid}>
            {Array.from({ length: 12 }, (_, i) => (
              <View key={i} style={s.cell}>
                <Skeleton height={84} rounded={radius.md} />
                <Skeleton height={12} width="80%" rounded={4} style={{ marginTop: 6, alignSelf: 'center' }} />
              </View>
            ))}
          </View>
        ) : catalog.error && !catalog.data ? (
          <ErrorState title="Could not load categories" body={catalog.error} onAction={catalog.reload} />
        ) : !shown.length ? (
          <EmptyState icon={q ? Search : Wrench} title={q ? 'No matching categories' : 'No categories yet'} body={q ? 'Try another keyword.' : 'Categories will appear here soon.'} />
        ) : (
          <View style={s.grid}>
            {shown.map(c => (
              <View key={c.id} style={s.cell}>
                <Press
                  feel
                  onPress={() => nav.navigate('Services', { categoryId: c.id, categoryName: c.name })}
                  accessibilityRole="button"
                  accessibilityLabel={c.name}
                  style={s.tile}
                >
                  <View style={s.imgBox}>
                    {c.image ? (
                      <NetImage uri={c.image} style={s.img} />
                    ) : (
                      <View style={[s.img, s.fallback, { backgroundColor: sv.tint }]}>
                        <Wrench size={24} color={sv.ink} />
                      </View>
                    )}
                  </View>
                  <Text style={s.name} numberOfLines={2}>{c.name}</Text>
                </Press>
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    grid: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -5, marginTop: 14 },
    cell: { width: '25%', paddingHorizontal: 5, marginBottom: 14 },
    tile: { alignItems: 'center' },
    imgBox: {
      width: '100%',
      aspectRatio: 1,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.cardBg,
      overflow: 'hidden',
      ...shadow,
    },
    img: { width: '100%', height: '100%' },
    fallback: { alignItems: 'center', justifyContent: 'center' },
    name: {
      fontSize: 11.5,
      lineHeight: 15,
      fontWeight: '600',
      color: colors.text,
      textAlign: 'center',
      marginTop: 6,
    },
  });
