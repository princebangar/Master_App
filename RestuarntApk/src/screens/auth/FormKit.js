import React from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import { ArrowLeft } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AppText from '../../components/AppText';
import { useTheme } from '../../theme';
import { fs, fw, lh } from '../../theme/typography';
import { IconCircle } from './Decor';

/** Shared pieces of the three partner sign-up forms (restaurant, store, home-services worker). */

/** 33, 66, 100 for a three-step form. */
export const percentOf = (step, total) => Math.floor(((step + 1) / total) * 100);

/**
 * The top of a step form: a back arrow and a small title, then the step name with the percentage done and a thin bar.
 * `steps` null hides the step part (a one-page form such as "send again").
 */
export function StepHeader({ title, steps, step = 0, onBack }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const percent = steps ? percentOf(step, steps.length) : 0;
  return (
    <View>
      <View style={[styles.top, { paddingTop: insets.top + 12 }]}>
        <TouchableOpacity onPress={onBack} hitSlop={12} style={styles.back} accessibilityRole="button" accessibilityLabel="Back">
          <ArrowLeft color={colors.text} size={22} />
        </TouchableOpacity>
        <AppText style={{ color: colors.textSecondary, fontSize: fs.label, fontWeight: fw.semibold, marginLeft: 6 }}>{title}</AppText>
      </View>
      {!!steps && (
        <View style={styles.progress}>
          <View style={styles.progressRow}>
            <AppText style={{ color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.bold }}>{steps[step]}</AppText>
            <AppText accessibilityLabel={`${percent} percent done`} style={{ color: colors.primary, fontSize: fs.cardTitle, fontWeight: fw.bold }}>{percent}%</AppText>
          </View>
          <View style={[styles.track, { backgroundColor: colors.cardBorder }]}>
            <View style={[styles.fill, { width: `${percent}%`, backgroundColor: colors.primary }]} />
          </View>
        </View>
      )}
    </View>
  );
}

/** One part of a form in its own white card: an icon, a heading, one line of help, then the fields. */
export function FormSection({ Icon, title, sub, children }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.cardBorder }]}>
      <View style={styles.head}>
        {!!Icon && (
          <IconCircle size={36} bg={colors.primaryLight}>
            <Icon color={colors.primary} size={18} />
          </IconCircle>
        )}
        <View style={[styles.headText, !Icon && { marginLeft: 0 }]}>
          <AppText style={{ color: colors.text, fontSize: fs.cardTitle, lineHeight: lh.cardTitle, fontWeight: fw.bold }}>{title}</AppText>
          {!!sub && <AppText style={{ color: colors.textSecondary, fontSize: fs.meta, lineHeight: lh.meta, marginTop: 2 }}>{sub}</AppText>}
        </View>
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  top: { paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center' },
  back: { padding: 8 },
  progress: { paddingHorizontal: 24, marginTop: 10 },
  progressRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 },
  track: { height: 6, borderRadius: 3, overflow: 'hidden' },
  fill: { height: 6, borderRadius: 3 },
  card: { marginTop: 16, borderRadius: 22, borderWidth: 1, padding: 16, shadowColor: '#000', shadowOpacity: 0.07, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 3 },
  head: { flexDirection: 'row', alignItems: 'center', marginBottom: 2 },
  headText: { flex: 1, marginLeft: 12 },
});
