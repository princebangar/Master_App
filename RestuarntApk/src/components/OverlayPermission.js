import React, { useCallback, useEffect, useState } from 'react';
import { AppState, Platform, TouchableOpacity, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import AppText from './AppText';
import ConfirmSheet from './ConfirmSheet';
import { radius, useTheme } from '../theme';
import { fs, fw } from '../theme/typography';
import { orderAlert } from '../utils/orderAlert';
import { useBackgroundRun, BACKGROUND_HOW } from '../utils/backgroundRun';

// From Android 11 an app can only open its own "App info" page, so the partner is told the one tap that is left.
const HOW = Platform.Version >= 30 ? 'Tap Allow, then tap "Aodo Partner" in the list and switch it on.' : 'Tap Allow and switch it on.';
const ASKED_KEY = 'overlay_permission_asked_at';
const ASK_AGAIN_MS = 6 * 60 * 60 * 1000; // "Not now" is respected for 6 hours

/** Whether the request card may float over other apps; read again whenever the app comes back (it was just changed in Settings). */
export function useOverlayPermission() {
  const [allowed, setAllowed] = useState(true); // true until we know, so nothing flashes
  const check = useCallback(() => { orderAlert.canDrawOverlays().then(setAllowed); }, []);
  useEffect(() => {
    check();
    const sub = AppState.addEventListener('change', s => { if (s === 'active') check(); });
    return () => sub.remove();
  }, [check]);
  return allowed;
}

/** `what`: the request this partner gets, in words ("a new order" / "a new job"). Asked after sign-in while it is not allowed. */
export function OverlayPrompt({ what }) {
  const allowed = useOverlayPermission();
  const [hidden, setHidden] = useState(true); // true until we know the partner has not just said "Not now"
  useEffect(() => {
    let live = true;
    AsyncStorage.getItem(ASKED_KEY).then(v => { if (live) setHidden(!!v && Date.now() - Number(v) < ASK_AGAIN_MS); }).catch(() => { if (live) setHidden(false); });
    return () => { live = false; };
  }, []);
  const later = () => { setHidden(true); AsyncStorage.setItem(ASKED_KEY, String(Date.now())).catch(() => {}); };
  return (
    <ConfirmSheet
      visible={!allowed && !hidden}
      title="Do not miss a request"
      message={`So ${what} shows on top of whatever you are using, even when this app is closed. ${HOW}`}
      confirmLabel="Allow"
      cancelLabel="Not now"
      onConfirm={() => { later(); orderAlert.openOverlaySettings(); }}
      onClose={later}
    />
  );
}

/** A worker's phone must be allowed to run the app with the screen off, or jobs stop reaching them. Shown on the worker's home. */
export function BackgroundRunRow({ style }) {
  const { colors } = useTheme();
  const { needed, open } = useBackgroundRun();
  if (!orderAlert.available || !needed) return null;
  return (
    <View style={style}>
      <AppText style={{ color: colors.text, fontSize: fs.body, fontWeight: fw.semibold }}>Keep running with the screen off</AppText>
      <AppText style={{ color: colors.textSecondary, fontSize: fs.meta, marginTop: 2 }}>{`Without this you stop getting jobs. ${BACKGROUND_HOW}`}</AppText>
      <TouchableOpacity onPress={open} accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start', paddingHorizontal: 16, marginTop: 10, borderRadius: radius.pill, backgroundColor: colors.primaryLight }}>
        <AppText style={{ color: colors.primary, fontSize: fs.meta, fontWeight: fw.semibold }}>Open settings</AppText>
      </TouchableOpacity>
    </View>
  );
}

/** The status line for a settings screen. */
export function OverlayRow({ style }) {
  const { colors } = useTheme();
  const allowed = useOverlayPermission();
  if (!orderAlert.available) return null;
  return (
    <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 12 }, style]}>
      <View style={{ flex: 1 }}>
        <AppText style={{ color: colors.text, fontSize: fs.body, fontWeight: fw.semibold }}>Show requests over other apps</AppText>
        <AppText style={{ color: allowed ? colors.success : colors.textSecondary, fontSize: fs.meta, marginTop: 2 }}>{allowed ? 'Allowed' : `Off: new requests arrive as a notification only. ${HOW}`}</AppText>
      </View>
      {!allowed && (
        <TouchableOpacity onPress={() => orderAlert.openOverlaySettings()} accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 16, borderRadius: radius.pill, backgroundColor: colors.primaryLight }}>
          <AppText style={{ color: colors.primary, fontSize: fs.meta, fontWeight: fw.semibold }}>Allow</AppText>
        </TouchableOpacity>
      )}
    </View>
  );
}
