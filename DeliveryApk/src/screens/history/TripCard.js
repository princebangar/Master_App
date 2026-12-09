import React from 'react';
import { View } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import { space, useTheme } from '../../theme';
import { rupees, timeLabel } from '../../utils/format';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Card from '../../components/Card';
import Pressable from '../../components/Pressable';

export const VLABEL = { food: 'Food', qc: 'QC' };

export const paymentText = t => (t.isCod ? `Cash collected ${rupees(t.cod || t.total)}` : 'Paid online');

export default function TripCard({ trip, onPress }) {
  const { colors } = useTheme();
  const cancelled = trip.status === 'cancelled';
  return (
    <Pressable onPress={onPress} accessibilityLabel={`Order ${trip.displayId}`} style={{ marginBottom: space.md }}>
      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}>
            <AppText variant="bodyStrong" numberOfLines={1} style={{ flexShrink: 1 }}>#{trip.displayId}</AppText>
            <Badge label={VLABEL[trip.vertical]} tone={trip.vertical} style={{ marginLeft: space.sm }} />
          </View>
          <Badge label={cancelled ? 'Cancelled' : 'Completed'} tone={cancelled ? 'danger' : 'success'} />
        </View>
        <AppText variant="body" numberOfLines={1} style={{ marginTop: space.sm }}>{trip.place || (trip.vertical === 'qc' ? 'Store' : 'Restaurant')}</AppText>
        <AppText variant="small" color="textSecondary">{timeLabel(trip.at)}</AppText>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.md, paddingTop: space.md, borderTopWidth: 1, borderTopColor: colors.borderLight }}>
          <AppText variant="small" color="textSecondary" style={{ flex: 1 }}>{cancelled ? 'No payment' : paymentText(trip)}</AppText>
          <AppText variant="h3" color={cancelled ? 'textMuted' : 'success'}>{cancelled ? 'Cancelled' : `+${rupees(trip.earning)}`}</AppText>
          <ChevronRight size={18} color={colors.textMuted} style={{ marginLeft: space.xs }} />
        </View>
      </Card>
    </Pressable>
  );
}
