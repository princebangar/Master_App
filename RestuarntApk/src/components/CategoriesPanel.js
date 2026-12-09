import React, { useMemo, useState } from 'react';
import AddFab from './AddFab';
import { ActivityIndicator, ScrollView, StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import AppText from './AppText';
import { Lock, Pencil, Shapes, Trash2 } from 'lucide-react-native';
import { useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { Skeleton } from './Skeleton';
import CategorySheet from './CategorySheet';
import ConfirmSheet from './ConfirmSheet';
import { FilterChips, GreenSwitch, useMint, SearchBar, StatusChips, Thumb } from './InvKit';
import { useVocab } from '../utils/vertical';
import { fs, lh, fw } from '../theme/typography';

const GAP = 12;

/** Where a category stands: the admin's are always live; the owner's wait for approval first, and so does a change to a live one. */
export const categoryChips = (c, colors) => {
  const out = [];
  if (c.isGlobal) out.push({ label: 'By admin', color: colors.info, bg: colors.infoLight });
  else if (c.approvalStatus === 'pending') out.push({ label: 'Pending approval', color: colors.warning, bg: colors.warningLight });
  else if (c.approvalStatus === 'rejected') out.push({ label: 'Not approved', color: colors.danger, bg: colors.dangerLight });
  else out.push({ label: 'Approved', color: colors.success, bg: colors.successLight });
  if (c.review?.status === 'pending') out.push({ label: 'Changes in review', color: colors.warning, bg: colors.warningLight });
  if (c.review?.status === 'rejected') out.push({ label: 'Changes not approved', color: colors.danger, bg: colors.dangerLight });
  return out;
};

/** Only what needs the owner's eye: a plain "Approved" or "By admin" is the normal case and is not shown on the card. */
const noticeChips = (c, colors) => categoryChips(c, colors).filter(x => x.label !== 'Approved' && x.label !== 'By admin');

/**
 * Every category the owner can use, as a two-column grid of cards. The admin's cannot be edited or deleted; the owner's own can (an edit of an
 * approved one goes back to review while the live one keeps showing), and a new one waits for the admin. `onOpen` shows the items inside one.
 */
export default function CategoriesPanel({ loading, onOpen }) {
  const { colors, isDark } = useTheme();
  const M = useMint();
  const { width } = useWindowDimensions();
  const cardW = Math.floor((width - 32 - GAP) / 2);
  const s = useMemo(() => createStyles(cardW, isDark, colors, M), [cardW, isDark, colors, M]);
  const V = useVocab();
  const { categoryList, removeCategory, toggleCategory } = useRestaurant();
  const [sheet, setSheet] = useState({ open: false, category: null });
  const [removing, setRemoving] = useState(null);
  const [ask, setAsk] = useState(null);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all'); // all | active | inactive

  const q = query.trim().toLowerCase();
  const shown = categoryList.filter(c => (status === 'all' || (status === 'active') === !!c.isActive) && (!q || c.name.toLowerCase().includes(q)));

  const doRemove = async () => {
    const c = ask;
    setAsk(null);
    if (!c) return;
    setRemoving(c.id);
    try { await removeCategory(c.id); } finally { setRemoving(null); }
  };

  return (
    <View style={{ flex: 1 }}>
      <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 110, gap: 14 }}>
        <SearchBar value={query} onChangeText={setQuery} placeholder="Search categories..." />
        <FilterChips value={status} onChange={setStatus} items={[{ id: 'all', label: 'All' }, { id: 'active', label: 'Active' }, { id: 'inactive', label: 'Inactive' }]} />

        {loading ? (
          <View style={s.grid}>{[0, 1, 2, 3].map(i => <View key={i} style={s.card}><Skeleton height={Math.round((cardW - 20) * 0.66)} radius={14} /><Skeleton width="70%" height={14} radius={4} style={{ marginTop: 12 }} /><Skeleton width="40%" height={11} radius={4} style={{ marginTop: 8 }} /></View>)}</View>
        ) : !shown.length ? (
          <View style={s.empty}>
            <Shapes color={colors.textMuted} size={30} />
            <AppText style={[s.emptyTitle, { color: colors.text }]}>{categoryList.length ? 'No category matches' : 'No categories yet'}</AppText>
            <AppText style={[s.emptyText, { color: colors.textSecondary }]}>{categoryList.length ? 'Try another name.' : 'Add one, then put items in it.'}</AppText>
          </View>
        ) : (
          <View style={s.grid}>
            {shown.map(c => {
              const on = c.isActive !== false;
              return (
                <TouchableOpacity key={c.id} style={s.card} activeOpacity={onOpen ? 0.85 : 1} onPress={() => onOpen?.(c)} accessibilityRole={onOpen ? 'button' : undefined} accessibilityLabel={`${c.name}, ${c.itemCount} ${c.itemCount === 1 ? V.item : V.items}${on ? '' : ', turned off'}`}>
                  <View style={!on && s.dim}>
                    <Thumb uri={c.image} size={cardW - 20} height={Math.round((cardW - 20) * 0.72)} radius={14} fallback={<Shapes color={M.main} size={24} />} />
                  </View>
                  <View style={[s.state, { backgroundColor: on ? M.main : (isDark ? '#3B4651' : '#64748B') }]}>
                    <AppText style={s.stateText}>{on ? 'Active' : 'Off'}</AppText>
                  </View>
                  <AppText style={[s.name, { color: colors.text }]} numberOfLines={2}>{c.name}</AppText>
                  <AppText style={[s.sub, { color: colors.textSecondary }]}>{c.itemCount} {c.itemCount === 1 ? V.item : V.items}</AppText>
                  <StatusChips chips={noticeChips(c, colors)} />
                  {c.canEdit ? (
                    <View style={[s.foot, { borderTopColor: isDark ? colors.cardBorder : M.line }]}>
                      <GreenSwitch value={on} onValueChange={v => toggleCategory(c.id, v)} label={`${c.name} active`} />
                      <View style={s.tools}>
                        <TouchableOpacity style={[s.tool, { backgroundColor: M.soft }]} onPress={() => setSheet({ open: true, category: c })} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel={`Edit ${c.name}`}>
                          <Pencil color={M.main} size={16} strokeWidth={2.2} />
                        </TouchableOpacity>
                        <TouchableOpacity style={[s.tool, { backgroundColor: M.redSoft }]} onPress={() => setAsk(c)} disabled={removing === c.id} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel={`Delete ${c.name}`}>
                          {removing === c.id ? <ActivityIndicator color={M.red} size="small" /> : <Trash2 color={M.red} size={16} strokeWidth={2.2} />}
                        </TouchableOpacity>
                      </View>
                    </View>
                  ) : (
                    <View style={[s.foot, { borderTopColor: isDark ? colors.cardBorder : M.line }]}>
                      <View style={s.locked}>
                        <Lock color={colors.textMuted} size={13} />
                        <AppText style={[s.lockedText, { color: colors.textMuted }]}>By admin</AppText>
                      </View>
                    </View>
                  )}
                </TouchableOpacity>
              );
            })}
          </View>
        )}
      </ScrollView>

      <AddFab style={{ right: 4 }} onPress={() => setSheet({ open: true, category: null })} label="New category" />

      <CategorySheet visible={sheet.open} category={sheet.category} onClose={() => setSheet({ open: false, category: null })} />
      <ConfirmSheet
        visible={!!ask}
        danger
        title="Delete this category?"
        message={`${ask?.name || ''} will be removed. Items must be moved or deleted first.`}
        confirmLabel="Delete"
        cancelLabel="Keep it"
        onConfirm={doRemove}
        onClose={() => setAsk(null)}
      />
    </View>
  );
}

