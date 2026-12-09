import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  View,
  Text,
  Modal,
  Animated,
  Easing,
  Keyboard,
  PanResponder,
  ActivityIndicator,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
} from 'react-native';
import { AlertCircle, CheckCircle2, Info, Inbox, X, XCircle, TriangleAlert, LogOut, Trash2 } from 'lucide-react-native';
import { haptic } from '../utils/haptics';

const DIALOG_ICONS = { logout: LogOut, delete: Trash2 };
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';

/**
 * Small shared pieces in the app's own look (orange, rounded, soft shadow): loading skeleton, empty and error states, a button with a
 * busy state, a confirm dialog, a toast and a bottom sheet. The data screens use these so every list handles loading, empty and failed.
 */

/** Placeholder block shaped like the content it stands in for. */
export function Skeleton({ width = '100%', height = 16, rounded = radius.md, style }) {
  const { colors, isDark } = useTheme();
  const x = useRef(new Animated.Value(0)).current;
  const [w, setW] = useState(typeof width === 'number' ? width : 0);
  useEffect(() => {
    const loop = Animated.loop(Animated.timing(x, { toValue: 1, duration: 1200, easing: Easing.inOut(Easing.quad), useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [x]);
  const band = Math.max(w * 0.6, 60);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={e => setW(e.nativeEvent.layout.width)}
      style={[{ width, height, borderRadius: rounded, backgroundColor: colors.border, overflow: 'hidden' }, style]}
    >
      {w > 0 ? (
        <Animated.View
          pointerEvents="none"
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            width: band,
            backgroundColor: isDark ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.9)',
            transform: [{ translateX: x.interpolate({ inputRange: [0, 1], outputRange: [-band, w] }) }, { skewX: '-20deg' }],
          }}
        />
      ) : null}
    </View>
  );
}

