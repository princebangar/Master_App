import React, { useCallback, useEffect, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { ChevronRight, Clock, MapPinOff, ShieldAlert } from 'lucide-react-native';
import { radius, space, useTheme, verticalColor } from '../../theme';
import { useJobs } from '../../context/JobContext';
import { fetchTaxiHistory } from '../../api/taxi';
import { greeting, rupees } from '../../utils/format';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import Card from '../../components/Card';
import DutySwitch from '../../components/DutySwitch';
import Pressable from '../../components/Pressable';
import Screen from '../../components/Screen';
import LiveMap from '../../components/LiveMap';

const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** Home of a taxi / parcel driver with no Food or QC account: the online switch, the trip in hand and today's numbers. */
export default function TaxiHome({ navigation }) {
  const { colors } = useTheme();
  const { driver, reloadDriver, isOnline, toggling, goOnline, goOffline, active, offers, gps, position } = useJobs();
  const vc = verticalColor(colors, 'taxi');
  const [today, setToday] = useState({ trips: 0, fare: 0, loaded: false });
  const [refreshing, setRefreshing] = useState(false);

  const loadToday = useCallback(async () => {
    try {
      const d = await fetchTaxiHistory(1, 'completed');
      const now = new Date();
      const mine = (d?.results || []).filter(r => r.completedAt && sameDay(new Date(r.completedAt), now));
      setToday({ trips: mine.length, fare: mine.reduce((s, r) => s + (Number(r.fare) || 0), 0), loaded: true });
    } catch { setToday(t => ({ ...t, loaded: true })); }
  }, []);
  useFocusEffect(useCallback(() => { loadToday(); }, [loadToday]));
  useEffect(() => { if (!active) loadToday(); }, [active, loadToday]);

  const status = String(driver?.status || 'approved').toLowerCase();
  const approved = status === 'approved' || driver?.approve === true;
  const first = String(driver?.name || 'Driver').split(' ')[0];

  const refresh = async () => { setRefreshing(true); await Promise.all([loadToday(), reloadDriver()]); setRefreshing(false); };

  // The admin's decision arrives while the driver waits: look again when the app comes back to the front, and every 20 s while not approved.
  useEffect(() => {
    const sub = AppState.addEventListener('change', st => { if (st === 'active') reloadDriver(); });
    const timer = approved ? null : setInterval(reloadDriver, 20000);
    return () => { sub.remove(); if (timer) clearInterval(timer); };
  }, [approved, reloadDriver]);

  return (
    <Screen brandBar title={`${greeting()}, ${first}`} subtitle={approved ? (isOnline ? 'You are online' : 'You are offline') : 'Account not approved yet'} refreshing={refreshing} onRefresh={refresh}>
      {/* Where the driver is (and the pickup / drop of the trip in hand). */}
      <View style={{ height: 230, borderRadius: radius.xl, overflow: 'hidden', marginBottom: space.md, backgroundColor: colors.infoLight }}>
        <LiveMap
          style={StyleSheet.absoluteFill}
          fitPadding={{ top: 56, bottom: 24, left: 36, right: 36 }}
          rider={position ? { lat: position.latitude, lng: position.longitude, heading: position.heading } : null}
          markers={active ? [
            active.pickup?.point && { id: 'p', ...active.pickup.point, kind: 'pickup' },
            active.drop?.point && { id: 'd', ...active.drop.point, kind: 'drop' },
          ].filter(Boolean) : []}
        />
      </View>

      {!approved ? (
        <Card style={{ marginBottom: space.md, borderWidth: 1, borderColor: status === 'pending' ? colors.warning : colors.danger }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: space.sm }}>
            {status === 'pending' ? <Clock size={20} color={colors.warning} /> : <ShieldAlert size={20} color={colors.danger} />}
            <AppText variant="h3" style={{ marginLeft: space.sm }}>{status === 'pending' ? 'Under review' : status === 'suspended' ? 'Account suspended' : 'Application not approved'}</AppText>
          </View>
          <AppText variant="body" color="textSecondary">
            {status === 'pending' ? 'Our team is checking your details and documents. You can go online as soon as you are approved. We will tell you here and by notification.'
              : status === 'suspended' ? (driver?.suspensionReason || 'Please contact support.')
                : (driver?.rejectionReason || 'Please check your documents and send them again.')}
          </AppText>
          {status !== 'pending' && status !== 'suspended' ? <Button title="Update documents" size="md" style={{ marginTop: space.md }} onPress={() => navigation.navigate('TaxiDocuments')} /> : null}
        </Card>
      ) : null}

      {active ? (
        <Pressable accessibilityLabel="Open your trip" onPress={() => navigation.navigate('ActiveJob')} style={{ marginBottom: space.md }}>
          <Card style={{ borderWidth: 1.5, borderColor: vc.fg }}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <View style={{ flex: 1 }}>
                <Badge label={active.kind === 'parcel' ? 'Parcel in progress' : active.isOutstation ? 'Outstation trip in progress' : 'Ride in progress'} tone={active.kind} />
                <AppText variant="bodyStrong" style={{ marginTop: space.sm }} numberOfLines={1}>{active.step === 'toPickup' || active.step === 'atPickup' ? active.pickup.address : active.drop.address}</AppText>
                <AppText variant="small" color="textSecondary">Tap to continue</AppText>
              </View>
              <ChevronRight size={22} color={colors.textSecondary} />
            </View>
          </Card>
        </Pressable>
      ) : approved ? (
        <Card style={{ marginBottom: space.md }}>
          <AppText variant="h3">{isOnline ? 'Waiting for requests' : 'Ready to drive?'}</AppText>
          <AppText variant="small" color="textSecondary" style={{ marginTop: space.xxs, marginBottom: space.md }}>
            {isOnline ? (offers.length ? `${offers.length} request${offers.length > 1 ? 's' : ''} waiting` : gps === 'off' ? 'GPS is off. Turn it on to get requests.' : 'Stay on this screen or in the background. A request rings and shows over other apps.') : 'Slide to go online and start getting rides and parcels near you.'}
          </AppText>
          {gps === 'off' && isOnline ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: space.md }}>
              <MapPinOff size={16} color={colors.danger} />
              <AppText variant="small" color="danger" style={{ marginLeft: space.sm }}>Location is off</AppText>
            </View>
          ) : null}
          <DutySwitch online={isOnline} busy={toggling} onGoOnline={goOnline} onGoOffline={goOffline} />
        </Card>
      ) : null}

      <View style={{ flexDirection: 'row' }}>
        <Card style={{ flex: 1, marginRight: space.sm }}>
          <AppText variant="small" color="textSecondary">Today's trips</AppText>
          <AppText variant="h2">{today.loaded ? today.trips : '–'}</AppText>
        </Card>
        <Card style={{ flex: 1, marginLeft: space.sm }}>
          <AppText variant="small" color="textSecondary">Today's fares</AppText>
          <AppText variant="h2">{today.loaded ? rupees(today.fare) : '–'}</AppText>
        </Card>
      </View>
      <AppText variant="caption" color="textMuted" style={{ marginTop: space.sm }}>Fares are what passengers paid before our commission. Your earnings are in Wallet.</AppText>
    </Screen>
  );
}
