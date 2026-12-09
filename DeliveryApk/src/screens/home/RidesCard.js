import React from 'react';
import { View } from 'react-native';
import { ChevronRight, Package } from 'lucide-react-native';
import { radius, space, useTheme, verticalColor } from '../../theme';
import { useJobs } from '../../context/JobContext';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import Card from '../../components/Card';
import Pressable from '../../components/Pressable';

/**
 * Rides & Parcels on Home, for a rider who is also an approved taxi / parcel driver. Without that account nothing is shown (the
 * food / QC home is unchanged). A trip in hand shows as a card that opens its screen; otherwise there is one switch for availability.
 * Requests themselves pop up as a sheet over any screen (components/JobOverlays).
 */
export default function RidesCard({ navigation }) {
  const { colors } = useTheme();
  const { enabled, isOnline, toggling, active, offers, goOnline, goOffline, gps } = useJobs();
  if (!enabled) return null;
  const vc = verticalColor(colors, 'taxi');

  if (active) {
    const isParcel = active.kind === 'parcel';
    return (
      <Pressable accessibilityLabel="Open your trip" onPress={() => navigation.navigate('ActiveJob')} style={{ marginTop: space.md }}>
        <Card style={{ borderWidth: 1, borderColor: vc.fg }}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <View style={{ flex: 1 }}>
              <Badge label={isParcel ? 'Parcel in progress' : active.isOutstation ? 'Outstation trip in progress' : 'Ride in progress'} tone={active.kind} icon={Package} />
              <AppText variant="bodyStrong" style={{ marginTop: space.sm }} numberOfLines={1}>{active.step === 'toPickup' || active.step === 'atPickup' ? active.pickup.address : active.drop.address}</AppText>
              <AppText variant="small" color="textSecondary">Tap to continue</AppText>
            </View>
            <ChevronRight size={22} color={colors.textSecondary} />
          </View>
        </Card>
      </Pressable>
    );
  }

  return (
    <Card style={{ marginTop: space.md }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <View style={{ flex: 1, paddingRight: space.md }}>
          <AppText variant="bodyStrong">Rides & Parcels</AppText>
          <AppText variant="small" color="textSecondary">
            {isOnline ? (offers.length ? `${offers.length} request${offers.length > 1 ? 's' : ''} waiting` : gps === 'off' ? 'GPS is off: turn it on to get requests' : 'Online: waiting for requests') : 'Offline: go online to take rides and parcels'}
          </AppText>
        </View>
        <View style={{ width: 130 }}>
          {isOnline
            ? <Button title="Go offline" variant="outline" size="md" loadingTitle="Please wait…" loading={toggling} onPress={goOffline} />
            : <Button title="Go online" size="md" loadingTitle="Please wait…" loading={toggling} onPress={goOnline} tint={vc.fg} />}
        </View>
      </View>
    </Card>
  );
}
