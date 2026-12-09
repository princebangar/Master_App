import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Switch, View } from 'react-native';
import { Alert } from '../../components/AppAlert';
import {
  Bell, Bike, FileText, Gift, Trophy, Headset, History, Info, Landmark, LogOut, Moon, Settings2, ShieldCheck, ScrollText, Trash2, User, Wallet, Star,
} from 'lucide-react-native';
import { radius, space, useTheme } from '../../theme';
import { VERTICAL_KEYS } from '../../config';
import { useAuth } from '../../context/AuthContext';
import { useDuty } from '../../context/DutyContext';
import { useToast } from '../../context/ToastContext';
import { fetchInbox, deleteAccount } from '../../api/rider';
import { rupees } from '../../utils/format';
import { initials } from '../../utils/format';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import Card from '../../components/Card';
import Row from '../../components/Row';
import RentalStaffRow from '../../components/RentalStaffRow';
import Screen from '../../components/Screen';
import Sheet from '../../components/Sheet';
import { Avatar, SectionTitle, eachVertical, errMsg, linkReason, useBusy, verticalLabel, Note } from './profileKit';
import pkg from '../../../package.json';

const DELETE_REASON = {
  OPEN_ORDERS: 'You have a delivery in progress. Finish it first.',
  CASH_IN_HAND: 'You are holding cash. Hand it in before closing the account.',
  BALANCE_REMAINS: 'Withdraw your wallet balance and wait for pending withdrawals to finish.',
};

