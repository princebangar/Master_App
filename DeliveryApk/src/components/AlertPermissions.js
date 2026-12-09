import React, { useCallback, useEffect, useState } from 'react';
import { AppState, Linking, PermissionsAndroid, Platform, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Bell, CheckCircle2, MonitorSmartphone } from 'lucide-react-native';
import { radius, space, useTheme } from '../theme';
import { deliveryAlert } from '../utils/deliveryAlert';
import { useBackgroundRun, BACKGROUND_HOW } from '../utils/backgroundRun';
import AppText from './AppText';
import Button from './Button';
import Sheet from './Sheet';

const ASKED_KEY = 'alert_permissions_asked_at';
const ASK_AGAIN_MS = 6 * 60 * 60 * 1000; // "Not now" is respected for 6 hours

/**
 * Whether this phone lets a delivery request reach the rider with the app CLOSED:
 *   notif  the notification permission (Android 13+ asks; earlier versions always allow it)
 *   full   the "full-screen alerts" permission (Android 14+ lets the rider switch it off; earlier versions always allow it)
 * `true` = allowed. Re-checked whenever the app comes back to the front (the rider may have just changed it in Settings).
 */
export function useAlertPermissions() {
  const [state, setState] = useState({ notif: true, full: true, overlay: true, ready: false });
  const check = useCallback(async () => {
    let notif = true;
    try {
      if (Platform.OS === 'android' && Platform.Version >= 33) notif = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
    } catch { notif = true; }
    const full = await deliveryAlert.canUseFullScreen();
    const overlay = await deliveryAlert.canDrawOverlays();
    setState({ notif, full, overlay, ready: true });
    return { notif, full, overlay };
  }, []);
  useEffect(() => {
    check();
    const sub = AppState.addEventListener('change', s => { if (s === 'active') check(); });
    return () => sub.remove();
  }, [check]);

  const askNotifications = useCallback(async () => {
    try {
      const r = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
      // "Don't ask again" was chosen once: the system dialog cannot open any more, so send the rider to the app's settings.
      if (r === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) Linking.openSettings();
    } catch { Linking.openSettings(); }
    await check();
  }, [check]);

  return { ...state, check, askNotifications, openFullScreen: () => deliveryAlert.openFullScreenSettings(), openOverlay: () => deliveryAlert.openOverlaySettings() };
}

function Step({ icon: Icon, title, text, granted, action, onPress }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', marginBottom: space.lg }}>
      <View style={{ width: 40, height: 40, borderRadius: radius.pill, backgroundColor: granted ? colors.successLight : colors.primaryLight, alignItems: 'center', justifyContent: 'center' }}>
        {granted ? <CheckCircle2 size={20} color={colors.success} /> : <Icon size={20} color={colors.primary} />}
      </View>
      <View style={{ flex: 1, marginLeft: space.md }}>
        <AppText variant="bodyStrong">{title}</AppText>
        <AppText variant="small" color="textSecondary" style={{ marginTop: 2 }}>{text}</AppText>
        {granted ? (
          <AppText variant="smallStrong" color="success" style={{ marginTop: space.sm }}>Allowed</AppText>
        ) : (
          <Button title={action} size="sm" full={false} onPress={onPress} style={{ marginTop: space.sm, alignSelf: 'flex-start' }} />
        )}
      </View>
    </View>
  );
}

/**
 * Asked once after sign-in (and again 6 hours after "Not now") while something is missing: without these, a new delivery request cannot ring
 * or open on the lock screen when the app is closed, and the rider would miss it.
 */
export default function AlertPermissionSheet() {
  const { notif, full, overlay, ready, askNotifications, openFullScreen, openOverlay } = useAlertPermissions();
  const [snoozed, setSnoozed] = useState(true); // true until we know the rider has not just said "Not now"
  useEffect(() => {
    let live = true;
    AsyncStorage.getItem(ASKED_KEY).then(v => { if (live) setSnoozed(!!v && Date.now() - Number(v) < ASK_AGAIN_MS); }).catch(() => { if (live) setSnoozed(false); });
    return () => { live = false; };
  }, []);

  const later = () => {
    setSnoozed(true);
    AsyncStorage.setItem(ASKED_KEY, String(Date.now())).catch(() => {});
  };
  const background = useBackgroundRun();
  const missing = ready && (!notif || !full || !overlay || background.needed);
  return (
    <Sheet
      visible={missing && !snoozed}
      onClose={later}
      title="Do not miss a request"
      subtitle="Allow these so a new delivery request rings and opens on your screen, even when the app is closed."
      footer={<Button title="Not now" variant="ghost" onPress={later} />}
    >
      <View style={{ marginTop: space.sm }}>
        <Step icon={Bell} title="Notifications" text="Shows a request the moment it is sent to you." granted={notif} action="Allow notifications" onPress={askNotifications} />
        {deliveryAlert.available ? (
          <Step icon={MonitorSmartphone} title="Full-screen alerts" text="Opens the request over the lock screen and wakes the phone. Turn on 'Allow full screen notifications' for this app." granted={full} action="Open settings" onPress={openFullScreen} />
        ) : null}
        {deliveryAlert.available ? (
          <Step icon={MonitorSmartphone} title="Show requests over other apps" text="A request lasts only seconds. This shows a food, grocery, ride or parcel request with Accept and Reject on top of whatever you are using, even when this app is closed. If 'App info' opens, tap 'Display over other apps' at the bottom and switch it on." granted={overlay} action="Open settings" onPress={openOverlay} />
        ) : null}
        {deliveryAlert.available ? (
          <Step icon={MonitorSmartphone} title="Keep running with the screen off" text={`Without this the phone stops sharing your location and you stop getting requests. ${BACKGROUND_HOW}`} granted={!background.needed} action="Open settings" onPress={background.open} />
        ) : null}
      </View>
    </Sheet>
  );
}
