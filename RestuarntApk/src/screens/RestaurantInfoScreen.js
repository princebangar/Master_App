import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { View, StyleSheet, ScrollView, TouchableOpacity, RefreshControl } from 'react-native';
import Switch from '../components/MaterialSwitch';
import { fs, lh, fw } from '../theme/typography';
import AppText from '../components/AppText';
import { Field } from './auth/ui';
import { Clock, AlertCircle, Moon } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { useToast } from '../context/ToastContext';
import { fetchTimings, saveTimingsApi } from '../api/restaurant';
import { Skeleton, SkeletonScreen } from '../components/Skeleton';
import { useVocab } from '../utils/vertical';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const maskTime = v => {
  const d = String(v || '').replace(/\D/g, '').slice(0, 4);
  return d.length <= 2 ? d : `${d.slice(0, 2)}:${d.slice(2)}`;
};

const normalise = (src) => {
  const out = {};
  DAYS.forEach((day) => {
    const t = src?.[day] || {};
    out[day] = { isOpen: !!t.isOpen, openingTime: t.openingTime || '', closingTime: t.closingTime || '' };
  });
  return out;
};

// Closed days are always sent as empty times.
const toPayload = (hours) => {
  const out = {};
  DAYS.forEach((day) => {
    const t = hours[day];
    out[day] = t.isOpen
      ? { isOpen: true, openingTime: t.openingTime, closingTime: t.closingTime }
      : { isOpen: false, openingTime: '', closingTime: '' };
  });
  return out;
};

// 24h "21:30" -> "09:30 PM" for the day sub-text.
const to12 = (v) => {
  if (!TIME_RE.test(v || '')) return v || '--:--';
  const h = Number(v.slice(0, 2));
  return `${String(h % 12 || 12).padStart(2, '0')}:${v.slice(3)} ${h < 12 ? 'AM' : 'PM'}`;
};

const dayError = (t) => {
  if (!t.isOpen) return '';
  if (!TIME_RE.test(t.openingTime) || !TIME_RE.test(t.closingTime)) return 'Enter both times as HH:mm (24 hour).';
  if (t.openingTime === t.closingTime) return 'Opening and closing time cannot be the same.';
  return '';
};

