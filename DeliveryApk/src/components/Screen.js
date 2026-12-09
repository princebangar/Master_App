import React from 'react';
import { KeyboardAvoidingView, RefreshControl, ScrollView, View } from 'react-native';
import FocusedStatusBar from './FocusedStatusBar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import LinearGradient from 'react-native-linear-gradient';
import { ArrowLeft } from 'lucide-react-native';
import { space, useTheme } from '../theme';
import AppText from './AppText';
import Pressable from './Pressable';
import ThemeToggle from './ThemeToggle';
import NotificationBell from './NotificationBell';

/**
 * The frame of a screen. `title` + `onBack` draw a header with a back arrow (sub-screens); `scroll` wraps children in a ScrollView
 * with pull-to-refresh when `onRefresh` is given; `right` is a node on the header's right. `bottom` is a footer pinned above the
 * tab bar / gesture area (the main action of the screen).
 */
export default function Screen({ title, subtitle, onBack, right, scroll = true, refreshing, onRefresh, children, bottom, contentStyle, headerless, padded = true, brandBar, overlay }) {
  const { colors, isDark, headerGradient } = useTheme();
  const insets = useSafeAreaInsets();
  const body = scroll ? (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={[{ padding: padded ? space.lg : 0, paddingBottom: space.x4 }, contentStyle]}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      refreshControl={onRefresh ? <RefreshControl refreshing={Boolean(refreshing)} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} /> : undefined}
    >
      {children}
    </ScrollView>
  ) : <View style={{ flex: 1 }}>{children}</View>;
  // Edge-to-edge Android does not resize the window for the keyboard, so the screen lifts its content (and the pinned footer) itself.
  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: colors.bg, paddingTop: headerless || brandBar ? 0 : insets.top }}>
      <FocusedStatusBar barStyle={isDark || brandBar ? 'light-content' : 'dark-content'} />
      {brandBar ? (
        <LinearGradient colors={headerGradient} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ paddingTop: insets.top + space.sm, paddingBottom: space.md, paddingHorizontal: space.lg, flexDirection: 'row', alignItems: 'center', borderBottomLeftRadius: 24, borderBottomRightRadius: 24 }}>
          <View style={{ flex: 1 }}>
            <AppText variant="h2" color="#FFFFFF" numberOfLines={1}>{title}</AppText>
            {subtitle ? <AppText variant="small" color="rgba(255,255,255,0.8)" numberOfLines={1}>{subtitle}</AppText> : null}
          </View>
          {right}
          <NotificationBell style={{ marginRight: space.sm }} />
          <ThemeToggle />
        </LinearGradient>
      ) : null}
      {!headerless && !brandBar && (title || onBack) ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.md, minHeight: 60 }}>
          {onBack ? (
            <Pressable onPress={onBack} accessibilityLabel="Go back" style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: colors.cardBg, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}>
              <ArrowLeft size={22} color={colors.text} />
            </Pressable>
          ) : null}
          <View style={{ flex: 1 }}>
            <AppText variant="h2" numberOfLines={1}>{title}</AppText>
            {subtitle ? <AppText variant="small" color="textSecondary" numberOfLines={1}>{subtitle}</AppText> : null}
          </View>
          {right}
        </View>
      ) : null}
      {body}
      {bottom ? <View style={{ paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: insets.bottom + space.md, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border }}>{bottom}</View> : null}
      {overlay || null}
    </KeyboardAvoidingView>
  );
}
