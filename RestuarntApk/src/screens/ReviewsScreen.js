import React, { useState, useMemo, useRef, useEffect } from 'react';
import { View, StyleSheet, ScrollView, TouchableOpacity, RefreshControl } from 'react-native';
import { fs, lh, fw } from '../theme/typography';
import AppText from '../components/AppText';
import { Field } from './auth/ui';
import { Star, MessageSquare, CornerDownRight, AlertCircle } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { Skeleton, SkeletonScreen } from '../components/Skeleton';

const MIN_REPLY = 2;
const MAX_REPLY = 500;

export default function ReviewsScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { reviews, reviewSummary, profile, replyToReview, sections, reloadSection } = useRestaurant();
  const [activeReplyId, setActiveReplyId] = useState(null);
  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  const [tab, setTab] = useState('all');
  const [refreshing, setRefreshing] = useState(false);
  const sendingRef = useRef(false);

  const status = sections?.reviews;
  const isLoading = status === 'loading';
  const isError = status === 'error';
  const all = reviews || [];
  const withComments = all.filter((x) => x.comment);
  const list = tab === 'comments' ? withComments : all;

  const total = reviewSummary?.totalRatings || 0;
  const avg = Number(reviewSummary?.rating || 0);
  const breakdown = reviewSummary?.breakdown || {};

  // Ratings that came in after the app started were not here until the owner pulled down: read them again every time this screen opens.
  useEffect(() => { reloadSection?.reviews?.(); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const retry = () => reloadSection?.reviews?.();
  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await reloadSection?.reviews?.();
    } finally {
      setRefreshing(false);
    }
  };

  const openReply = (rev) => {
    if (sendingRef.current) return;
    setActiveReplyId(rev.id);
    setReplyText(rev.restaurantReply || '');
  };

  const closeReply = () => {
    if (sendingRef.current) return;
    setActiveReplyId(null);
    setReplyText('');
  };

  const handleSendReply = async (id) => {
    const text = replyText.trim();
    if (sendingRef.current || text.length < MIN_REPLY || text.length > MAX_REPLY) return;
    sendingRef.current = true;
    setSending(true);
    try {
      const ok = await replyToReview(id, text);
      if (ok) {
        setActiveReplyId(null);
        setReplyText('');
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const renderReplyInput = (rev) => {
    const len = replyText.trim().length;
    const canSend = len >= MIN_REPLY && len <= MAX_REPLY && !sending;
    return (
      <View style={styles.replyInputBox}>
        <Field
          label="Your reply"
          placeholder="Type your official reply"
          value={replyText}
          onChangeText={setReplyText}
          maxLength={MAX_REPLY}
          editable={!sending}
          multiline
          numberOfLines={3}
        />
        <View style={styles.replyActionRow}>
          <AppText style={styles.counter}>{replyText.length}/{MAX_REPLY}</AppText>
          <View style={{ flex: 1 }} />
          <TouchableOpacity
            style={styles.cancelReplyBtn}
            onPress={closeReply}
            disabled={sending}
            accessibilityRole="button"
            accessibilityLabel="Cancel reply"
          >
            <AppText style={styles.cancelReplyText}>Cancel</AppText>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.submitReplyBtn, !canSend && { opacity: 0.5 }]}
            onPress={() => handleSendReply(rev.id)}
            disabled={!canSend}
            accessibilityRole="button"
            accessibilityState={{ disabled: !canSend, busy: sending }}
            accessibilityLabel={sending ? 'Sending reply' : 'Send reply'}
          >
            <AppText style={styles.submitReplyText}>{sending ? 'Sending...' : 'Send'}</AppText>
          </TouchableOpacity>
        </View>
      </View>
    );
  };

  const renderReview = (rev) => (
    <View key={rev.id} style={styles.reviewCard}>
      <View style={styles.reviewTop}>
        <View style={styles.avatar}>
          <AppText style={styles.avatarText}>{String(rev.customerName || 'C').trim().charAt(0).toUpperCase()}</AppText>
        </View>
        <View style={{ flex: 1, paddingRight: 8 }}>
          <AppText style={styles.customerName}>{rev.customerName}</AppText>
          <View style={styles.starsInline}>
            {[1, 2, 3, 4, 5].map((s) => (
              <Star key={s} size={11} color={colors.warning} fill={s <= rev.rating ? colors.warning : 'transparent'} />
            ))}
            <AppText style={styles.reviewDate}>{rev.date}</AppText>
          </View>
        </View>
      </View>

      {rev.dishTagged ? (
        <View style={styles.dishTagBox}>
          <AppText style={styles.dishTagText}>Ordered: {rev.dishTagged}</AppText>
        </View>
      ) : null}

      {rev.comment ? <AppText style={styles.commentText}>"{rev.comment}"</AppText> : null}

      {activeReplyId === rev.id ? (
        renderReplyInput(rev)
      ) : rev.restaurantReply ? (
        <View style={styles.replyBox}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <CornerDownRight color={colors.primary} size={14} />
            <AppText style={styles.replyAuthor}>{profile?.name} (Owner)</AppText>
          </View>
          <AppText style={styles.replyText}>{rev.restaurantReply}</AppText>
          <TouchableOpacity
            style={styles.replyTriggerBtn}
            onPress={() => openReply(rev)}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel="Edit reply"
          >
            <AppText style={styles.replyTriggerText}>Edit reply</AppText>
          </TouchableOpacity>
        </View>
      ) : (
        <TouchableOpacity
          style={styles.replyTriggerBtn}
          onPress={() => openReply(rev)}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel="Reply to customer"
        >
          <MessageSquare color={colors.primary} size={14} />
          <AppText style={styles.replyTriggerText}>Reply to customer</AppText>
        </TouchableOpacity>
      )}
    </View>
  );

  const renderBody = () => {
    if (isLoading) {
      return (
        <SkeletonScreen label="Loading reviews">
          {[0, 1, 2].map((n) => (
            <View key={n} style={styles.reviewCard}>
              <Skeleton width={120} height={13} radius={4} />
              <Skeleton width={80} height={11} radius={4} style={{ marginTop: 6 }} />
              <Skeleton width="100%" height={12} radius={4} style={{ marginTop: 12 }} />
              <Skeleton width="70%" height={12} radius={4} style={{ marginTop: 6 }} />
            </View>
          ))}
        </SkeletonScreen>
      );
    }
    if (isError) {
      return (
        <View style={styles.stateBox}>
          <AlertCircle color={colors.danger} size={28} />
          <AppText style={styles.stateTitle}>Could not load reviews.</AppText>
          <AppText style={styles.stateSub}>Please try again. If you are offline, check your connection.</AppText>
          <TouchableOpacity style={styles.retryBtn} onPress={retry} accessibilityRole="button" accessibilityLabel="Try again">
            <AppText style={styles.retryText}>Try again</AppText>
          </TouchableOpacity>
        </View>
      );
    }
    if (list.length === 0 && all.length > 0) {
      return (
        <View style={styles.stateBox}>
          <MessageSquare color={colors.textMuted} size={28} />
          <AppText style={styles.stateTitle}>No written reviews</AppText>
          <AppText style={styles.stateSub}>Reviews that include a comment will show up here.</AppText>
        </View>
      );
    }
    if (list.length === 0) {
      return (
        <View style={styles.stateBox}>
          <MessageSquare color={colors.textMuted} size={28} />
          <AppText style={styles.stateTitle}>No reviews yet</AppText>
          <AppText style={styles.stateSub}>Customer reviews will show up here after they rate their orders.</AppText>
        </View>
      );
    }
    return list.map(renderReview);
  };

  const pct = (n) => (total > 0 ? Math.round(((Number(n) || 0) / total) * 100) : 0);

  return (
    <ScrollView
      style={styles.container}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} />}
    >
      {/* Rating Hero Card */}
      <View style={styles.heroCard}>
        <View style={styles.scoreBox}>
          {isLoading ? (
            <Skeleton width={44} height={27} radius={4} />
          ) : (
            <AppText style={styles.heroScore}>{avg.toFixed(1)}</AppText>
          )}
          <View style={{ flexDirection: 'row', gap: 2, marginTop: 4 }}>
            {[1, 2, 3, 4, 5].map((s) => (
              <Star
                key={s}
                color={colors.warning}
                size={14}
                fill={s <= Math.round(avg) ? colors.warning : 'transparent'}
              />
            ))}
          </View>
          {isLoading ? (
            <Skeleton width={60} height={9} radius={3} style={{ marginTop: 6 }} />
          ) : (
            <AppText style={styles.heroReviewsCount}>({total} {total === 1 ? 'review' : 'reviews'})</AppText>
          )}
        </View>

        <View style={styles.starsBreakdown}>
          {[5, 4, 3, 2, 1].map((n) => {
            const p = pct(breakdown[n]);
            return (
              <View key={n} style={styles.starRow}>
                <AppText style={styles.starNum}>{n} ★</AppText>
                <View style={styles.starTrack}>
                  <View style={[styles.starFill, { width: `${p}%` }]} />
                </View>
                <AppText style={styles.starCount}>{isLoading ? '-' : `${p}%`}</AppText>
              </View>
            );
          })}
        </View>
      </View>

      <View style={styles.segment}>
        {[['all', `All Reviews (${all.length})`], ['comments', `With Comments (${withComments.length})`]].map(([k, label]) => (
          <TouchableOpacity
            key={k}
            style={[styles.segBtn, tab === k && styles.segBtnActive]}
            onPress={() => setTab(k)}
            accessibilityRole="button"
            accessibilityState={{ selected: tab === k }}
            accessibilityLabel={label}
          >
            <AppText style={[styles.segText, tab === k && styles.segTextActive]}>{label}</AppText>
          </TouchableOpacity>
        ))}
      </View>
      {renderBody()}

      <View style={{ height: 40 }} />
    </ScrollView>
  );
}

