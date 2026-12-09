import React, { useState, useMemo } from 'react';
import AddFab from '../components/AddFab';
import { View, StyleSheet, ScrollView, TouchableOpacity, Modal } from 'react-native';
import Switch from '../components/MaterialSwitch';
import AppText, { AppTextInput } from '../components/AppText';
import {
  UtensilsCrossed,
  Search,
  Star,
  Check,
  X,
  ChevronDown,
} from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRestaurant } from '../context/RestaurantContext';
import { Skeleton, SkeletonScreen } from '../components/Skeleton';
import DishSheet from '../components/DishSheet';
import { fs, lh, fw } from '../theme/typography';

export default function MenusScreen() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { categories, menuItems, loaded, loadStatus, toggleItemStock } = useRestaurant();
  const isLoading = loadStatus === 'loading' || !loaded.menu;
  const [selectedCatId, setSelectedCatId] = useState('all');
  const [search, setSearch] = useState('');
  const [modalVisible, setModalVisible] = useState(false);

  const dishes = useMemo(() => menuItems.filter((it) => it.isCombo !== true), [menuItems]); // combos have their own screen
  const filteredItems = dishes.filter((it) => {
    const matchesCat = selectedCatId === 'all' || it.categoryId === selectedCatId;
    const matchesSearch = it.name.toLowerCase().includes(search.toLowerCase());
    return matchesCat && matchesSearch;
  });

  return (
    <View style={styles.container}>
      {/* Search & Add Bar */}
      <View style={styles.topBar}>
        <View style={styles.searchBox}>
          <Search color={colors.textSecondary} size={18} />
          <AppTextInput
            style={styles.searchInput}
            placeholder="Search menu dish or add-on..."
            placeholderTextColor={colors.textMuted}
            value={search}
            onChangeText={setSearch}
          />
        </View>
      </View>

      {/* Category Pills */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.catScroll}
        contentContainerStyle={styles.catContent}
      >
        {isLoading && [60, 88, 74, 96].map((w, i) => (
          <Skeleton key={i} width={w} height={29} radius={radius.pill} />
        ))}
        {!isLoading && (
          <TouchableOpacity
            style={[styles.catPill, selectedCatId === 'all' && styles.catPillActive]}
            onPress={() => setSelectedCatId('all')}
          >
            <AppText style={[styles.catPillText, selectedCatId === 'all' && styles.catPillTextActive]}>
              All ({dishes.length})
            </AppText>
          </TouchableOpacity>
        )}
        {!isLoading && categories.map((cat) => {
          const isSelected = selectedCatId === cat.id;
          return (
            <TouchableOpacity
              key={cat.id}
              style={[styles.catPill, isSelected && styles.catPillActive]}
              onPress={() => setSelectedCatId(cat.id)}
            >
              <AppText style={[styles.catPillText, isSelected && styles.catPillTextActive]}>
                {cat.name} ({cat.itemCount})
              </AppText>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      {/* Menu List */}
      <ScrollView style={styles.list} showsVerticalScrollIndicator={false}>
        {isLoading ? (
          <SkeletonScreen label="Loading menu">
            {[0, 1, 2, 3].map((n) => (
              <View key={n} style={styles.menuCard}>
                <View style={styles.itemHeader}>
                  <View style={{ flex: 1, paddingRight: 10 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Skeleton width={14} height={14} radius={3} />
                      <Skeleton width={n % 2 ? 110 : 150} height={13} radius={4} />
                    </View>
                    <View style={styles.ratingRow}>
                      <Skeleton width={12} height={12} radius={6} />
                      <Skeleton width={90} height={11} radius={4} />
                      <Skeleton width={60} height={15} radius={4} style={{ marginLeft: 6 }} />
                    </View>
                    <Skeleton height={11} radius={4} style={{ marginTop: 6 }} />
                    <Skeleton width="70%" height={11} radius={4} style={{ marginTop: 2 }} />
                    <View style={styles.priceRow}>
                      <Skeleton width={46} height={15} radius={4} />
                    </View>
                  </View>
                  <View style={styles.stockColumn}>
                    <Skeleton width={56} height={11} radius={4} style={{ marginBottom: 2 }} />
                    <Skeleton width={52} height={32} radius={16} />
                  </View>
                </View>
              </View>
            ))}
          </SkeletonScreen>
        ) : filteredItems.map((item) => (
          <View key={item.id} style={styles.menuCard}>
            <View style={styles.itemHeader}>
              <View style={{ flex: 1, paddingRight: 10 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <View
                    style={[
                      styles.vegTag,
                      { borderColor: item.isVeg ? colors.success : colors.danger },
                    ]}
                  >
                    <View
                      style={[
                        styles.vegDot,
                        { backgroundColor: item.isVeg ? colors.success : colors.danger },
                      ]}
                    />
                  </View>
                  <AppText style={styles.itemName}>{item.name}</AppText>
                </View>

                <View style={styles.ratingRow}>
                  <Star color={colors.warning} size={12} fill={colors.warning} />
                  <AppText style={styles.ratingScore}>{item.rating}</AppText>
                  <AppText style={styles.ordersText}>({item.ordersCount}+ ordered)</AppText>
                  <AppText style={styles.categoryBadge}>{item.categoryName}</AppText>
                </View>

                <AppText style={styles.itemDesc} numberOfLines={2}>
                  {item.description}
                </AppText>

                <View style={styles.priceRow}>
                  <AppText style={styles.priceCurrent}>₹{item.discountPrice || item.price}</AppText>
                  {item.discountPrice && item.discountPrice < item.price && (
                    <AppText style={styles.priceOriginal}>₹{item.price}</AppText>
                  )}
                </View>
              </View>

              {/* Stock Toggle Switch */}
              <View style={styles.stockColumn}>
                <AppText
                  style={[
                    styles.stockStatusText,
                    item.inStock ? { color: colors.success } : { color: colors.danger },
                  ]}
                >
                  {item.inStock ? 'Available' : 'Out of stock'}
                </AppText>
                <Switch
                  value={item.inStock}
                  onValueChange={() => toggleItemStock(item.id)}
                  trackColor={{ false: colors.cardBorder, true: colors.successLight }}
                  thumbColor={item.inStock ? colors.success : colors.textMuted}
                />
              </View>
            </View>

            {/* Variants Preview if any */}
            {item.variants && item.variants.length > 0 && (
              <View style={styles.variantsBox}>
                <AppText style={styles.variantsTitle}>Sizes & variants:</AppText>
                <View style={styles.variantChips}>
                  {item.variants.map((v, i) => (
                    <View key={i} style={styles.variantChip}>
                      <AppText style={styles.variantChipText}>
                        {v.name} • ₹{v.price}
                      </AppText>
                    </View>
                  ))}
                </View>
              </View>
            )}

            {/* Addons Preview */}
            {item.addOns && item.addOns.length > 0 && (
              <View style={styles.addOnsBox}>
                <AppText style={styles.addOnsTitle}>Add-ons: {item.addOns.join(', ')}</AppText>
              </View>
            )}
          </View>
        ))}
        <View style={{ height: 60 }} />
      </ScrollView>

      <AddFab onPress={() => setModalVisible(true)} label="Add item" />

      <DishSheet visible={modalVisible} onClose={() => setModalVisible(false)} defaultCategoryId={selectedCatId === 'all' ? '' : selectedCatId} />
    </View>
  );
}

const createStyles = colors => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  topBar: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 8,
    gap: 10,
  },
  searchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    height: 44,
    borderWidth: 1,
    borderColor: colors.cardBorder,
  },
  searchInput: {
    flex: 1,
    color: colors.text,
    marginLeft: 10,
    fontSize: fs.meta,
  },
  addDishBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.primary,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    height: 44,
    gap: 6,
  },
  addDishText: {
    color: colors.white,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  catScroll: {
    maxHeight: 44,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  catContent: {
    paddingHorizontal: 16,
    gap: 8,
    alignItems: 'center',
  },
  catPill: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.cardBorder,
  },
  catPillActive: {
    backgroundColor: colors.primaryLight,
    borderColor: colors.primary,
  },
  catPillText: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  catPillTextActive: {
    color: colors.primary,
    fontWeight: fw.bold,
  },
  list: {
    flex: 1,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  menuCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginBottom: 12,
  },
  itemHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  vegTag: {
    width: 14,
    height: 14,
    borderWidth: 1.5,
    borderRadius: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  vegDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  itemName: {
    color: colors.text,
    fontSize: fs.label,
    fontWeight: fw.semibold,
  },
  ratingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 4,
    gap: 4,
  },
  ratingScore: {
    color: colors.warning,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  ordersText: {
    color: colors.textMuted,
    fontSize: fs.meta,
  },
  categoryBadge: {
    color: colors.primary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    backgroundColor: colors.primaryLight,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 4,
    marginLeft: 6,
  },
  itemDesc: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    marginTop: 6,
    lineHeight: lh.meta,
  },
  priceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 8,
  },
  priceCurrent: {
    color: colors.text,
    fontSize: fs.secondary,
    fontWeight: fw.semibold,
  },
  priceOriginal: {
    color: colors.textMuted,
    fontSize: fs.meta,
    textDecorationLine: 'line-through',
  },
  stockColumn: {
    alignItems: 'flex-end',
  },
  stockStatusText: {
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    marginBottom: 2,
  },
  variantsBox: {
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: colors.borderLight,
  },
  variantsTitle: {
    color: colors.textMuted,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    letterSpacing: 0.5,
  },
  variantChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 6,
  },
  variantChip: {
    backgroundColor: colors.cardBg,
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderRadius: radius.xs,
    borderWidth: 1,
    borderColor: colors.cardBorder,
  },
  variantChipText: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  addOnsBox: {
    marginTop: 6,
  },
  addOnsTitle: {
    color: colors.textMuted,
    fontSize: fs.meta,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
    justifyContent: 'flex-end',
  },
  modalContent: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    padding: 20,
    maxHeight: '85%',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  modalTitle: {
    color: colors.text,
    fontSize: fs.cardTitle,
    fontWeight: fw.semibold,
  },
  inputLabel: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    marginTop: 10,
    marginBottom: 6,
  },
  modalInput: {
    backgroundColor: colors.cardBg,
    borderRadius: radius.sm,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.text,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    fontSize: fs.meta,
  },
  catSelectorRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  miniCatBtn: {
    backgroundColor: colors.cardBg,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.cardBorder,
  },
  miniCatBtnActive: {
    borderColor: colors.primary,
    backgroundColor: colors.primaryLight,
  },
  miniCatText: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  miniCatTextActive: {
    color: colors.primary,
    fontWeight: fw.semibold,
  },
  vegToggleRow: {
    flexDirection: 'row',
    gap: 10,
  },
  vegChoiceBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: radius.sm,
    backgroundColor: colors.cardBg,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    alignItems: 'center',
  },
  vegChoiceBtnActive: {
    borderColor: colors.success,
    backgroundColor: colors.successLight,
  },
  nonVegChoiceBtnActive: {
    borderColor: colors.danger,
    backgroundColor: colors.dangerLight,
  },
  vegChoiceText: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  submitDishBtn: {
    backgroundColor: colors.primary,
    borderRadius: radius.sm,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 20,
    marginBottom: 20,
  },
  submitDishText: {
    color: colors.white,
    fontSize: fs.label,
    fontWeight: fw.semibold,
  },
});

