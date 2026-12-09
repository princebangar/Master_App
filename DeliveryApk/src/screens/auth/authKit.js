import React from 'react';
import { KeyboardAvoidingView, ScrollView, StatusBar, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TriangleAlert } from 'lucide-react-native';
import { radius, shadows, space, useTheme } from '../../theme';
import AppText from '../../components/AppText';
import Screen from '../../components/Screen';
import Pressable from '../../components/Pressable';
import Hero from './Hero';

/** Small helpers shared by the signed-out screens. */

/**
 * Screen frame that keeps the main action above the keyboard (edge-to-edge Android needs `padding` too).
 * With `hero` ({ imageUrl, title, subtitle, icon, compact }) the screen opens with the coloured banner and the content sits in a
 * card overlapping its rounded bottom, like the partner app. Without it, the plain header layout is used.
 */
export function AuthScreen({ children, hero, onBack, bottom, ...rest }) {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  if (!hero) {
    return <Screen onBack={onBack} bottom={bottom} {...rest}>{children}</Screen>;
  }
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.bg }} behavior="padding">
      <StatusBar barStyle="light-content" backgroundColor="transparent" translucent />
      <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={{ flexGrow: 1, paddingBottom: space.x3 }} bounces={false}>
        <Hero {...hero} width={width} onBack={onBack} />
        <View style={[{ marginTop: -space.xxl, marginHorizontal: space.lg, backgroundColor: colors.cardBg, borderRadius: radius.xl, borderWidth: 1, borderColor: colors.cardBorder, padding: space.xl }, isDark ? null : shadows.card]}>
          {children}
        </View>
      </ScrollView>
      {bottom ? <View style={{ paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: insets.bottom + space.md, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border }}>{bottom}</View> : null}
    </KeyboardAvoidingView>
  );
}

/** Big title + one calm line under it. */
export function Heading({ title, subtitle, style }) {
  return (
    <View style={[{ marginBottom: space.xl }, style]}>
      <AppText variant="h1">{title}</AppText>
      {subtitle ? <AppText variant="body" color="textSecondary" style={{ marginTop: space.xs }}>{subtitle}</AppText> : null}
    </View>
  );
}

/** A visible error line (server said no). `action` is an optional { label, onPress }. */
export function ErrorBanner({ message, action }) {
  const { colors } = useTheme();
  if (!message) return null;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', backgroundColor: colors.dangerLight, borderRadius: radius.md, padding: space.md, marginBottom: space.lg }}>
      <TriangleAlert size={18} color={colors.danger} style={{ marginTop: 2, marginRight: space.sm }} />
      <View style={{ flex: 1 }}>
        <AppText variant="small" color="danger">{message}</AppText>
        {action ? (
          <Pressable onPress={action.onPress} accessibilityLabel={action.label} style={{ marginTop: space.xs, minHeight: 32, justifyContent: 'center' }}>
            <AppText variant="smallStrong" color="danger" style={{ textDecorationLine: 'underline' }}>{action.label}</AppText>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

/** Thin progress bar, `value` 0..1. */
export function ProgressBar({ value }) {
  const { colors } = useTheme();
  const pct = `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`;
  return (
    <View style={{ height: 6, borderRadius: radius.pill, backgroundColor: colors.border, overflow: 'hidden' }}>
      <View style={{ width: pct, height: 6, borderRadius: radius.pill, backgroundColor: colors.primary }} />
    </View>
  );
}

export const isNetworkError = e => e?.status === 0;
