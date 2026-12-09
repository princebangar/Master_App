import React, { createContext, useContext, useEffect, useState, useRef, useCallback } from 'react';
import { Animated, StyleSheet, TouchableOpacity, View, Platform } from 'react-native';
import AppText from '../components/AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AlertCircle, CheckCircle2, Info, AlertTriangle, X } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { fs, lh, fw } from '../theme/typography';

const ToastContext = createContext({
  showToast: () => {},
  hideToast: () => {},
  registerOverlay: () => () => {},
  view: null,
});

export const useToast = () => useContext(ToastContext);

/** The toast itself: positioned from the top safe area; drawn at the app root, or inside a modal by <ToastOverlay />. */
function ToastCard({ toast, opacity, translateY, onHide }) {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const isError = toast.type === 'error';
  const isSuccess = toast.type === 'success';
  const isWarning = toast.type === 'warning';

  const topInset = Math.max(insets.top, Platform.OS === 'android' ? 14 : 32);

  const iconColor = isError
    ? (colors.danger || '#DC2626')
    : isSuccess
    ? (colors.success || '#059669')
    : isWarning
    ? (colors.warning || '#D97706')
    : (colors.primary || '#0F8F7D');

  const iconBg = isError
    ? (isDark ? 'rgba(239, 68, 68, 0.2)' : '#FEE2E2')
    : isSuccess
    ? (isDark ? 'rgba(16, 185, 129, 0.2)' : '#DCFCE7')
    : isWarning
    ? (isDark ? 'rgba(245, 158, 11, 0.2)' : '#FEF3C7')
    : (isDark ? 'rgba(255, 107, 0, 0.2)' : colors.primaryLight || '#FFF7ED');

  return (
        <>
          <Animated.View
            style={[
              styles.toastContainer,
              {
                top: topInset + 6,
                opacity,
                transform: [{ translateY }],
              },
            ]}
            pointerEvents="box-none"
          >
            <TouchableOpacity
              activeOpacity={0.92}
              onPress={onHide}
              style={[
                styles.toastCard,
                {
                  backgroundColor: colors.cardBg || (isDark ? '#181C26' : '#FFFFFF'),
                  borderColor: colors.cardBorder || (isDark ? '#272E3F' : '#E2E8F0'),
                },
              ]}
            >
              <View style={[styles.iconWrap, { backgroundColor: iconBg }]}>
                {isError ? (
                  <AlertCircle size={20} color={iconColor} />
                ) : isSuccess ? (
                  <CheckCircle2 size={20} color={iconColor} />
                ) : isWarning ? (
                  <AlertTriangle size={20} color={iconColor} />
                ) : (
                  <Info size={20} color={iconColor} />
                )}
              </View>

              <View style={styles.body}>
                <AppText style={[styles.title, { color: colors.text || (isDark ? '#FFFFFF' : '#0F172A') }]}>
                  {toast.title}
                </AppText>
                <AppText style={[styles.msg, { color: colors.textSecondary || (isDark ? '#94A3B8' : '#64748B') }]}>
                  {toast.message}
                </AppText>
              </View>

              <TouchableOpacity
                onPress={onHide}
                hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                style={styles.closeBtn}
                activeOpacity={0.7}
              >
                <X size={16} color={colors.textSecondary || (isDark ? '#94A3B8' : '#94A3B8')} />
              </TouchableOpacity>
            </TouchableOpacity>
          </Animated.View>
        </>
  );
}

/** Put this inside a Modal that can raise a toast, so the toast shows above it. It renders nothing until a toast is showing. */
export function ToastOverlay() {
  const { view, hideToast, registerOverlay } = useContext(ToastContext);
  useEffect(() => registerOverlay(), [registerOverlay]);
  if (!view?.toast.visible) return null;
  return <ToastCard toast={view.toast} opacity={view.opacity} translateY={view.translateY} onHide={hideToast} />;
}

export function ToastProvider({ children }) {
  const [toast, setToast] = useState({
    visible: false,
    type: 'error', // 'error' | 'success' | 'warning' | 'info'
    title: '',
    message: '',
  });

  // Modals sit above the app's own layer, so a toast raised while one is open would be hidden behind it: a modal that can raise
  // one mounts <ToastOverlay /> inside itself, and while any is mounted the toast is drawn there instead of at the root.
  const [overlays, setOverlays] = useState(0);
  const registerOverlay = useCallback(() => {
    setOverlays(n => n + 1);
    return () => setOverlays(n => Math.max(0, n - 1));
  }, []);

  const translateY = useRef(new Animated.Value(-160)).current;
  const opacity = useRef(new Animated.Value(0)).current;
  const timerRef = useRef(null);

  const hideToast = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    Animated.parallel([
      Animated.timing(translateY, {
        toValue: -160,
        duration: 200,
        useNativeDriver: true,
      }),
      Animated.timing(opacity, {
        toValue: 0,
        duration: 160,
        useNativeDriver: true,
      }),
    ]).start(() => {
      setToast(prev => ({ ...prev, visible: false }));
    });
  }, [opacity, translateY]);

  const showToast = useCallback(
    ({ type = 'error', title, message, duration = 4000 }) => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }

      setToast({
        visible: true,
        type,
        title: title || (type === 'error' ? 'Something went wrong' : type === 'success' ? 'Success' : 'Notice'),
        message: message || '',
      });

      translateY.setValue(-160);
      opacity.setValue(0);

      Animated.parallel([
        Animated.spring(translateY, {
          toValue: 0,
          friction: 8,
          tension: 80,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: 180,
          useNativeDriver: true,
        }),
      ]).start();

      if (duration > 0) {
        timerRef.current = setTimeout(() => {
          hideToast();
        }, duration);
      }
    },
    [hideToast, opacity, translateY]
  );

  return (
    <ToastContext.Provider value={{ showToast, hideToast, registerOverlay, view: { toast, opacity, translateY } }}>
      <View style={styles.rootWrapper}>
        {children}
        {toast.visible && overlays === 0 && <ToastCard toast={toast} opacity={opacity} translateY={translateY} onHide={hideToast} />}
      </View>
    </ToastContext.Provider>
  );
}

const styles = StyleSheet.create({
  rootWrapper: {
    flex: 1,
  },
  toastContainer: {
    position: 'absolute',
    left: 16,
    right: 16,
    zIndex: 999999,
    elevation: 999,
  },
  toastCard: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    shadowColor: '#000',
    shadowOpacity: 0.14,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 12,
  },
  iconWrap: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  body: {
    flex: 1,
    paddingRight: 6,
  },
  title: {
    fontSize: fs.label,
    fontWeight: fw.semibold,
    letterSpacing: 0.1,
    marginBottom: 2,
  },
  msg: {
    fontSize: fs.meta,
    fontWeight: fw.medium,
    lineHeight: lh.meta,
  },
  closeBtn: {
    padding: 6,
    marginLeft: 4,
  },
});
