import React, { useMemo, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import AppText from '../components/AppText';
import { CheckCircle2, CircleAlert, MessageSquare, Send, Star } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { Field } from './auth/ui';
import { submitFeedback } from '../api/restaurant';
import { useVocab } from '../utils/vertical';
import { fs, lh, fw } from '../theme/typography';

const CATEGORIES = ['Order Processing', 'Payout & Settlement', 'Menu Management', 'App UI & Speed', 'Other'];
const RATING_TEXT = { 1: 'Very bad', 2: 'Bad', 3: 'Okay', 4: 'Good', 5: 'Excellent' };
const MIN_COMMENT = 3;
const MAX_COMMENT = 2000;

/** The owner rates this app: stars, which part it is about and a note. It is sent to the admin's Feedback Experience report. */
export default function FeedbackScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const V = useVocab();
  const [rating, setRating] = useState(5);
  const [category, setCategory] = useState(CATEGORIES[0]);
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false); // a double tap must send one feedback, not two

  const submit = async () => {
    if (busy.current) return;
    const note = comment.trim();
    if (note.length < MIN_COMMENT) {
      setError('Write a line or two about your experience.');
      return;
    }
    busy.current = true;
    setSending(true);
    setError('');
    try {
      await submitFeedback({ rating, category, comment: note });
      setSent(true);
      setComment('');
      setRating(5);
      setCategory(CATEGORIES[0]);
    } catch (e) {
      setError(e?.status === 429 ? 'You have sent a lot of messages. Please try again in a few minutes.' : e?.message || 'Could not send your feedback. Check your internet and try again.');
    } finally {
      busy.current = false;
      setSending(false);
    }
  };

  if (sent) {
    return (
      <ScrollView style={styles.container} contentContainerStyle={{ paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
        <View style={[styles.card, { alignItems: 'center', paddingVertical: 36 }]}>
          <View style={[styles.iconBox, { width: 64, height: 64, borderRadius: 32, backgroundColor: colors.successLight }]}>
            <CheckCircle2 color={colors.success} size={34} />
          </View>
          <AppText style={[styles.title, { fontSize: fs.amount, marginTop: 6 }]}>Thank you!</AppText>
          <AppText style={[styles.sub, { textAlign: 'center', fontSize: fs.body, lineHeight: lh.body, marginTop: 6 }]}>
            Your feedback has reached our team. It helps us make the app better for every {V.isQc ? 'store' : 'restaurant'}.
          </AppText>
          <TouchableOpacity style={[styles.submitBtn, { alignSelf: 'stretch', marginTop: 24 }]} onPress={() => setSent(false)} activeOpacity={0.85} accessibilityRole="button">
            <AppText style={styles.submitBtnText}>Send more feedback</AppText>
          </TouchableOpacity>
        </View>
      </ScrollView>
    );
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView style={styles.container} contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <View style={styles.card}>
          <View style={styles.iconBox}>
            <MessageSquare color={colors.primary} size={24} />
          </View>
          <AppText style={styles.title}>Rate Your Partner App Experience</AppText>
          <AppText style={styles.sub}>
            {`Your feedback goes directly to our product and admin team to make your ${V.isQc ? 'store' : 'restaurant'} operations smoother.`}
          </AppText>

          {/* 1-5 star picker */}
          <View style={styles.starsRow}>
            {[1, 2, 3, 4, 5].map(star => (
              <TouchableOpacity key={star} onPress={() => setRating(star)} activeOpacity={0.7} style={{ padding: 6 }} accessibilityRole="button" accessibilityLabel={`${star} ${star === 1 ? 'star' : 'stars'}`} accessibilityState={{ selected: star === rating }}>
                <Star color={star <= rating ? colors.warning : colors.cardBorder} fill={star <= rating ? colors.warning : 'transparent'} size={34} />
              </TouchableOpacity>
            ))}
          </View>
          <AppText style={styles.ratingTextLabel}>{RATING_TEXT[rating]}</AppText>

          <AppText style={styles.sectionLabel}>Which part is it about?</AppText>
          <View style={styles.chipsRow}>
            {CATEGORIES.map(c => (
              <TouchableOpacity key={c} style={[styles.chip, category === c && styles.chipActive]} onPress={() => setCategory(c)} activeOpacity={0.8} accessibilityRole="button" accessibilityState={{ selected: category === c }}>
                <AppText style={[styles.chipText, category === c && styles.chipTextActive]}>{c}</AppText>
              </TouchableOpacity>
            ))}
          </View>

          <Field
            required
            label="Your suggestions / feedback"
            placeholder="Tell us what you like or how we can improve..."
            multiline
            numberOfLines={5}
            maxLength={MAX_COMMENT}
            value={comment}
            onChangeText={t => { setComment(t); if (error) setError(''); }}
            editable={!sending}
            error={error}
          />
          <AppText style={styles.counter}>{comment.length}/{MAX_COMMENT}</AppText>


          <TouchableOpacity style={[styles.submitBtn, sending && { opacity: 0.7 }]} onPress={submit} disabled={sending} activeOpacity={0.85} accessibilityRole="button">
            {sending ? (
              <View style={styles.btnRow}>
                <ActivityIndicator color="#FFFFFF" size="small" />
                <AppText style={styles.submitBtnText}>Sending...</AppText>
              </View>
            ) : (
              <View style={styles.btnRow}>
                <Send color="#FFFFFF" size={18} />
                <AppText style={styles.submitBtnText}>Submit feedback</AppText>
              </View>
            )}
          </TouchableOpacity>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const createStyles = colors => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg, paddingHorizontal: 16, paddingTop: 14 },
  card: { backgroundColor: colors.surface, padding: 18, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder },
  iconBox: { width: 44, height: 44, borderRadius: radius.sm, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  title: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold },
  sub: { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 4, lineHeight: lh.secondary },
  starsRow: { flexDirection: 'row', justifyContent: 'center', marginTop: 16, marginBottom: 6 },
  ratingTextLabel: { color: colors.warning, fontSize: fs.secondary, fontWeight: fw.semibold, textAlign: 'center', marginBottom: 14 },
  sectionLabel: { color: colors.textSecondary, fontSize: fs.label, fontWeight: fw.semibold, marginBottom: 8, marginTop: 6 },
  chipsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 },
  chip: { backgroundColor: colors.cardBg, paddingVertical: 8, paddingHorizontal: 13, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.cardBorder },
  chipActive: { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  chipText: { color: colors.textSecondary, fontSize: fs.label, fontWeight: fw.semibold },
  chipTextActive: { color: colors.primary, fontWeight: fw.bold },
  textArea: { backgroundColor: colors.cardBg, borderRadius: radius.sm, padding: 12, color: colors.text, height: 120, textAlignVertical: 'top', fontSize: fs.body, borderWidth: 1, borderColor: colors.cardBorder },
  textAreaErr: { borderColor: colors.danger },
  counter: { color: colors.textMuted, fontSize: fs.meta, textAlign: 'right', marginTop: 4, marginBottom: 12 },
  errorRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginBottom: 12 },
  errorText: { flex: 1, color: colors.danger, fontSize: fs.secondary, lineHeight: lh.secondary },
  submitBtn: { backgroundColor: colors.primary, minHeight: 48, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  btnRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  submitBtnText: { color: '#FFFFFF', fontSize: fs.cardTitle, fontWeight: fw.semibold },
});
