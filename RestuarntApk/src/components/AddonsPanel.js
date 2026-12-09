import React, { useMemo, useState } from 'react';
import AddFab from './AddFab';
import { ActivityIndicator, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import AppText from './AppText';
import { PlusCircle } from 'lucide-react-native';
import { useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { Skeleton } from './Skeleton';
import AddonSheet from './AddonSheet';
import ConfirmSheet from './ConfirmSheet';
import { DetailSheet, FilterChips, GreenSwitch, MINT, RowActions, useMint, SearchBar, StatusChips, Thumb } from './InvKit';
import { fs, lh, fw } from '../theme/typography';

/** Where an add-on stands. An approved one whose change waits (or was turned down) is still sold at its approved price. Plain "Approved" is not shown. */
const noticeOf = (a, colors) => {
  if (a.approvalStatus === 'approved') return [];
  if (a.approvalStatus === 'pending') return a.published ? [{ label: 'Changes in review', color: colors.warning, bg: colors.warningLight }] : [{ label: 'Pending approval', color: colors.warning, bg: colors.warningLight }];
  return a.published ? [{ label: 'Changes not approved', color: colors.danger, bg: colors.dangerLight }] : [{ label: 'Not approved', color: colors.danger, bg: colors.dangerLight }];
};

/** The owner's add-ons: add, change (an approved one goes back to review, still sold as approved meanwhile), delete, and on / off at once. */
export default function AddonsPanel({ loading }) {
  const { colors, isDark } = useTheme();
  const M = useMint();
  const s = useMemo(() => createStyles(isDark, colors, M), [isDark, colors, M]);
  const { addons, toggleAddon, removeAddon } = useRestaurant();
  const [sheet, setSheet] = useState({ open: false, addon: null });
  const [view, setView] = useState(null);
  const [ask, setAsk] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all'); // all | active | inactive

  const q = query.trim().toLowerCase();
  const shown = addons.filter(a => (status === 'all' || (status === 'active') === !!a.isAvailable) && (!q || a.name.toLowerCase().includes(q)));

  const doRemove = async () => {
    const a = ask;
    setAsk(null);
    if (!a) return;
    setRemoving(a.id);
    try { await removeAddon(a.id); } finally { setRemoving(null); }
  };

  const priceOf = a => (a.published ? a.published.price : a.price);

  return (
    <View style={{ flex: 1 }}>
      <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 120, gap: 14 }}>
        <SearchBar value={query} onChangeText={setQuery} placeholder="Search add-ons..." />
        <FilterChips value={status} onChange={setStatus} items={[{ id: 'all', label: 'All' }, { id: 'active', label: 'Active' }, { id: 'inactive', label: 'Inactive' }]} />

        {loading ? [0, 1, 2].map(i => (
          <View key={i} style={s.card}><Skeleton width={76} height={76} radius={14} /><View style={{ flex: 1, gap: 8 }}><Skeleton width="55%" height={14} radius={4} /><Skeleton width="75%" height={11} radius={4} /><Skeleton width="25%" height={14} radius={4} /></View></View>
        )) : !shown.length ? (
          <View style={s.empty}>
            <PlusCircle color={colors.textMuted} size={30} />
            <AppText style={[s.emptyTitle, { color: colors.text }]}>{addons.length ? 'No add-on matches' : 'No add-ons yet'}</AppText>
            <AppText style={[s.emptyText, { color: colors.textSecondary }]}>{addons.length ? 'Try another name.' : 'Extras like cheese or raita that customers can add to a dish.'}</AppText>
          </View>
        ) : shown.map(a => (
          <View key={a.id} style={s.card}>
            <Thumb uri={a.image} size={76} radius={14} fallback={<PlusCircle color={M.main} size={22} />} />
            <View style={s.body}>
              <View style={s.top}>
                <AppText style={[s.name, { color: colors.text }]} numberOfLines={2}>{a.name}</AppText>
                {a.published && <GreenSwitch value={a.isAvailable} onValueChange={v => toggleAddon(a.id, v)} label={`${a.name} ${a.isAvailable ? 'available' : 'turned off'}`} />}
              </View>
              {!!a.description && <AppText style={[s.desc, { color: colors.textSecondary }]} numberOfLines={1}>{a.description}</AppText>}
              <StatusChips chips={noticeOf(a, colors)} />
              <View style={s.bottom}>
                <AppText style={[s.price, { color: colors.text }]}>
                  {`₹${priceOf(a)}`}
                  {a.published && a.published.price !== a.price ? <AppText style={[s.newPrice, { color: colors.warning }]}>{`  → ₹${a.price}`}</AppText> : null}
                </AppText>
                {removing === a.id ? <ActivityIndicator color={colors.danger} /> : (
                  <RowActions name={a.name} onView={() => setView(a)} onEdit={() => setSheet({ open: true, addon: a })} onDelete={() => setAsk(a)} />
                )}
              </View>
              {a.approvalStatus === 'rejected' && !!a.rejectionReason && <AppText style={[s.reason, { color: colors.danger }]}>Reason: {a.rejectionReason}</AppText>}
            </View>
          </View>
        ))}
      </ScrollView>

      <AddFab style={{ right: 4 }} onPress={() => setSheet({ open: true, addon: null })} label="New add-on" />

      <AddonSheet visible={sheet.open} addon={sheet.addon} onClose={() => setSheet({ open: false, addon: null })} />
      <DetailSheet
        visible={!!view}
        title={view?.name || ''}
        image={view?.image}
        price={view ? priceOf(view) : undefined}
        description={view?.description}
        chips={view ? noticeOf(view, colors) : []}
        fallback={<PlusCircle color={M.main} size={26} />}
        rows={view ? [
          { label: 'Status', value: view.published ? (view.isAvailable ? 'Available' : 'Turned off') : 'Waiting for approval' },
          ...(view.published && view.published.price !== view.price ? [{ label: 'Price after approval', value: `₹${view.price}` }] : []),
        ] : []}
        onClose={() => setView(null)}
      />
      <ConfirmSheet
        visible={!!ask}
        danger
        title="Delete this add-on?"
        message={`${ask?.name || ''} will be removed from every item that offers it.`}
        confirmLabel="Delete"
        cancelLabel="Keep it"
        onConfirm={doRemove}
        onClose={() => setAsk(null)}
      />
    </View>
  );
}

const createStyles = (isDark, colors, M) =>
  StyleSheet.create({
    card: { flexDirection: 'row', gap: 12, padding: 12, borderRadius: 20, backgroundColor: isDark ? colors.cardBg : '#FFFFFF', borderWidth: 1, borderColor: isDark ? colors.cardBorder : M.line, shadowColor: M.deep, shadowOpacity: 0.08, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 3 },
    body: { flex: 1, minHeight: 76 },
    top: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
    name: { flex: 1, fontSize: fs.body, fontWeight: fw.semibold, lineHeight: lh.body },
    desc: { fontSize: fs.label, marginTop: 1 },
    bottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 'auto', paddingTop: 8 },
    price: { fontSize: fs.cardTitle, fontWeight: fw.semibold },
    newPrice: { fontSize: fs.label, fontWeight: fw.semibold },
    reason: { fontSize: fs.label, lineHeight: lh.label, marginTop: 5 },
    empty: { alignItems: 'center', gap: 6, paddingVertical: 40, paddingHorizontal: 24 },
    emptyTitle: { fontSize: fs.cardTitle, fontWeight: fw.semibold },
    emptyText: { fontSize: fs.label, textAlign: 'center' },
  });
