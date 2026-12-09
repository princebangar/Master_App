import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AddFab from '../components/AddFab';
import { useVocab } from '../utils/vertical';
import { RefreshControl, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Alert } from '../components/AppAlert';
import { fs, lh, fw } from '../theme/typography';
import AppText from '../components/AppText';
import { MapPin, Pencil, Trash2 } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useToast } from '../context/ToastContext';
import { createZoneApi, deleteZoneApi, fetchZones, updateZoneApi } from '../api/restaurant';
import ZoneSheet from '../components/ZoneSheet';
import { Skeleton, SkeletonCard, SkeletonScreen } from '../components/Skeleton';

const kmLabel = n => `${Number(n)} km`;

export default function ZoneSetupScreen() {
  const { colors } = useTheme();
  const V = useVocab();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { showToast } = useToast() || {};
  const [zones, setZones] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [sheet, setSheet] = useState({ open: false, zone: null });
  const [busyId, setBusyId] = useState(null);
  const busyRef = useRef(false);
  const alive = useRef(true);

  useEffect(() => () => { alive.current = false; }, []);

  const load = useCallback(async (mode) => {
    if (mode === 'refresh') setRefreshing(true);
    try {
      const r = await fetchZones();
      if (!alive.current) return;
      setZones(r?.zones || []);
      setError('');
    } catch (e) {
      if (!alive.current) return;
      if (mode === 'refresh' && zones) showToast?.({ type: 'error', title: 'Could not refresh', message: e?.message || 'Try again.', duration: 4000 });
      else setError(e?.message || 'Could not load your zones.');
    } finally {
      if (alive.current) setRefreshing(false);
    }
  }, [showToast, zones]);

  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const retry = () => { setError(''); setZones(null); load(); };

  // Resolves to null on success, or an error message for the sheet to show.
  const submit = async body => {
    const zone = sheet.zone;
    try {
      if (zone) await updateZoneApi(zone.id, body);
      else await createZoneApi(body);
    } catch (e) {
      return e?.message || 'Could not save the zone.';
    }
    setSheet({ open: false, zone: null });
    showToast?.({
      type: 'success',
      title: zone ? 'Change sent' : 'Zone sent',
      message: `The admin will review it. Your ${V.outlets} keep working meanwhile.`,
      duration: 4000,
    });
    load('refresh');
    return null;
  };

  const confirmDelete = zone => {
    Alert.alert('Delete this zone?', `"${zone.name}" will be removed.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          if (busyRef.current) return;
          busyRef.current = true;
          setBusyId(zone.id);
          try {
            await deleteZoneApi(zone.id);
            showToast?.({ type: 'success', title: 'Zone deleted', message: zone.name, duration: 3000 });
            await load('refresh');
          } catch (e) {
            showToast?.({ type: 'error', title: 'Could not delete', message: e?.message || 'Try again.', duration: 5000 });
          } finally {
            busyRef.current = false;
            if (alive.current) setBusyId(null);
          }
        },
      },
    ]);
  };

  const chipsFor = z => {
    const out = [];
    if (!z.isMine) out.push({ k: 'admin', label: 'By admin', tone: 'info' });
    if (z.approvalStatus === 'approved') out.push({ k: 'st', label: 'Live', tone: 'success' });
    else if (z.approvalStatus === 'rejected') out.push({ k: 'st', label: 'Not approved', tone: 'danger' });
    else out.push({ k: 'st', label: 'Pending approval', tone: 'warning' });
    if (z.review?.status === 'pending') out.push({ k: 'rv', label: 'Changes in review', tone: 'warning' });
    else if (z.review?.status === 'rejected') out.push({ k: 'rv', label: 'Changes not approved', tone: 'danger' });
    return out;
  };

  const tone = t => {
    const map = {
      success: [colors.successLight || colors.primaryLight, colors.success],
      warning: [colors.warningLight || colors.primaryLight, colors.warning],
      danger: [colors.dangerLight || colors.primaryLight, colors.danger],
      info: [colors.primaryLight, colors.primary],
    };
    return map[t];
  };

  const renderZone = z => {
    const reason = z.review?.status === 'rejected' ? z.review.rejectionReason : z.approvalStatus === 'rejected' ? z.rejectionReason : '';
    const outlets = z.outlets || [];
    const busy = busyId === z.id;
    return (
      <View key={z.id} style={styles.card}>
        <View style={styles.cardHead}>
          <View style={[styles.dot, { backgroundColor: z.approvalStatus === 'approved' ? colors.success : z.approvalStatus === 'rejected' ? colors.danger : colors.warning }]} />
          <View style={{ flex: 1, marginLeft: 12 }}>
            <AppText style={styles.zoneName}>{z.name}</AppText>
            <AppText style={styles.zoneMeta}>{[z.serviceLocation, `${kmLabel(z.radiusKm)} radius`].filter(Boolean).join(' · ')}</AppText>
          </View>
        </View>
        <View style={styles.chipRow}>
          {chipsFor(z).map(c => {
            const [bg, fg] = tone(c.tone);
            return (
              <View key={c.k} style={[styles.chip, { backgroundColor: bg }]}>
                <AppText style={[styles.chipText, { color: fg }]}>{c.label}</AppText>
              </View>
            );
          })}
        </View>
        {!!reason && <AppText style={styles.reason}>Reason: {reason}</AppText>}
        {outlets.length > 0 && (
          <AppText style={styles.outlets}>
            {outlets.length} {outlets.length === 1 ? V.outlet : V.outlets} here: {outlets.map(o => o.name).join(', ')}
          </AppText>
        )}
        {(z.canEdit || z.canDelete || (z.isMine && outlets.length > 0)) && (
          <View style={styles.actions}>
            {z.canEdit && (
              <TouchableOpacity style={styles.actBtn} disabled={busy} onPress={() => setSheet({ open: true, zone: z })} accessibilityRole="button" accessibilityLabel={`Edit ${z.name}`}>
                <Pencil color={colors.primary} size={16} />
                <AppText style={[styles.actText, { color: colors.primary }]}>Edit</AppText>
              </TouchableOpacity>
            )}
            {outlets.length > 0 ? (
              z.isMine && <AppText style={styles.moveFirst}>Move your outlets first</AppText>
            ) : (
              z.canDelete && (
                <TouchableOpacity style={styles.actBtn} disabled={busy} onPress={() => confirmDelete(z)} accessibilityRole="button" accessibilityLabel={`Delete ${z.name}`}>
                  <Trash2 color={colors.danger} size={16} />
                  <AppText style={[styles.actText, { color: colors.danger }]}>{busy ? 'Deleting...' : 'Delete'}</AppText>
                </TouchableOpacity>
              )
            )}
          </View>
        )}
      </View>
    );
  };

  const maxKm = (zones || []).filter(z => z.approvalStatus === 'approved').reduce((m, z) => Math.max(m, Number(z.radiusKm) || 0), 0);

  let body;
  if (zones === null && !error) {
    body = (
      <SkeletonScreen label="Loading zones">
        {[0, 1, 2].map(i => (
          <SkeletonCard key={i} style={{ marginBottom: 12 }}>
            <Skeleton width="55%" height={16} />
            <Skeleton width="40%" height={12} style={{ marginTop: 10 }} />
            <Skeleton width="30%" height={22} radius={11} style={{ marginTop: 12 }} />
          </SkeletonCard>
        ))}
      </SkeletonScreen>
    );
  } else if (error && zones === null) {
    body = (
      <View style={styles.center}>
        <AppText style={styles.stateTitle}>Could not load your zones</AppText>
        <AppText style={styles.stateSub}>{error}</AppText>
        <TouchableOpacity style={styles.retry} onPress={retry} accessibilityRole="button">
          <AppText style={styles.retryText}>Try again</AppText>
        </TouchableOpacity>
      </View>
    );
  } else if (zones.length === 0) {
    body = (
      <View style={styles.center}>
        <View style={[styles.pin, { width: 52, height: 52, borderRadius: 26 }]}><MapPin color={colors.primary} size={26} /></View>
        <AppText style={styles.stateTitle}>No zones yet</AppText>
        <AppText style={styles.stateSub}>Add your first zone, then you can place an outlet inside it once the admin approves.</AppText>
      </View>
    );
  } else {
    body = zones.map(renderZone);
  }

  return (
    <View style={styles.container}>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load('refresh')} tintColor={colors.primary} colors={[colors.primary]} />}
      >
        <AppText style={styles.intro}>Add the area your outlets deliver to. The admin approves a zone before you can place an outlet in it.</AppText>
        <View style={styles.radiusCard}>
          <View style={{ flex: 1 }}>
            <AppText style={styles.radiusLabel}>Delivery Radius</AppText>
            <AppText style={styles.radiusValue}>{maxKm > 0 ? kmLabel(maxKm) : 'Not set'}</AppText>
          </View>
        </View>
        <AppText style={styles.sectionHeading}>Zones</AppText>
        {body}
        <View style={{ height: 40 }} />
      </ScrollView>
      <AddFab onPress={() => setSheet({ open: true, zone: null })} label="Add zone" />
      <ZoneSheet visible={sheet.open} zone={sheet.zone} onClose={() => setSheet({ open: false, zone: null })} onSubmit={submit} />
    </View>
  );
}

const createStyles = colors => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: { paddingHorizontal: 16, paddingTop: 12 },
  intro: { color: colors.textSecondary, fontSize: fs.secondary, lineHeight: lh.secondary, marginBottom: 12 },
  radiusCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, padding: 16, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, marginBottom: 16 },
  radiusLabel: { color: colors.textSecondary, fontSize: fs.secondary },
  radiusValue: { color: colors.text, fontSize: fs.title, fontWeight: fw.bold, marginTop: 2 },
  addBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', minHeight: 44, paddingHorizontal: 12, gap: 6 },
  addText: { color: colors.primary, fontSize: fs.cardTitle, fontWeight: fw.semibold },
  sectionHeading: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold, marginBottom: 10 },
  card: { backgroundColor: colors.surface, padding: 14, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, marginBottom: 10 },
  cardHead: { flexDirection: 'row', alignItems: 'center' },
  dot: { width: 10, height: 10, borderRadius: 5 },
  pin: { width: 40, height: 40, borderRadius: radius.sm, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  zoneName: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold },
  zoneMeta: { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 2 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 12 },
  chip: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill },
  chipText: { fontSize: fs.label, fontWeight: fw.semibold },
  reason: { color: colors.danger, fontSize: fs.secondary, marginTop: 10, lineHeight: lh.secondary },
  outlets: { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 10, lineHeight: lh.secondary },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8, borderTopWidth: 1, borderTopColor: colors.borderLight, paddingTop: 4 },
  actBtn: { flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: 10, gap: 6 },
  actText: { fontSize: fs.body, fontWeight: fw.semibold },
  moveFirst: { color: colors.textMuted, fontSize: fs.secondary, minHeight: 44, textAlignVertical: 'center', lineHeight: lh.secondary },
  center: { alignItems: 'center', paddingVertical: 40, paddingHorizontal: 12 },
  stateTitle: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold, marginTop: 12, textAlign: 'center' },
  stateSub: { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 6, textAlign: 'center', lineHeight: lh.secondary },
  retry: { marginTop: 16, minHeight: 44, paddingHorizontal: 24, borderRadius: radius.md, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  retryText: { color: '#fff', fontWeight: fw.semibold, fontSize: fs.body },
});
