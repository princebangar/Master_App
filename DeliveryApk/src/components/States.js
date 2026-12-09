import React, { useEffect, useRef } from 'react';
import { Animated, View } from 'react-native';
import { AlertCircle, WifiOff } from 'lucide-react-native';
import { radius, space, useTheme } from '../theme';
import AppText from './AppText';
import Button from './Button';

export function Skeleton({ width = '100%', height = 16, r = radius.sm, style }) {
  const { colors } = useTheme();
  const a = useRef(new Animated.Value(0.45)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(a, { toValue: 1, duration: 700, useNativeDriver: true }),
      Animated.timing(a, { toValue: 0.45, duration: 700, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [a]);
  return <Animated.View style={[{ width, height, borderRadius: r, backgroundColor: colors.border, opacity: a }, style]} />;
}

export function EmptyState({ icon: Icon, title, message, action, onAction }) {
  const { colors } = useTheme();
  return (
    <View style={{ alignItems: 'center', paddingVertical: space.x4, paddingHorizontal: space.xxl }}>
      {Icon ? (
        <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginBottom: space.lg }}>
          <Icon size={30} color={colors.primary} strokeWidth={1.8} />
        </View>
      ) : null}
      <AppText variant="h3" style={{ textAlign: 'center' }}>{title}</AppText>
      {message ? <AppText variant="small" color="textSecondary" style={{ textAlign: 'center', marginTop: space.xs }}>{message}</AppText> : null}
      {action ? <View style={{ marginTop: space.lg, alignSelf: 'stretch' }}><Button title={action} onPress={onAction} variant="secondary" /></View> : null}
    </View>
  );
}

/** A failed load. `offline` shows the no-connection wording. */
export function ErrorState({ message, offline, onRetry }) {
  const { colors } = useTheme();
  const Icon = offline ? WifiOff : AlertCircle;
  return (
    <View style={{ alignItems: 'center', paddingVertical: space.x4, paddingHorizontal: space.xxl }}>
      <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: colors.dangerLight, alignItems: 'center', justifyContent: 'center', marginBottom: space.lg }}>
        <Icon size={30} color={colors.danger} strokeWidth={1.8} />
      </View>
      <AppText variant="h3" style={{ textAlign: 'center' }}>{offline ? 'No connection' : 'Something went wrong'}</AppText>
      <AppText variant="small" color="textSecondary" style={{ textAlign: 'center', marginTop: space.xs }}>{message || 'Please try again.'}</AppText>
      {onRetry ? <View style={{ marginTop: space.lg, alignSelf: 'stretch' }}><Button title="Try again" onPress={onRetry} variant="outline" /></View> : null}
    </View>
  );
}
