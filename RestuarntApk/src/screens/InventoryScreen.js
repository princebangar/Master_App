import React, { useMemo, useState } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import AppText from '../components/AppText';
import Svg, { Path } from 'react-native-svg';
import { useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import CategoriesPanel from '../components/CategoriesPanel';
import AddonsPanel from '../components/AddonsPanel';
import ItemsPanel from '../components/ItemsPanel';
import StockPanel from '../components/StockPanel';
import { useVocab } from '../utils/vertical';
import { inventoryNav, useInventoryNav } from '../utils/inventoryNav';
import { fs, fw } from '../theme/typography';

/** A pill with the choices side by side; the chosen one is solid deep green. */
function Segment({ options, value, onChange, deep }) {
  const { colors, isDark } = useTheme();
  return (
    <View style={[styles.segment, { backgroundColor: colors.surfaceLight }, isDark && { borderColor: colors.cardBorder }]}>
      {options.map(([k, label]) => (
        <TouchableOpacity key={k} style={[styles.segBtn, value === k && { backgroundColor: deep }]} onPress={() => onChange(k)} activeOpacity={0.85} accessibilityRole="tab" accessibilityState={{ selected: value === k }}>
          <AppText style={[styles.segText, { color: colors.textSecondary }, value === k && styles.segTextOn]}>{label}</AppText>
        </TouchableOpacity>
      ))}
    </View>
  );
}

/**
 * Inventory: Categories (a grid), Items and Add-ons. Opening a category shows only its items, with the category's name in the top bar
 * and the back arrow there closing it. A store (quick commerce) keeps its own stock list under Products.
 */
export default function InventoryScreen() {
  const { colors, headerGradient } = useTheme();
  const deep = headerGradient?.[0] || '#0B5D3B';
  const { loaded, loadStatus } = useRestaurant();
  const { isQc } = useVocab();
  const { category } = useInventoryNav();
  const [tab, setTab] = useState('categories'); // categories | items | addons
  const [inCategory, setInCategory] = useState('items'); // items | addons, while a category is open
  const isLoading = loadStatus === 'loading' || !loaded.menu;
  const bg = useMemo(() => ({ backgroundColor: colors.bg }), [colors.bg]);

  const open = c => { setInCategory('items'); inventoryNav.open({ id: c.id, name: c.name }); };

  return (
    <View style={[styles.container, bg]}>
      {/* A soft green wave behind the lower part of every Inventory view. */}
      <Svg style={styles.wave} viewBox="0 0 100 40" preserveAspectRatio="none" pointerEvents="none">
        <Path d="M0,18 C22,6 44,26 70,14 C84,8 94,6 100,8 L100,40 L0,40 Z" fill="rgba(18,128,90,0.07)" />
        <Path d="M0,26 C26,14 50,34 78,22 C90,17 96,16 100,17" stroke="rgba(18,128,90,0.14)" strokeWidth="0.5" fill="none" />
      </Svg>

      {category ? (
        <>
          <Segment deep={deep} value={inCategory} onChange={setInCategory} options={[['items', 'Items'], ['addons', 'Add-ons']]} />
          {inCategory === 'items' ? <ItemsPanel loading={isLoading} categoryId={category.id} /> : <AddonsPanel loading={isLoading} />}
        </>
      ) : (
        <>
          <Segment
            deep={deep}
            value={tab}
            onChange={setTab}
            options={isQc ? [['categories', 'Categories'], ['items', 'Products']] : [['categories', 'Categories'], ['items', 'Items'], ['addons', 'Add-ons']]}
          />
          {tab === 'categories' ? (
            <CategoriesPanel loading={isLoading} onOpen={isQc ? undefined : open} />
          ) : isQc ? (
            <StockPanel loading={isLoading} />
          ) : tab === 'addons' ? (
            <AddonsPanel loading={isLoading} />
          ) : (
            <ItemsPanel loading={isLoading} />
          )}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, paddingHorizontal: 16, paddingTop: 14 },
  wave: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 230 },
  segment: { flexDirection: 'row', borderRadius: 22, borderWidth: 1, borderColor: '#DCEBE3', padding: 3, marginBottom: 12 },
  segBtn: { flex: 1, minHeight: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 19 },
  segText: { fontSize: fs.body, fontWeight: fw.semibold },
  segTextOn: { color: '#FFFFFF', fontWeight: fw.bold },
});
