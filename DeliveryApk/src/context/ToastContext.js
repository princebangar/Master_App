import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Animated, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AlertCircle, CheckCircle2, Info, AlertTriangle, X } from 'lucide-react-native';
import { radius, shadows, space, useTheme } from '../theme';
import AppText from '../components/AppText';
import Pressable from '../components/Pressable';
import { errorText } from '../utils/errorText';

const Ctx = createContext({ toast: () => {}, toastError: () => {}, hideToast: () => {}, layer: null, registerOverlay: () => () => {} });
export const useToast = () => useContext(Ctx);

/** Put this inside a Modal that can raise a toast, so the toast shows above it. It draws nothing until a toast is showing. */
export function ToastOverlay() {
  const { layer, registerOverlay } = useContext(Ctx);
  useEffect(() => registerOverlay(), [registerOverlay]);
  return layer;
}

const ICON = { success: CheckCircle2, error: AlertCircle, warning: AlertTriangle, info: Info };
const TITLE = { error: 'Something went wrong', success: 'Done', warning: 'Notice', info: 'Notice' };
// An error is read, not glanced at: it stays longer than a "Saved".
const DURATION = { error: 5000, warning: 4500, success: 3000, info: 3500 };

/**
 * Same look and behaviour as the partner app's toast: a card from the top with the type's icon, a title and the message; tap it or its
 * X to close it; one at a time; an error stays longer.
 *   toast({ type: 'success', title: 'Saved', message: '...' })
 *   toast({ type: 'error', title: 'Could not accept', error: e })       `error` is turned into plain words (utils/errorText.js)
 *   toastError('Could not accept', e, 'Try again.')                      the same, shorter
 */
export function ToastProvider({ children }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [t, setT] = useState(null);
  // A Modal is drawn above the app's own layer, so a toast raised while one is open would sit behind it: a modal that can raise one
  // mounts <ToastOverlay /> inside itself, and while any is mounted the toast is drawn there instead of at the root.
  const [overlays, setOverlays] = useState(0);
  const registerOverlay = useCallback(() => {
    setOverlays(n => n + 1);
    return () => setOverlays(n => Math.max(0, n - 1));
  }, []);
  const y = useRef(new Animated.Value(-160)).current;
  const timer = useRef(null);

  const hide = useCallback(() => {
    clearTimeout(timer.current);
    Animated.timing(y, { toValue: -160, duration: 180, useNativeDriver: true }).start(() => setT(null));
  }, [y]);

  const toast = useCallback(({ type = 'info', title, message, error, fallback, duration }) => {
    clearTimeout(timer.current);
    const text = message || (error !== undefined ? errorText(error, fallback) : '');
    setT({ type, title: title || TITLE[type] || TITLE.info, message: text });
    y.setValue(-160);
    Animated.spring(y, { toValue: 0, useNativeDriver: true, friction: 9 }).start();
    const ms = duration ?? DURATION[type] ?? 3500;
    if (ms > 0) timer.current = setTimeout(hide, ms);
  }, [y, hide]);

  const toastError = useCallback((title, error, fallback) => toast({ type: 'error', title, error, fallback }), [toast]);

  const Icon = ICON[t?.type] || Info;
  const tone = t?.type === 'error' ? 'danger' : t?.type || 'info';
  const layer = t ? (
        <Animated.View
          pointerEvents="box-none"
          accessibilityLiveRegion="polite"
          style={[{ position: 'absolute', left: space.lg, right: space.lg, top: insets.top + space.sm, transform: [{ translateY: y }], zIndex: 999999, elevation: 999 }]}
        >
          <Pressable
            onPress={hide}
            accessibilityLabel={`${t.title}. ${t.message}. Tap to close.`}
            pressedOpacity={0.92}
            style={[{ flexDirection: 'row', alignItems: 'center', backgroundColor: colors.cardBg, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.cardBorder, paddingHorizontal: space.md + 2, paddingVertical: space.md }, shadows.float]}
          >
            <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: colors[`${tone}Light`], alignItems: 'center', justifyContent: 'center', marginRight: space.md }}>
              <Icon size={20} color={colors[tone]} />
            </View>
            <View style={{ flex: 1, paddingRight: space.xs }}>
              {t.title ? <AppText variant="bodyStrong">{t.title}</AppText> : null}
              {t.message ? <AppText variant="small" color="textSecondary" style={{ marginTop: 2 }}>{t.message}</AppText> : null}
            </View>
            <Pressable onPress={hide} accessibilityLabel="Close" hitSlop={12} style={{ padding: space.xs, marginLeft: space.xs }}>
              <X size={16} color={colors.textSecondary} />
            </Pressable>
          </Pressable>
        </Animated.View>
  ) : null;
  return (
    <Ctx.Provider value={{ toast, toastError, hideToast: hide, layer, registerOverlay }}>
      {children}
      {overlays === 0 ? layer : null}
    </Ctx.Provider>
  );
}
