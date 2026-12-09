import React, { useCallback, useState } from 'react';
import { Switch, View } from 'react-native';
import { Alert } from '../../components/AppAlert';
import { Bell, Car, FileText, Headset, Info, LogOut, Moon, ScrollText, ShieldCheck, Star, Trash2 } from 'lucide-react-native';
import { radius, space, useTheme } from '../../theme';
import { useAuth } from '../../context/AuthContext';
import { useJobs } from '../../context/JobContext';
import { useToast } from '../../context/ToastContext';
import { api } from '../../api/client';
import { initials } from '../../utils/format';
import { errorText } from '../../utils/errorText';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Card from '../../components/Card';
import Row from '../../components/Row';
import Screen from '../../components/Screen';
import RentalStaffRow from '../../components/RentalStaffRow';
import { Avatar, SectionTitle } from '../profile/profileKit';
import pkg from '../../../package.json';

const STATUS_TONE = { approved: 'success', pending: 'warning', rejected: 'danger', declined: 'danger', suspended: 'danger' };

/** Profile of a taxi / parcel driver with no Food or QC account. */
export default function TaxiProfile({ navigation }) {
  const { colors, isDark, toggleTheme } = useTheme();
  const { toast } = useToast();
  const { signOut } = useAuth();
  const { driver, isOnline, reloadDriver } = useJobs();
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useCallback(async () => { setRefreshing(true); await reloadDriver?.(); setRefreshing(false); }, [reloadDriver]);

  const status = String(driver?.status || 'approved').toLowerCase();
  const name = driver?.name || 'Driver';
  const rating = Number(driver?.rating);
  const docs = Object.values(driver?.documents || {});
  const docsNeeding = docs.filter(d => d && (d.status === 'rejected' || d.status === 'declined')).length;

  const confirmLogout = () => Alert.alert('Log out', isOnline ? 'You are online. Logging out takes you offline. Log out on this phone?' : 'Log out of this account on this phone?', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Log out', style: 'destructive', onPress: () => { signOut(); } },
  ]);
  const confirmDelete = () => Alert.alert('Delete account', 'This sends a request to close your driver account. Our team will review it. Continue?', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Send request', style: 'destructive', onPress: async () => {
      try { await api('taxi', '/drivers/me/delete-request', { method: 'POST', body: { reason: 'Requested from the app' } }); toast({ type: 'success', title: 'Request sent', message: 'We will contact you.' }); } catch (e) { toast({ type: 'error', title: 'Could not send', message: errorText(e) }); }
    } },
  ]);

  return (
    <Screen title="Profile" brandBar refreshing={refreshing} onRefresh={refresh}>
      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Avatar uri={driver?.profile_picture} label={initials(name)} size={68} />
          <View style={{ flex: 1, marginLeft: space.lg }}>
            <AppText variant="h2" numberOfLines={1}>{name}</AppText>
            {driver?.phone ? <AppText variant="small" color="textSecondary">+91 {driver.phone}</AppText> : null}
            <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: space.xs }}>
              <Badge label={status} tone={STATUS_TONE[status] || 'neutral'} />
              {Number.isFinite(rating) && rating > 0 ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', marginLeft: space.md }}>
                  <Star size={14} color={colors.warning} fill={colors.warning} />
                  <AppText variant="smallStrong" style={{ marginLeft: space.xs }}>{rating.toFixed(1)}</AppText>
                </View>
              ) : null}
            </View>
          </View>
        </View>
        {driver?.vehicleNumber ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: space.lg, backgroundColor: colors.borderLight, borderRadius: radius.md, padding: space.md }}>
            <Car size={20} color={colors.textSecondary} />
            <View style={{ marginLeft: space.md }}>
              <AppText variant="bodyStrong">{driver.vehicleNumber}</AppText>
              <AppText variant="small" color="textSecondary">{[driver.vehicleType, driver.vehicleMake, driver.vehicleModel, driver.vehicleColor].filter(Boolean).join(' · ')}</AppText>
            </View>
          </View>
        ) : null}
      </Card>

      <SectionTitle>My account</SectionTitle>
      <Card style={{ paddingVertical: 0 }}>
        <Row icon={FileText} title="Documents" subtitle={docsNeeding ? `${docsNeeding} need to be sent again` : 'Check their status or send a new photo'} onPress={() => navigation.navigate('TaxiDocuments')} badge={docsNeeding ? <Badge label="Action" tone="danger" /> : null} />
        <RentalStaffRow navigation={navigation} />
        <Row icon={Bell} title="Notifications" subtitle="Requests, approval and payments" onPress={() => navigation.navigate('TaxiNotifications')} divider={false} />
      </Card>

      <SectionTitle>Help</SectionTitle>
      <Card style={{ paddingVertical: 0 }}>
        <Row icon={Headset} title="Support" subtitle="Talk to us about a trip or a payment" onPress={() => navigation.navigate('TaxiSupport')} />
        <Row icon={ScrollText} title="Terms & Conditions" onPress={() => navigation.navigate('Legal', { kind: 'terms' })} />
        <Row icon={ShieldCheck} title="Privacy Policy" onPress={() => navigation.navigate('Legal', { kind: 'privacy' })} divider={false} />
      </Card>

      <SectionTitle>App</SectionTitle>
      <Card style={{ paddingVertical: 0 }}>
        <Row icon={Moon} title="Dark appearance" subtitle={isDark ? 'Dark theme is on' : 'Light theme is on'} right={<Switch value={isDark} onValueChange={toggleTheme} trackColor={{ true: colors.primary }} />} />
        <Row icon={Info} title="App version" value={pkg.version} divider={false} />
      </Card>

      <SectionTitle>Account</SectionTitle>
      <Card style={{ paddingVertical: 0 }}>
        <Row icon={LogOut} title="Log out" onPress={confirmLogout} />
        <Row icon={Trash2} title="Delete account" subtitle="Ask us to close your driver account" danger onPress={confirmDelete} divider={false} />
      </Card>
    </Screen>
  );
}
