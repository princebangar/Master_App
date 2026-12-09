import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, PermissionsAndroid, Platform, ScrollView, StatusBar, TouchableOpacity, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BatteryCharging, Bell, Camera, Check, Layers, MapPin, Maximize, ShieldCheck } from 'lucide-react-native';
import { Alert } from '../components/AppAlert';
import AppText from '../components/AppText';
import { GradientButton } from './auth/Decor';
import { radius, useTheme } from '../theme';
import { fs, fw, lh } from '../theme/typography';
import { orderAlert } from '../utils/orderAlert';
import { useBackgroundRun, BACKGROUND_HOW } from '../utils/backgroundRun';

const DONE_KEY = 'permissions_intro_done';
const SKIP_KEY = 'permissions_intro_skipped_at';
const SKIP_MS = 6 * 60 * 60 * 1000; // "Skip for now" is respected for 6 hours
const FIRST_ASK_MS = 1200; // let the launch animation leave before the first dialog
const ANDROID = Platform.OS === 'android';
const P = PermissionsAndroid.PERMISSIONS;
const OVERLAY_HOW = Platform.Version >= 30 ? 'In the list tap "Aodo Partner" and switch it on.' : 'Switch it on.';

// Runtime permissions: one system dialog for all of them. Notifications only need asking from Android 13.
const RUNTIME = [
  { key: 'notify', perm: P.POST_NOTIFICATIONS, Icon: Bell, title: 'Notifications', why: 'New orders, jobs and account updates.', skip: !ANDROID || Platform.Version < 33 },
  { key: 'camera', perm: P.CAMERA, Icon: Camera, title: 'Camera', why: 'Photos of documents, dishes and products.' },
  { key: 'location', perm: P.ACCESS_FINE_LOCATION, Icon: MapPin, title: 'Location', why: 'Place your outlet on the map; share a worker\'s position on duty.' },
].filter(r => !r.skip);

async function runtimeState() {
  const out = {};
  for (const r of RUNTIME) {
    try { out[r.key] = await PermissionsAndroid.check(r.perm); } catch { out[r.key] = true; }
  }
  return out;
}

/** Whether the launch should show the permissions screen: never finished, or something important is still off and it was not skipped lately. */
export async function shouldAskPermissions() {
  if (!ANDROID) return false;
  try {
    const [done, skipped] = await Promise.all([AsyncStorage.getItem(DONE_KEY), AsyncStorage.getItem(SKIP_KEY)]);
    if (skipped && Date.now() - Number(skipped) < SKIP_MS) return false;
    if (!done) return true;
    const [rt, overlay, full] = await Promise.all([runtimeState(), orderAlert.canDrawOverlays(), orderAlert.canUseFullScreen()]);
    return !overlay || !full || (rt.notify === false);
  } catch {
    return false;
  }
}

/**
 * Shown once after the splash (and again while notifications, the floating card or full-screen alerts are off): every permission the partner
 * app needs, asked together, so the camera, a new order or the map never stop to ask later. `onDone` continues to the app.
 *
 * The app asks by itself, one after the other: the system dialog for notifications / camera / location, then for each permission Android
 * only gives on a settings page a dialog whose "Allow" opens that page, and the next one when the partner comes back. Each is asked
 * once per visit (no loop for someone who says no); the rows and the button below stay for trying again.
 */