export default function ProfileScreen({ navigation }) {
  const { colors, isDark, toggleTheme } = useTheme();
  const { toast } = useToast();
  const { profiles, profile, verticals, linkNote, taxi, signOut, reloadProfiles, features } = useAuth();
  const { today, isOnline } = useDuty();
  const [unread, setUnread] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [sheet, setSheet] = useState(null); // 'logout' | 'delete' | null
  const [deleteIssues, setDeleteIssues] = useState([]);
  const [busy, run] = useBusy();
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const loadUnread = useCallback(async () => {
    const rs = await eachVertical(verticals, v => fetchInbox(v, { page: 1, limit: 1 }));
    if (!live.current) return;
    setUnread(rs.reduce((n, r) => n + (r.ok ? Number(r.value?.unreadCount) || 0 : 0), 0));
  }, [verticals.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    loadUnread();
    const sub = navigation.addListener('focus', loadUnread);
    return sub;
  }, [navigation, loadUnread]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([reloadProfiles(), loadUnread()]);
    if (live.current) setRefreshing(false);
  }, [reloadProfiles, loadUnread]);

  // Same native popup as the partner app: Cancel / Log out.
  const confirmLogout = () =>
    Alert.alert(
      'Log out',
      isOnline
        ? 'You are online. Logging out takes you offline. Log out of this account on this phone?'
        : 'Log out of this delivery account on this phone?',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Log out', style: 'destructive', onPress: () => { run(async () => { await signOut(); }); } },
      ],
    );

  const closeAccount = () => run(async () => {
    setDeleteIssues([]);
    const rs = await eachVertical(verticals, v => deleteAccount(v));
    const bad = rs.filter(r => !r.ok);
    if (!bad.length) { toast({ type: 'success', title: 'Account closed' }); await signOut(); return; }
    if (live.current) setDeleteIssues(bad.map(r => ({ v: r.v, text: DELETE_REASON[r.error?.code] || errMsg(r.error) })));
    if (bad.length < rs.length) {
      toast({ type: 'warning', title: 'Closed in part', message: `Your ${rs.filter(r => r.ok).map(r => verticalLabel(r.v)).join(', ')} account is closed. The other one needs attention.`, duration: 6000 });
      reloadProfiles();
    }
  });

  const name = profile?.name || 'Delivery partner';
  const go = route => () => navigation.navigate(route);
  const chips = VERTICAL_KEYS.filter(v => features[v] !== false).map(v => { // a business switched off (Master > Feature flags) is not shown
    const p = profiles[v];
    if (p) return p.status === 'approved' ? { v, label: `${verticalLabel(v)} approved`, tone: 'success' } : { v, label: `${verticalLabel(v)} ${p.status}`, tone: 'warning' };
    const r = linkReason(v, linkNote?.[v]);
    return { v, label: r.chip, tone: r.tone };
  });
  // Rides and parcels: shown when the rider has that account (or one waiting); riders who never joined see no chip for it.
  if (taxi && taxi !== 'not_registered') chips.push(taxi === 'linked' ? { v: 'taxi', label: 'Rides approved', tone: 'success' } : { v: 'taxi', label: `Rides ${taxi === 'pending' ? 'pending approval' : String(taxi).replace(/_/g, ' ')}`, tone: 'warning' });
  const rating = Number(profile?.rating);

  return (
    <Screen title="Profile" brandBar refreshing={refreshing} onRefresh={onRefresh}>
      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Avatar uri={profile?.photo} label={initials(name)} size={68} />
          <View style={{ flex: 1, marginLeft: space.lg }}>
            <AppText variant="h2" numberOfLines={1}>{name}</AppText>
            {profile?.phone ? <AppText variant="small" color="textSecondary">+91 {profile.phone}</AppText> : null}
            <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: space.xs }}>
              {profile?.deliveryId ? <AppText variant="smallStrong" color="textMuted">ID {profile.deliveryId}</AppText> : null}
              {Number.isFinite(rating) && rating > 0 ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', marginLeft: space.md }}>
                  <Star size={14} color={colors.warning} fill={colors.warning} />
                  <AppText variant="smallStrong" style={{ marginLeft: space.xs }}>{rating.toFixed(1)}</AppText>
                </View>
              ) : null}
            </View>
          </View>
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: space.md }}>
          {chips.map(c => <Badge key={c.v} label={c.label} tone={c.tone} style={{ marginRight: space.sm, marginTop: space.xs }} />)}
        </View>
        {today?.loaded ? (
          <View style={{ flexDirection: 'row', marginTop: space.lg, backgroundColor: colors.borderLight, borderRadius: radius.md, padding: space.md }}>
            <View style={{ flex: 1 }}>
              <AppText variant="caption" color="textMuted">TODAY</AppText>
              <AppText variant="h3">{rupees(today.earnings)}</AppText>
            </View>
            <View style={{ flex: 1 }}>
              <AppText variant="caption" color="textMuted">DELIVERIES</AppText>
              <AppText variant="h3">{today.orders}</AppText>
            </View>
            <View style={{ flex: 1 }}>
              <AppText variant="caption" color="textMuted">STATUS</AppText>
              <AppText variant="h3" color={isOnline ? 'success' : 'textSecondary'}>{isOnline ? 'Online' : 'Offline'}</AppText>
            </View>
          </View>
        ) : null}
      </Card>

      <SectionTitle>My account</SectionTitle>
      <Card padded={false} style={{ paddingHorizontal: space.lg }}>
        <Row icon={User} title="Personal details" subtitle="Name, email, address, photo" onPress={go('PersonalDetails')} />
        <Row icon={FileText} title="Documents" subtitle="Aadhaar, PAN, driving licence" onPress={go('Documents')} />
        <RentalStaffRow navigation={navigation} />
        <Row icon={Bike} title="Vehicle details" subtitle="Brand and registration number" onPress={go('Vehicle')} />
        <Row icon={Landmark} title="Bank details" subtitle="Where your withdrawals are paid" onPress={go('BankDetails')} divider={false} />
      </Card>

      <SectionTitle>Work</SectionTitle>
      <Card padded={false} style={{ paddingHorizontal: space.lg }}>
        <Row icon={History} title="Trips history" onPress={() => navigation.navigate('History')} />
        <Row icon={Wallet} title="Earnings" onPress={() => navigation.navigate('Wallet')} />
        <Row icon={Trophy} title="Incentives" subtitle="Bonus for completing orders" onPress={go('Incentives')} />
        <Row icon={Gift} title="Refer & Earn" onPress={go('Referral')} />
        <Row icon={Settings2} title="Order settings" subtitle="Choose Food and Quick Commerce requests" onPress={go('OrderSettings')} divider={false} />
      </Card>

      <SectionTitle>Help and updates</SectionTitle>
      <Card padded={false} style={{ paddingHorizontal: space.lg }}>
        <Row icon={Headset} title="Support & complaints" onPress={go('Support')} />
        <Row
          icon={Bell} title="Notifications" onPress={go('Notifications')} divider={false}
          badge={unread > 0 ? <Badge label={unread > 99 ? '99+' : `${unread} new`} tone="info" style={{ marginRight: space.sm }} /> : null}
        />
      </Card>

      <SectionTitle>App</SectionTitle>
      <Card padded={false} style={{ paddingHorizontal: space.lg }}>
        <Row
          icon={Moon} title="Dark appearance" subtitle={isDark ? 'Dark theme is on' : 'Light theme is on'}
          right={<Switch value={isDark} onValueChange={toggleTheme} trackColor={{ false: colors.border, true: colors.primary }} thumbColor={colors.white} accessibilityLabel="Dark appearance" />}
        />
        <Row icon={ScrollText} title="Terms & Conditions" onPress={() => navigation.navigate('Legal', { kind: 'terms' })} />
        <Row icon={ShieldCheck} title="Privacy Policy" onPress={() => navigation.navigate('Legal', { kind: 'privacy' })} />
        <Row icon={Info} title="More policies" subtitle="Refund, cancellation, shipping" onPress={() => navigation.navigate('Legal', {})} />
        <Row icon={Info} title="App version" value={pkg.version} divider={false} />
      </Card>

      <SectionTitle>Account</SectionTitle>
      <Card padded={false} style={{ paddingHorizontal: space.lg }}>
        <Row icon={LogOut} title="Log out" onPress={confirmLogout} />
        <Row icon={Trash2} title="Delete account" subtitle="Closes your account for good" danger onPress={() => { setDeleteIssues([]); setSheet('delete'); }} divider={false} />
      </Card>

      <Sheet visible={sheet === 'delete'} onClose={() => setSheet(null)} locked={busy} title="Delete your account?" subtitle="This cannot be undone.">
        <View style={{ paddingVertical: space.md }}>
          <Note tone="danger">
            Your {verticals.map(verticalLabel).join(' and ')} delivery account will be closed and you will be signed out. You need to have no delivery in progress, no cash in hand and no wallet balance.
          </Note>
          {deleteIssues.map(i => (
            <Note key={i.v} tone="warning" title={`${verticalLabel(i.v)}: could not close`}>{i.text}</Note>
          ))}
          <Button title="Delete my account" variant="danger" icon={Trash2} loadingTitle="Deleting…" loading={busy} onPress={closeAccount} style={{ marginBottom: space.sm }} />
          <Button title="Keep my account" variant="ghost" disabled={busy} onPress={() => setSheet(null)} />
        </View>
      </Sheet>
    </Screen>
  );
}