const createStyles = colors => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  heroCard: {
    backgroundColor: colors.surface,
    padding: 16,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 20,
  },
  scoreBox: {
    alignItems: 'center',
    paddingRight: 16,
    borderRightWidth: 1,
    borderRightColor: colors.borderLight,
  },
  heroScore: {
    color: colors.text,
    fontSize: 36,
    fontWeight: fw.bold,
  },
  heroReviewsCount: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    marginTop: 4,
  },
  starsBreakdown: {
    flex: 1,
    marginLeft: 16,
  },
  starRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 4,
  },
  starNum: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    width: 22,
    fontWeight: fw.semibold,
  },
  starTrack: {
    flex: 1,
    height: 6,
    backgroundColor: colors.cardBg,
    borderRadius: 3,
    marginHorizontal: 8,
    overflow: 'hidden',
  },
  starFill: {
    height: '100%',
    backgroundColor: colors.warning,
    borderRadius: 3,
  },
  starCount: {
    color: colors.textMuted,
    fontSize: fs.meta,
    width: 26,
    textAlign: 'right',
  },
  segment: {
    flexDirection: 'row',
    backgroundColor: colors.surfaceLight,
    borderRadius: radius.pill,
    padding: 4,
    marginBottom: 14,
  },
  segBtn: {
    flex: 1,
    minHeight: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
  },
  segBtnActive: { backgroundColor: colors.primary },
  segText: { color: colors.textSecondary, fontSize: fs.meta, fontWeight: fw.semibold },
  segTextActive: { color: colors.white },
  avatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.primaryLight || colors.surfaceLight,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  avatarText: { color: colors.primary, fontSize: fs.secondary, fontWeight: fw.semibold },
  starsInline: { flexDirection: 'row', alignItems: 'center', gap: 2, marginTop: 2 },
  reviewCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginBottom: 12,
  },
  reviewTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  customerName: {
    color: colors.text,
    fontSize: fs.label,
    fontWeight: fw.semibold,
  },
  reviewDate: {
    color: colors.textMuted,
    fontSize: fs.meta,
    marginLeft: 6,
  },
  ratingBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.success,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radius.xs,
    gap: 4,
  },
  ratingBadgeText: {
    color: colors.white,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  dishTagBox: {
    backgroundColor: colors.cardBg,
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderRadius: radius.xs,
    alignSelf: 'flex-start',
    marginTop: 8,
  },
  dishTagText: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  commentText: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    lineHeight: lh.meta,
    marginTop: 8,
    fontStyle: 'italic',
  },
  replyBox: {
    backgroundColor: colors.cardBg,
    padding: 10,
    borderRadius: radius.sm,
    marginTop: 10,
    borderLeftWidth: 3,
    borderLeftColor: colors.primary,
  },
  replyAuthor: {
    color: colors.primary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  replyText: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    marginTop: 3,
    lineHeight: lh.meta,
  },
  replyTriggerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    minHeight: 44,
    marginTop: 4,
    gap: 6,
  },
  replyTriggerText: {
    color: colors.primary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  replyInputBox: {
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: colors.borderLight,
  },
  replyInput: {
    backgroundColor: colors.cardBg,
    borderRadius: radius.sm,
    padding: 10,
    color: colors.text,
    fontSize: fs.label,
    minHeight: 64,
    textAlignVertical: 'top',
    borderWidth: 1,
    borderColor: colors.cardBorder,
  },
  replyActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 8,
  },
  counter: {
    color: colors.textMuted,
    fontSize: fs.meta,
  },
  cancelReplyBtn: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  cancelReplyText: {
    color: colors.textMuted,
    fontSize: fs.meta,
  },
  submitReplyBtn: {
    backgroundColor: colors.primary,
    minHeight: 44,
    minWidth: 88,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: radius.sm,
  },
  submitReplyText: {
    color: colors.white,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  stateBox: {
    alignItems: 'center',
    paddingVertical: 36,
    paddingHorizontal: 16,
  },
  stateTitle: {
    color: colors.text,
    fontSize: fs.secondary,
    fontWeight: fw.semibold,
    marginTop: 10,
  },
  stateSub: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    marginTop: 4,
    textAlign: 'center',
    lineHeight: lh.meta,
  },
  retryBtn: {
    marginTop: 14,
    minHeight: 44,
    paddingHorizontal: 22,
    justifyContent: 'center',
    backgroundColor: colors.primary,
    borderRadius: radius.sm,
  },
  retryText: {
    color: colors.white,
    fontSize: fs.label,
    fontWeight: fw.semibold,
  },
});