export default function PermissionsScreen({ onDone }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const battery = useBackgroundRun();
  const [rt, setRt] = useState({});
  const [overlay, setOverlay] = useState(true);
  const [full, setFull] = useState(true);
  const [busy, setBusy] = useState(false);
  const blocked = useRef(false); // a runtime permission was refused for good: only the App info page can allow it now
  const asked = useRef(new Set()); // what was already asked by itself on this visit
  const asking = useRef(false);
  const inSettings = useRef(false); // a settings page was opened from a dialog: ask the next one on return
  const alive = useRef(true);
  const ask = useRef(() => {});
  const batteryRef = useRef(battery);
  batteryRef.current = battery;

  const refresh = useCallback(async () => {
    const [r, o, f] = await Promise.all([runtimeState(), orderAlert.canDrawOverlays(), orderAlert.canUseFullScreen()]);
    setRt(r); setOverlay(o); setFull(f);
  }, []);
  useEffect(() => {
    alive.current = true;
    refresh();
    const first = setTimeout(() => ask.current(), FIRST_ASK_MS);
    let next;
    const sub = AppState.addEventListener('change', s => {
      if (s !== 'active') return;
      refresh();
      if (inSettings.current) { inSettings.current = false; next = setTimeout(() => ask.current(), 500); }
    });
    return () => { alive.current = false; clearTimeout(first); clearTimeout(next); sub.remove(); };
  }, [refresh]);

  const rows = [
    ...RUNTIME.map(r => ({ ...r, ok: rt[r.key] !== false })),
    orderAlert.available && { key: 'overlay', Icon: Layers, title: 'Display over other apps', why: `A new order shows on top of any app, even with this app closed. ${OVERLAY_HOW}`, ok: overlay, open: () => orderAlert.openOverlaySettings() },
    orderAlert.available && Platform.Version >= 34 && { key: 'full', Icon: Maximize, title: 'Full-screen alerts', why: 'A new order opens full screen, even on the lock screen.', ok: full, open: () => orderAlert.openFullScreenSettings() },
    orderAlert.available && battery.needed && { key: 'battery', Icon: BatteryCharging, title: 'Run with the screen off', why: BACKGROUND_HOW, ok: false, open: battery.open },
  ].filter(Boolean);
  const missing = rows.filter(r => !r.ok);
  const allOk = missing.length === 0;

  const finish = () => { AsyncStorage.setItem(DONE_KEY, '1').catch(() => {}); AsyncStorage.removeItem(SKIP_KEY).catch(() => {}); onDone(); };
  const skip = () => { AsyncStorage.setItem(SKIP_KEY, String(Date.now())).catch(() => {}); onDone(); };

  ask.current = async () => {
    if (asking.current || !alive.current) return;
    asking.current = true;
    try {
      const now = await runtimeState();
      const left = RUNTIME.filter(r => now[r.key] === false);
      if (left.length && !asked.current.has('runtime')) {
        asked.current.add('runtime');
        const res = await PermissionsAndroid.requestMultiple(left.map(r => r.perm));
        if (Object.values(res).includes(PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN)) blocked.current = true;
        await refresh();
      }
      const [r, o, full_] = await Promise.all([runtimeState(), orderAlert.canDrawOverlays(), orderAlert.canUseFullScreen()]);
      if (!alive.current) return;
      const pages = orderAlert.available ? [
        !o && { key: 'overlay', title: 'Display over other apps', why: `So a new order shows on top of any app. ${OVERLAY_HOW} Then press back.`, open: () => orderAlert.openOverlaySettings() },
        Platform.Version >= 34 && !full_ && { key: 'full', title: 'Full-screen alerts', why: 'So a new order opens full screen. Switch it on, then press back.', open: () => orderAlert.openFullScreenSettings() },
        batteryRef.current.needed && { key: 'battery', title: 'Run with the screen off', why: BACKGROUND_HOW, open: batteryRef.current.open },
      ].filter(Boolean) : [];
      const page = pages.find(p => !asked.current.has(p.key));
      if (page) {
        asked.current.add(page.key);
        Alert.alert(page.title, page.why, [
          { text: 'Later', style: 'cancel', onPress: () => setTimeout(() => ask.current(), 300) },
          { text: 'Allow', onPress: () => { inSettings.current = true; page.open(); } },
        ]);
      } else if (!pages.length && RUNTIME.every(x => r[x.key] !== false)) {
        finish(); // everything is allowed: nothing to tap
      }
    } finally {
      asking.current = false;
    }
  };

  // The button, for trying again: one tap at a time, first every runtime permission in one dialog, then each settings page in turn (the screen re-checks on return).
  const allowNext = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const runtimeLeft = RUNTIME.filter(r => rt[r.key] === false);
      if (runtimeLeft.length && !blocked.current) {
        const res = await PermissionsAndroid.requestMultiple(runtimeLeft.map(r => r.perm));
        if (Object.values(res).includes(PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN)) blocked.current = true;
        await refresh();
        return;
      }
      if (runtimeLeft.length) { Linking.openSettings().catch(() => {}); return; }
      const next = missing.find(r => r.open);
      if (next) next.open();
    } finally {
      setBusy(false);
    }
  };
  const allowOne = async row => {
    if (busy || row.ok) return;
    if (row.open) { row.open(); return; }
    setBusy(true);
    try {
      const r = await PermissionsAndroid.request(row.perm);
      if (r === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) Linking.openSettings().catch(() => {});
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top, paddingBottom: insets.bottom }}>
      <StatusBar barStyle="dark-content" backgroundColor={colors.bg} />
      <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 24 }} showsVerticalScrollIndicator={false}>
        <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginTop: 12 }}>
          <ShieldCheck color={colors.primary} size={28} />
        </View>
        <AppText style={{ color: colors.text, fontSize: fs.title, fontWeight: fw.bold, marginTop: 16 }}>Allow what the app needs</AppText>
        <AppText style={{ color: colors.textSecondary, fontSize: fs.body, lineHeight: lh.body, marginTop: 6 }}>
          Give these once now, so a new order is never missed and the camera or map open straight away later.
        </AppText>

        <View style={{ marginTop: 20, gap: 10 }}>
          {rows.map(row => (
            <TouchableOpacity
              key={row.key}
              activeOpacity={row.ok ? 1 : 0.8}
              onPress={() => allowOne(row)}
              disabled={row.ok || busy}
              accessibilityRole="button"
              accessibilityLabel={`${row.title}: ${row.ok ? 'allowed' : 'allow'}`}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, backgroundColor: colors.cardBg }}
            >
              <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: row.ok ? colors.successLight : colors.primaryLight, alignItems: 'center', justifyContent: 'center' }}>
                <row.Icon color={row.ok ? colors.success : colors.primary} size={20} />
              </View>
              <View style={{ flex: 1 }}>
                <AppText style={{ color: colors.text, fontSize: fs.body, fontWeight: fw.semibold }}>{row.title}</AppText>
                <AppText style={{ color: colors.textSecondary, fontSize: fs.meta, marginTop: 2 }}>{row.why}</AppText>
              </View>
              {row.ok ? (
                <Check color={colors.success} size={20} />
              ) : (
                <View style={{ minHeight: 32, justifyContent: 'center', paddingHorizontal: 12, borderRadius: radius.pill, backgroundColor: colors.primaryLight }}>
                  <AppText style={{ color: colors.primary, fontSize: fs.meta, fontWeight: fw.semibold }}>Allow</AppText>
                </View>
              )}
            </TouchableOpacity>
          ))}
        </View>
      </ScrollView>

      <View style={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 12, gap: 6 }}>
        <GradientButton
          title={allOk ? 'Continue' : missing.length === rows.length ? 'Allow all' : 'Allow next'}
          loading={busy}
          color={colors.primary}
          onPress={allOk ? finish : allowNext}
        />
        {!allOk && (
          <TouchableOpacity onPress={skip} disabled={busy} accessibilityRole="button" style={{ minHeight: 44, alignItems: 'center', justifyContent: 'center' }}>
            <AppText style={{ color: colors.textSecondary, fontSize: fs.body, fontWeight: fw.semibold }}>Skip for now</AppText>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}