function StateShell({ icon: Icon, tint, tintBg, title, body, actionLabel, onAction, compact }) {
  const st = useThemedStyles(makeSt);
  return (
    <View style={[st.wrap, compact && st.wrapCompact]} accessibilityLiveRegion="polite">
      <View style={[st.iconWrap, { backgroundColor: tintBg }]}>
        <Icon size={28} color={tint} />
      </View>
      <Text style={st.title}>{title}</Text>
      {body ? <Text style={st.body}>{body}</Text> : null}
      {actionLabel && onAction ? (
        <TouchableOpacity onPress={onAction} activeOpacity={0.85} style={st.action} accessibilityRole="button">
          <Text style={st.actionText}>{actionLabel}</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

/** Nothing here yet: says why and what to do. */
export function EmptyState({ title = 'Nothing here yet', body, actionLabel, onAction, icon = Inbox, compact }) {
  const { colors } = useTheme();
  return (
    <StateShell icon={icon} tint={colors.primary} tintBg={colors.primaryLight} title={title} body={body} actionLabel={actionLabel} onAction={onAction} compact={compact} />
  );
}

/** Load failed: says what happened and offers a retry. */
export function ErrorState({ title = 'Something went wrong', body = 'Please check your connection and try again.', actionLabel = 'Try again', onAction, compact }) {
  const { colors } = useTheme();
  return (
    <StateShell icon={AlertCircle} tint={colors.danger} tintBg={colors.dangerLight} title={title} body={body} actionLabel={actionLabel} onAction={onAction} compact={compact} />
  );
}

/** Orange button with a busy state; a busy or disabled button ignores taps. */
export function Btn({ title, onPress, loading, disabled, outline, small, style, textStyle }) {
  const { colors } = useTheme();
  const b = useThemedStyles(makeB);
  const off = disabled || loading;
  return (
    <TouchableOpacity
      onPress={off ? undefined : onPress}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!off, busy: !!loading }}
      style={[
        b.base,
        small && b.small,
        outline ? b.outline : b.solid,
        off && b.off,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={outline ? colors.primary : colors.onPrimary} />
      ) : (
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={[b.text, outline && { color: colors.primary }, textStyle]}>
          {title}
        </Text>
      )}
    </TouchableOpacity>
  );
}

// ---- confirm dialog ---------------------------------------------------------------------------------------------------

const DialogCtx = createContext({ confirm: () => Promise.resolve(false) });

/** App-wide confirmation: `await confirm({ title, body, confirmLabel, cancelLabel, destructive })` resolves true when confirmed. */
export function DialogProvider({ children }) {
  const { colors } = useTheme();
  const d = useThemedStyles(makeD);
  const [dialog, setDialog] = useState(null);
  const resolver = useRef(null);
  const confirm = useCallback(
    opts =>
      new Promise(resolve => {
        resolver.current = resolve;
        setDialog(opts);
      }),
    [],
  );
  const close = answer => {
    resolver.current?.(answer);
    resolver.current = null;
    setDialog(null);
  };
  const value = useMemo(() => ({ confirm }), [confirm]);
  return (
    <DialogCtx.Provider value={value}>
      {children}
      <Modal visible={!!dialog} transparent animationType="fade" onRequestClose={() => close(false)}>
        <View style={d.wrap}>
          {dialog ? (
            <View style={d.box} accessibilityViewIsModal>
              {DIALOG_ICONS[dialog.icon] ? (
                <View style={[d.iconWrap, { backgroundColor: dialog.destructive ? colors.dangerLight : colors.primaryLight }]}>
                  {React.createElement(DIALOG_ICONS[dialog.icon], { size: 26, color: dialog.destructive ? colors.danger : colors.primary })}
                </View>
              ) : null}
              <Text style={[d.title, !!dialog.icon && d.centered]}>{dialog.title}</Text>
              {dialog.body ? <Text style={[d.body, !!dialog.icon && d.bodyFixed]}>{dialog.body}</Text> : null}
              <View style={d.row}>
                <Btn title={dialog.cancelLabel || 'Cancel'} outline small onPress={() => close(false)} style={d.btn} />
                <Btn
                  title={dialog.confirmLabel || 'OK'}
                  small
                  onPress={() => close(true)}
                  style={[d.btn, dialog.destructive && { backgroundColor: colors.danger }]}
                />
              </View>
            </View>
          ) : null}
        </View>
        <ToastOverlay />
      </Modal>
    </DialogCtx.Provider>
  );
}
export const useDialog = () => useContext(DialogCtx);

// ---- toast ------------------------------------------------------------------------------------------------------------

const ToastCtx = createContext({ show: () => {}, layer: null, registerOverlay: () => () => {} });

// one entry per tone: icon, default time on screen, haptic. `danger` is an alias of `error`; an unknown tone is `info`.
const TOASTS = {
  success: { Icon: CheckCircle2, ms: 2500, haptic: null },
  info: { Icon: Info, ms: 3000, haptic: null },
  warning: { Icon: TriangleAlert, ms: 4000, haptic: 'light' },
  error: { Icon: XCircle, ms: 4500, haptic: 'error' },
};
const toastTone = tone => (tone === 'danger' ? 'error' : TOASTS[tone] ? tone : 'info');
const SWIPE_AWAY = 80;

/**
 * A short message above the bottom bar: `show(text, { tone: 'success' | 'info' | 'warning' | 'error' (or 'danger'), title, duration,
 * action: { label, onPress } })`. Slides in, swipe sideways or tap to dismiss, moves above the keyboard. A new toast replaces the old one.
 */
export function ToastProvider({ children }) {
  const { colors } = useTheme();
  const t = useThemedStyles(makeT);
  const insetB = useSafeAreaInsets().bottom;
  const [toast, setToast] = useState(null);
  // A Modal is drawn above the app's own layer, so a toast raised while one is open would sit behind it: a modal that can raise one
  // mounts <ToastOverlay /> inside itself, and while any is mounted the toast is drawn there instead of at the root.
  const [overlays, setOverlays] = useState(0);
  const registerOverlay = useCallback(() => {
    setOverlays(n => n + 1);
    return () => setOverlays(n => Math.max(0, n - 1));
  }, []);
  const [kb, setKb] = useState(0);
  const timer = useRef(null);
  const nextId = useRef(0);
  const p = useRef(new Animated.Value(0)).current; // 0 hidden, 1 shown
  const dx = useRef(new Animated.Value(0)).current; // swipe offset
  const hide = useCallback(() => {
    clearTimeout(timer.current);
    Animated.timing(p, { toValue: 0, duration: 180, easing: Easing.in(Easing.quad), useNativeDriver: true }).start(({ finished }) => {
      if (finished) setToast(null);
    });
  }, [p]);
  const hideRef = useRef(hide);
  hideRef.current = hide;
  const show = useCallback(
    (text, opts = {}) => {
      if (!text) return;
      const tone = toastTone(opts.tone);
      const spec = TOASTS[tone];
      clearTimeout(timer.current);
      p.setValue(0);
      dx.setValue(0);
      nextId.current += 1;
      setToast({ id: nextId.current, text: String(text), title: opts.title, tone, action: opts.action });
      Animated.timing(p, { toValue: 1, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
      if (spec.haptic) haptic(spec.haptic);
      const ms = opts.duration || (opts.action ? Math.max(spec.ms, 5000) : spec.ms);
      timer.current = setTimeout(() => hideRef.current(), ms);
    },
    [p, dx],
  );
  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 8 && Math.abs(g.dx) > Math.abs(g.dy),
      onPanResponderGrant: () => clearTimeout(timer.current),
      onPanResponderMove: (_, g) => dx.setValue(g.dx),
      onPanResponderRelease: (_, g) => {
        if (Math.abs(g.dx) > SWIPE_AWAY) {
          Animated.timing(dx, { toValue: g.dx > 0 ? 500 : -500, duration: 160, useNativeDriver: false }).start(() => {
            setToast(null);
            dx.setValue(0);
          });
        } else {
          Animated.spring(dx, { toValue: 0, useNativeDriver: false }).start();
          timer.current = setTimeout(() => hideRef.current(), 2000);
        }
      },
      onPanResponderTerminate: () => Animated.spring(dx, { toValue: 0, useNativeDriver: false }).start(),
    }),
  ).current;
  useEffect(() => {
    const a = Keyboard.addListener('keyboardDidShow', e => setKb(e.endCoordinates?.height || 0));
    const b = Keyboard.addListener('keyboardDidHide', () => setKb(0));
    return () => {
      a.remove();
      b.remove();
      clearTimeout(timer.current);
    };
  }, []);
  const spec = toast ? TOASTS[toast.tone] : null;
  const accent = { success: colors.success, info: colors.blue, warning: colors.gold, error: colors.danger }[toast?.tone] || colors.blue;
  const tint = { success: colors.greenLight, info: `${colors.blue}1F`, warning: `${colors.gold}26`, error: colors.dangerLight }[toast?.tone];
  const layer = toast ? (
        <View pointerEvents="box-none" style={[t.wrap, { bottom: kb > 0 ? kb + 12 : 100 + Math.max(0, insetB - 8) }]}>
          <Animated.View
            style={{ width: '100%', alignItems: 'center', opacity: p, transform: [{ translateY: p.interpolate({ inputRange: [0, 1], outputRange: [24, 0] }) }] }}
          >
            <Animated.View style={[t.box, { transform: [{ translateX: dx }] }]} {...pan.panHandlers}>
              <TouchableOpacity
                activeOpacity={0.9}
                onPress={hide}
                style={t.row}
                accessibilityRole="alert"
                accessibilityLiveRegion={toast.tone === 'error' ? 'assertive' : 'polite'}
                accessibilityLabel={[toast.title, toast.text].filter(Boolean).join('. ')}
                accessibilityHint="Double tap to dismiss"
              >
                <View style={[t.bar, { backgroundColor: accent }]} />
                <View style={[t.icon, { backgroundColor: tint }]}>
                  <spec.Icon size={20} color={accent} />
                </View>
                <View style={t.body}>
                  {toast.title ? <Text style={t.title}>{toast.title}</Text> : null}
                  <Text style={t.text} numberOfLines={3}>
                    {toast.text}
                  </Text>
                </View>
              </TouchableOpacity>
              {toast.action?.label ? (
                <TouchableOpacity
                  onPress={() => {
                    hide();
                    toast.action.onPress?.();
                  }}
                  style={t.action}
                  accessibilityRole="button"
                >
                  <Text style={[t.actionText, { color: colors.primary }]}>{toast.action.label}</Text>
                </TouchableOpacity>
              ) : null}
            </Animated.View>
          </Animated.View>
        </View>
  ) : null;
  const value = useMemo(() => ({ show, layer, registerOverlay }), [show, layer, registerOverlay]);
  return (
    <ToastCtx.Provider value={value}>
      {children}
      {overlays === 0 ? layer : null}
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

/** Put this inside a Modal that can raise a toast, so the toast shows above it. It draws nothing until a toast is showing. */
export function ToastOverlay() {
  const { layer, registerOverlay } = useContext(ToastCtx);
  useEffect(() => registerOverlay(), [registerOverlay]);
  return layer;
}

// ---- bottom sheet -----------------------------------------------------------------------------------------------------

/** Slide-up panel with a title, scrolling content and an optional pinned footer. */
export function BottomSheet({ visible, onClose, title, children, footer, tall }) {
  const sh = useThemedStyles(makeSh);
  const insets = useSafeAreaInsets();
  const insetB = insets.bottom;
  const { colors } = useTheme();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={sh.backdrop}>
        {tall ? null : <TouchableOpacity style={sh.dismiss} activeOpacity={1} onPress={onClose} accessibilityLabel="Close" />}
        <View style={[sh.sheet, tall && sh.tall, tall && { paddingTop: insets.top + 8 }, { paddingBottom: insetB }]} accessibilityViewIsModal>
          {tall ? null : <View style={sh.grab} />}
          {title ? (
            <View style={sh.head}>
              <Text style={[sh.title, { flex: 1 }]} numberOfLines={2} accessibilityRole="header">
                {title}
              </Text>
              <TouchableOpacity onPress={onClose} style={sh.x} accessibilityRole="button" accessibilityLabel="Close">
                <X size={22} color={colors.text} />
              </TouchableOpacity>
            </View>
          ) : null}
          <ScrollView keyboardShouldPersistTaps="handled" style={sh.body} showsVerticalScrollIndicator={false}>
            {children}
          </ScrollView>
          {footer ? <View style={sh.footer}>{footer}</View> : null}
        </View>
      </View>
      <ToastOverlay />
    </Modal>
  );
}

const makeSt = colors => StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center', padding: 24, paddingTop: 48 },
  wrapCompact: { paddingVertical: 24 },
  iconWrap: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 18, fontWeight: '600', color: colors.text, marginTop: 16, textAlign: 'center' },
  body: { fontSize: 14, color: colors.textSecondary, marginTop: 8, textAlign: 'center', lineHeight: 20 },
  action: {
    marginTop: 20,
    minHeight: 44,
    paddingHorizontal: 24,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: { color: colors.primary, fontWeight: '600', fontSize: 14 },
});
const makeB = colors => StyleSheet.create({
  base: { minHeight: 52, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20 },
  small: { minHeight: 44 },
  solid: { backgroundColor: colors.primary, ...shadow },
  outline: { backgroundColor: 'transparent', borderWidth: 1.5, borderColor: colors.primary },
  off: { opacity: 0.5 },
  text: { color: colors.onPrimary, fontSize: 15, fontWeight: '600' },
});
const makeD = colors => StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.overlay, alignItems: 'center', justifyContent: 'center', padding: 24 },
  box: { width: '100%', maxWidth: 360, backgroundColor: colors.surface, borderRadius: radius.lg, padding: 20 },
  title: { fontSize: 18, fontWeight: '600', color: colors.text },
  body: { fontSize: 14, color: colors.textSecondary, marginTop: 8, lineHeight: 20 },
  row: { flexDirection: 'row', gap: 10, marginTop: 20 },
  btn: { flex: 1 },
  iconWrap: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', alignSelf: 'center', marginBottom: 14 },
  centered: { textAlign: 'center' },
  // dialogs that carry an icon share one body height (three lines), so Log out and Delete account are the same size
  bodyFixed: { textAlign: 'center', minHeight: 60 },
});
const makeT = colors => StyleSheet.create({
  wrap: { position: 'absolute', left: 16, right: 16, bottom: 100, alignItems: 'center' },
  box: {
    maxWidth: 420,
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: 'hidden',
    ...shadow,
  },
  row: { flex: 1, flexDirection: 'row', alignItems: 'center', minHeight: 56, paddingVertical: 8, paddingRight: 12 },
  bar: { width: 4, alignSelf: 'stretch', marginRight: 12 },
  icon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  body: { flex: 1, marginLeft: 12 },
  title: { color: colors.text, fontSize: 14, fontWeight: '700', marginBottom: 2 },
  text: { color: colors.text, fontSize: 14, fontWeight: '500', lineHeight: 20 },
  action: { minHeight: 44, minWidth: 44, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center' },
  actionText: { fontSize: 14, fontWeight: '700' },
});
const makeSh = colors => StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: colors.overlay, justifyContent: 'flex-end' },
  dismiss: { flex: 1 },
  sheet: { backgroundColor: colors.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, maxHeight: '88%', paddingHorizontal: 20, paddingTop: 10 },
  grab: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: colors.border, marginBottom: 12 },
  title: { fontSize: 18, fontWeight: '600', color: colors.text, marginBottom: 8 },
  tall: { height: '100%', maxHeight: '100%', borderTopLeftRadius: 0, borderTopRightRadius: 0 },
  head: { flexDirection: 'row', alignItems: 'center', marginBottom: 8 },
  x: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginRight: -10 },
  body: { flexGrow: 0, flexShrink: 1 },
  footer: { paddingVertical: 14 },
});