export default function RestaurantInfoScreen() {
  const { outlet: place } = useVocab();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { profile } = useRestaurant();
  const { showToast } = useToast();

  const [status, setStatus] = useState('loading'); // loading | ready | error
  const [loadError, setLoadError] = useState('');
  const [hours, setHours] = useState(() => normalise({}));
  const [saved, setSaved] = useState(() => normalise({}));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [review, setReview] = useState(null);
  const savingRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const load = useCallback(async (mode) => {
    if (mode === 'first') setStatus('loading');
    try {
      const d = await fetchTimings();
      if (!mounted.current) return;
      const n = normalise(d?.outletTimings);
      setHours(n);
      setSaved(n);
      setReview(d?.review || null);
      setSaveError('');
      setLoadError('');
      setStatus('ready');
    } catch (e) {
      if (!mounted.current) return;
      if (mode === 'first') {
        setLoadError(e?.message || 'Could not load your hours.');
        setStatus('error');
      } else {
        showToast?.({ type: 'error', title: 'Could not refresh', message: e?.message || 'Try again.' });
      }
    }
  }, [showToast]);

  useEffect(() => { load('first'); }, [load]);

  const onRefresh = async () => {
    setRefreshing(true);
    await load('refresh');
    if (mounted.current) setRefreshing(false);
  };

  const patch = (day, p) => setHours(h => ({ ...h, [day]: { ...h[day], ...p } }));

  const applyMondayToAll = () => {
    const m = hours.Monday;
    setHours(h => {
      const next = {};
      DAYS.forEach((day) => { next[day] = { ...m }; });
      return next;
    });
  };

  const changed = useMemo(() => JSON.stringify(toPayload(hours)) !== JSON.stringify(toPayload(saved)), [hours, saved]);
  const errors = useMemo(() => {
    const e = {};
    DAYS.forEach((day) => { const m = dayError(hours[day]); if (m) e[day] = m; });
    return e;
  }, [hours]);
  const hasErrors = Object.keys(errors).length > 0;

  const reviewNotice = useMemo(() => {
    if (review?.status === 'pending' && Array.isArray(review.fields) && review.fields.includes('outletTimings')) {
      return {
        title: 'Your new hours are in review',
        body: `The ${place} keeps running on its current hours until the admin approves them.`,
      };
    }
    if (review?.status === 'rejected') {
      return {
        rejected: true,
        title: 'Your last changes were not approved',
        reason: review.rejectionReason || '',
        body: 'Fix and save to send them again.',
      };
    }
    return null;
  }, [review]);

  const save = async () => {
    if (savingRef.current || !changed || hasErrors) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError('');
    try {
      const res = await saveTimingsApi(toPayload(hours));
      if (!mounted.current) return;
      setSaved(hours);
      if (res?.review?.status === 'pending') {
        setReview(res.review);
        showToast?.({ type: 'success', title: 'Sent for approval', message: `The ${place} keeps its current hours until the admin approves your new hours.` });
      } else {
        setReview(null);
        showToast?.({ type: 'success', title: 'Hours saved', message: 'Your operating hours are updated.' });
      }
    } catch (e) {
      if (mounted.current) setSaveError(e?.message || 'Could not save. Try again.');
    } finally {
      savingRef.current = false;
      if (mounted.current) setSaving(false);
    }
  };

  if (status === 'loading') {
    return (
      <View style={styles.container}>
        <SkeletonScreen label="Loading operating hours" style={styles.scrollContent}>
          <Skeleton width="100%" height={36} radius={radius.sm} style={{ marginBottom: 14 }} />
          <View style={styles.timingsCard}>
            {DAYS.map((d) => (
              <View key={d} style={styles.timingRow}>
                <Skeleton width={80} height={14} radius={4} />
                <Skeleton width={120} height={30} radius={radius.sm} />
              </View>
            ))}
          </View>
        </SkeletonScreen>
      </View>
    );
  }

  if (status === 'error') {
    return (
      <View style={[styles.container, styles.center]}>
        <AlertCircle color={colors.danger} size={44} />
        <AppText style={styles.errTitle}>Could not load your hours</AppText>
        <AppText style={styles.errSub}>{loadError}</AppText>
        <TouchableOpacity style={styles.primaryBtn} onPress={() => load('first')} accessibilityRole="button" accessibilityLabel="Try again">
          <AppText style={styles.primaryBtnText}>Try again</AppText>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        {reviewNotice ? (
          <View
            style={[styles.reviewBox, reviewNotice.rejected && { borderColor: colors.danger }]}
            accessibilityRole="alert"
          >
            {reviewNotice.rejected
              ? <AlertCircle color={colors.danger} size={16} />
              : <Clock color={colors.primary} size={16} />}
            <View style={{ flex: 1 }}>
              <AppText style={styles.reviewTitle}>{reviewNotice.title}</AppText>
              {reviewNotice.reason ? <AppText style={styles.reviewText}>{reviewNotice.reason}</AppText> : null}
              <AppText style={styles.reviewText}>{reviewNotice.body}</AppText>
            </View>
          </View>
        ) : null}

        <View style={styles.noteBox}>
          <Clock color={colors.primary} size={16} />
          <View style={{ flex: 1 }}>
            <AppText style={styles.noteText}>
              Hours show when customers can order; you can also switch the {place} online or offline from the top of the app.
            </AppText>
            <AppText style={[styles.noteState, { color: profile?.isOnline ? colors.success : colors.textMuted }]}>
              {profile?.isOnline ? 'Outlet is online now' : 'Outlet is offline now'}
            </AppText>
          </View>
        </View>

        <View style={styles.sectionRow}>
          <AppText style={styles.sectionTitle}>Weekly Hours</AppText>
          <TouchableOpacity
            style={styles.linkBtn}
            onPress={applyMondayToAll}
            accessibilityRole="button"
            accessibilityLabel="Apply Monday's hours to all days"
          >
            <AppText style={styles.linkText}>Apply Monday to all days</AppText>
          </TouchableOpacity>
        </View>

        <View style={styles.timingsCard}>
          {DAYS.map((day, idx) => {
            const t = hours[day];
            const overnight = t.isOpen && TIME_RE.test(t.openingTime) && TIME_RE.test(t.closingTime)
              && t.openingTime !== t.closingTime && t.closingTime < t.openingTime;
            return (
              <View key={day} style={[styles.timingRow, idx === DAYS.length - 1 && { borderBottomWidth: 0 }]}>
                <View style={styles.dayHead}>
                  <View style={{ flex: 1 }}>
                    <AppText style={styles.dayText}>{day}</AppText>
                    <AppText style={[styles.dayStatus, { color: t.isOpen ? colors.textMuted : colors.danger }]}>
                      {t.isOpen
                        ? `Open ${to12(t.openingTime)} - Close ${to12(t.closingTime)}`
                        : 'Closed'}
                    </AppText>
                  </View>
                  <Switch
                    value={t.isOpen}
                    onValueChange={(v) => patch(day, v ? { isOpen: true } : { isOpen: false })}
                    trackColor={{ false: colors.cardBorder, true: colors.success }}
                    thumbColor={colors.white}
                    accessibilityLabel={`${day} open`}
                  />
                </View>
                {t.isOpen && (
                  <>
                    <View style={styles.timeRow}>
                      <View style={{ flex: 1 }}>
                        <Field
                          label="Opens"
                          value={t.openingTime}
                          onChangeText={(v) => patch(day, { openingTime: maskTime(v) })}
                          placeholder="09:00"
                          keyboardType="number-pad"
                          maxLength={5}
                          error={errors[day] ? ' ' : ''}
                          accessibilityLabel={`${day} opening time`}
                        />
                      </View>
                      <AppText style={styles.toText}>to</AppText>
                      <View style={{ flex: 1 }}>
                        <Field
                          label="Closes"
                          value={t.closingTime}
                          onChangeText={(v) => patch(day, { closingTime: maskTime(v) })}
                          placeholder="23:00"
                          keyboardType="number-pad"
                          maxLength={5}
                          error={errors[day] ? ' ' : ''}
                          accessibilityLabel={`${day} closing time`}
                        />
                      </View>
                    </View>
                    {overnight && (
                      <View style={styles.hintRow}>
                        <Moon color={colors.info} size={12} />
                        <AppText style={styles.hintText}>Closes after midnight</AppText>
                      </View>
                    )}
                    {errors[day] ? <AppText style={styles.errText}>{errors[day]}</AppText> : null}
                  </>
                )}
              </View>
            );
          })}
        </View>
        {saveError ? <AppText style={[styles.errText, { marginBottom: 8 }]}>{saveError}</AppText> : null}
        <View style={{ height: 125 }} />
      </ScrollView>

      <View style={styles.saveBar}>
        <AppText style={styles.saveHint}>For a live {place}, changed hours are checked by the admin before they apply.</AppText>
        <TouchableOpacity
          style={[styles.primaryBtn, styles.saveBtn, (!changed || hasErrors || saving) && styles.btnDisabled]}
          onPress={save}
          disabled={!changed || hasErrors || saving}
          activeOpacity={0.8}
          accessibilityRole="button"
          accessibilityLabel="Save operating hours"
          accessibilityState={{ disabled: !changed || hasErrors || saving }}
        >
          <AppText style={styles.primaryBtnText}>{saving ? 'Saving...' : 'Save hours'}</AppText>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const createStyles = colors => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  center: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  noteBox: {
    flexDirection: 'row',
    gap: 10,
    backgroundColor: colors.primaryLight,
    padding: 12,
    borderRadius: radius.md,
    marginBottom: 16,
  },
  reviewBox: {
    flexDirection: 'row',
    gap: 10,
    backgroundColor: colors.surface,
    padding: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.primary,
    marginBottom: 12,
  },
  reviewTitle: {
    color: colors.text,
    fontSize: fs.label,
    fontWeight: fw.semibold,
    marginBottom: 2,
  },
  reviewText: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    lineHeight: lh.meta,
  },
  saveHint: {
    color: colors.textMuted,
    fontSize: fs.meta,
    lineHeight: lh.meta,
    textAlign: 'center',
  },
  noteText: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    lineHeight: lh.meta,
  },
  noteState: {
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    marginTop: 4,
  },
  sectionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  sectionTitle: {
    color: colors.text,
    fontSize: fs.section,
    fontWeight: fw.semibold,
  },
  linkBtn: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  linkText: {
    color: colors.primary,
    fontSize: fs.label,
    fontWeight: fw.semibold,
  },
  timingsCard: {
    backgroundColor: colors.surface,
    paddingHorizontal: 14,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginBottom: 16,
  },
  timingRow: {
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderLight,
  },
  dayHead: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
  },
  dayText: {
    color: colors.text,
    fontSize: fs.secondary,
    fontWeight: fw.semibold,
  },
  dayStatus: {
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    marginTop: 1,
  },
  timeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 4,
  },
  timeInput: {
    flex: 1,
    minHeight: 44,
    backgroundColor: colors.cardBg,
    color: colors.text,
    borderRadius: radius.sm,
    paddingHorizontal: 12,
    fontSize: fs.secondary,
    fontWeight: fw.semibold,
    textAlign: 'center',
    borderWidth: 1,
    borderColor: colors.cardBorder,
  },
  toText: {
    color: colors.textMuted,
    fontSize: fs.meta,
  },
  hintRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 6,
  },
  hintText: {
    color: colors.info,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  errText: {
    color: colors.danger,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    marginTop: 6,
  },
  errTitle: {
    color: colors.text,
    fontSize: fs.body,
    fontWeight: fw.semibold,
    marginTop: 12,
  },
  errSub: {
    color: colors.textMuted,
    fontSize: fs.meta,
    marginTop: 4,
    textAlign: 'center',
  },
  primaryBtn: {
    minHeight: 48,
    paddingHorizontal: 24,
    marginTop: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
    borderRadius: radius.md,
  },
  primaryBtnText: {
    color: colors.white,
    fontSize: fs.secondary,
    fontWeight: fw.semibold,
  },
  saveBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 16,
    paddingBottom: 14,
    paddingTop: 10,
    backgroundColor: colors.bg,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  saveBtn: {
    marginTop: 0,
    alignSelf: 'stretch',
  },
  btnDisabled: {
    opacity: 0.45,
  },
});
