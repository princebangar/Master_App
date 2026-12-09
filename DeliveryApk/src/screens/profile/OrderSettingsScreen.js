import React, { useState } from 'react';
import { Switch, View } from 'react-native';
import { Bell, MonitorSmartphone, RefreshCw } from 'lucide-react-native';
import { space, useTheme, verticalColor } from '../../theme';
import { VERTICAL_KEYS } from '../../config';
import { useAuth } from '../../context/AuthContext';
import { useDuty } from '../../context/DutyContext';
import { useToast } from '../../context/ToastContext';
import AppText from '../../components/AppText';
import Button from '../../components/Button';
import Card from '../../components/Card';
import Screen from '../../components/Screen';
import { useAlertPermissions } from '../../components/AlertPermissions';
import { useBackgroundRun, BACKGROUND_HOW } from '../../utils/backgroundRun';
import { deliveryAlert } from '../../utils/deliveryAlert';
import { Note, linkReason, useBusy, verticalLabel } from './profileKit';

const BLURB = {
  food: 'Meals from restaurants near you.',
  qc: 'Groceries and essentials from nearby stores, usually short trips.',
};

/** Choose which businesses send you requests. Stored on the phone (AuthContext.setEnabled); at least one must stay on. */
export default function OrderSettingsScreen({ navigation }) {
  const { colors } = useTheme();
  const { toast } = useToast();
  const { verticals, enabledVerticals, prefs, linkNote, setEnabled, relink, features } = useAuth();
  const { isOnline, active } = useDuty();
  const [checking, run] = useBusy();
  const [lastTry, setLastTry] = useState(false);
  const perms = useAlertPermissions();

  const toggle = (v, on) => {
    if (active) { toast({ type: 'warning', title: 'Delivery in progress', message: 'Finish your current delivery before changing order settings.' }); return; }
    if (!on && enabledVerticals.length <= 1 && enabledVerticals.includes(v)) {
      toast({ type: 'warning', title: 'Keep one on', message: 'At least one type of request must stay on so you can receive orders.' });
      return;
    }
    setEnabled(v, on);
  };

  const background = useBackgroundRun();

  const check = () => run(async () => {
    try { await relink(); setLastTry(true); toast({ type: 'info', title: 'Checked', message: 'We looked for your other account again.' }); } catch (e) { toast({ type: 'error', title: 'Could not check', error: e }); }
  });

  return (
    <Screen title="Order settings" onBack={() => navigation.goBack()}>
      <Note>Choose which kinds of delivery requests you want. At least one must stay on.</Note>
      {isOnline ? <Note tone="warning" title="You are online">Changes apply fully the next time you go online. Go offline and online again to use them now.</Note> : null}
      {active ? <Note tone="warning" title="Delivery in progress">You cannot change these settings until your current delivery is done.</Note> : null}

      <Card style={{ marginBottom: space.md }}>
        <AppText variant="h3">Requests when the app is closed</AppText>
        <AppText variant="small" color="textSecondary" style={{ marginBottom: space.md }}>These let a new request ring and open on your screen, even over the lock screen.</AppText>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: space.md }}>
          <Bell size={18} color={perms.notif ? colors.success : colors.warning} />
          <AppText variant="bodyStrong" style={{ flex: 1, marginLeft: space.sm }}>Notifications</AppText>
          {perms.notif ? <AppText variant="smallStrong" color="success">Allowed</AppText> : <Button title="Allow" size="sm" full={false} onPress={perms.askNotifications} />}
        </View>
        {deliveryAlert.available ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: space.md }}>
            <MonitorSmartphone size={18} color={perms.full ? colors.success : colors.warning} />
            <AppText variant="bodyStrong" style={{ flex: 1, marginLeft: space.sm }}>Full-screen alerts</AppText>
            {perms.full ? <AppText variant="smallStrong" color="success">Allowed</AppText> : <Button title="Open settings" size="sm" full={false} onPress={perms.openFullScreen} />}
          </View>
        ) : null}
        {deliveryAlert.available ? (
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <MonitorSmartphone size={18} color={perms.overlay ? colors.success : colors.warning} />
            <AppText variant="bodyStrong" style={{ flex: 1, marginLeft: space.sm }}>Show requests over other apps</AppText>
            {perms.overlay ? <AppText variant="smallStrong" color="success">Allowed</AppText> : <Button title="Open settings" size="sm" full={false} onPress={perms.openOverlay} />}
          </View>
        ) : null}
        {deliveryAlert.available ? (
          <View style={{ marginTop: space.md }}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <MonitorSmartphone size={18} color={background.needed ? colors.warning : colors.success} />
              <AppText variant="bodyStrong" style={{ flex: 1, marginLeft: space.sm }}>Keep running with the screen off</AppText>
              <Button title="Open settings" size="sm" full={false} onPress={background.open} />
            </View>
            <AppText variant="small" color="textSecondary" style={{ marginTop: space.xs }}>{BACKGROUND_HOW}</AppText>
          </View>
        ) : null}
      </Card>

      {VERTICAL_KEYS.filter(v => features[v] !== false).map(v => {
        const has = verticals.includes(v);
        const col = verticalColor(colors, v);
        const on = has && prefs.enabled[v] !== false;
        const reason = has ? null : linkReason(v, linkNote && linkNote[v]);
        return (
          <Card key={v} style={{ marginBottom: space.md }}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <View style={{ width: 6, alignSelf: 'stretch', borderRadius: 3, backgroundColor: col.fg, marginRight: space.md }} />
              <View style={{ flex: 1, paddingRight: space.md }}>
                <AppText variant="h3">{verticalLabel(v)}</AppText>
                <AppText variant="small" color="textSecondary">{BLURB[v]}</AppText>
              </View>
              {has ? (
                <Switch
                  value={on} onValueChange={val => toggle(v, val)} disabled={Boolean(active)}
                  trackColor={{ false: colors.border, true: col.fg }} thumbColor={colors.white} accessibilityLabel={`Receive ${verticalLabel(v)} requests`}
                />
              ) : null}
            </View>
            {reason ? (
              <View style={{ marginTop: space.md }}>
                <Note tone={reason.tone === 'danger' ? 'danger' : 'warning'} style={{ marginBottom: space.md }}>{reason.text}</Note>
                <Button title="Check again" icon={RefreshCw} variant="outline" size="md" loadingTitle="Checking…" loading={checking} onPress={check} />
                {lastTry && !checking ? <AppText variant="small" color="textMuted" style={{ marginTop: space.sm }}>Still not available. We will keep your {verticalLabel(v)} account separate until it is approved.</AppText> : null}
              </View>
            ) : null}
          </Card>
        );
      })}
    </Screen>
  );
}