const createStyles = (cardW, isDark, colors, M) =>
  StyleSheet.create({
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: GAP },
    card: { width: cardW, padding: 10, borderRadius: 20, backgroundColor: isDark ? colors.cardBg : '#FFFFFF', borderWidth: 1, borderColor: isDark ? colors.cardBorder : M.line, shadowColor: M.deep, shadowOpacity: 0.08, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 3 },
    name: { fontSize: fs.body, fontWeight: fw.semibold, marginTop: 10, lineHeight: lh.body, minHeight: 34 },
    sub: { fontSize: fs.label, marginTop: 2 },
    dim: { opacity: 0.45 },
    state: { position: 'absolute', top: 16, left: 16, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 },
    stateText: { color: '#FFFFFF', fontSize: fs.meta, fontWeight: fw.bold },
    foot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10, paddingTop: 8, borderTopWidth: 1, minHeight: 44 },
    tools: { flexDirection: 'row', gap: 6 },
    tool: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
    locked: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 36 },
    lockedText: { fontSize: fs.label, fontWeight: fw.semibold },
    empty: { alignItems: 'center', gap: 6, paddingVertical: 40 },
    emptyTitle: { fontSize: fs.cardTitle, fontWeight: fw.semibold },
    emptyText: { fontSize: fs.label },
  });
