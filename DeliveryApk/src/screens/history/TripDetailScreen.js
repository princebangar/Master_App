import React, { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { CheckCircle2, Circle, LifeBuoy, MapPin, Store, XCircle } from 'lucide-react-native';
import { radius, space, useTheme } from '../../theme';
import { dateTimeLabel, rupees } from '../../utils/format';
import { fetchOrder } from '../../api/rider';
import { mapOrder } from '../../api/mappers';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import Card from '../../components/Card';
import Screen from '../../components/Screen';
import { Skeleton } from '../../components/States';
import { VLABEL } from './TripCard';

export default function TripDetailScreen({ navigation, route }) {
  const { colors } = useTheme();
  const trip = route?.params?.trip;
  const [order, setOrder] = useState(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    if (!trip?.id) { setLoading(false); return; }
    setLoading(true);
    setFailed(false);
    try {
      const r = await fetchOrder(trip.vertical, trip.id);
      setOrder(r?.order ? mapOrder(r.order, trip.vertical) : null);
      if (!r?.order) setFailed(true);
    } catch { setFailed(true); }
    setLoading(false);
  }, [trip?.id, trip?.vertical]);

  useEffect(() => { load(); }, [load]);

  if (!trip) return <Screen title="Order" onBack={() => navigation.goBack()}><AppText color="textSecondary">This order could not be opened.</AppText></Screen>;

  const cancelled = trip.status === 'cancelled';
  const items = order?.items?.length ? order.items : trip.items || [];
  const total = order?.total || trip.total;
  const isCod = order ? order.payment.isCod : trip.isCod;
  const steps = [
    order?.createdAt ? { label: 'Order placed', at: order.createdAt, done: true } : null,
    { label: cancelled ? 'Order cancelled' : 'Delivered', at: trip.at, done: true, bad: cancelled },
  ].filter(Boolean);

  return (
    <Screen title={`Order #${trip.displayId}`} onBack={() => navigation.goBack()}
      subtitle={dateTimeLabel(trip.at)}
      bottom={<Button title="Report an issue with this order" variant="outline" icon={LifeBuoy} onPress={() => navigation.navigate('Support', { orderId: trip.displayId, vertical: trip.vertical })} />}>
      <View style={{ flexDirection: 'row', marginBottom: space.lg }}>
        <Badge label={VLABEL[trip.vertical]} tone={trip.vertical} />
        <Badge label={cancelled ? 'Cancelled' : 'Completed'} tone={cancelled ? 'danger' : 'success'} style={{ marginLeft: space.sm }} />
      </View>

      <Card tone={cancelled ? undefined : 'success'} flat={cancelled}>
        <AppText variant="small" color="textSecondary">Your delivery earning</AppText>
        <AppText variant="display" color={cancelled ? 'textMuted' : 'success'}>{cancelled ? 'Not paid' : rupees(trip.earning)}</AppText>
        {cancelled ? <AppText variant="small" color="textSecondary">Cancelled orders do not earn a delivery fee.</AppText> : null}
      </Card>

      <Card style={{ marginTop: space.lg }}>
        <AppText variant="h3" style={{ marginBottom: space.md }}>Progress</AppText>
        {steps.map((s, i) => {
          const Icon = s.bad ? XCircle : s.done ? CheckCircle2 : Circle;
          const c = s.bad ? colors.danger : colors.success;
          return (
            <View key={s.label} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: space.sm }}>
              <Icon size={20} color={c} />
              <View style={{ marginLeft: space.md }}>
                <AppText variant="bodyStrong">{s.label}</AppText>
                <AppText variant="small" color="textSecondary">{dateTimeLabel(s.at)}</AppText>
              </View>
            </View>
          );
        })}
      </Card>

      <Card style={{ marginTop: space.lg }}>
        <Place icon={Store} label={trip.vertical === 'qc' ? 'Pickup store' : 'Pickup restaurant'} name={trip.place || order?.pickup?.name} address={order?.pickup?.address} />
        <View style={{ height: 1, backgroundColor: colors.borderLight, marginVertical: space.md }} />
        {loading ? (
          <View><Skeleton height={14} width="40%" /><Skeleton height={16} style={{ marginTop: space.sm }} /></View>
        ) : order ? (
          <Place icon={MapPin} label="Delivered to" name={order.drop.name} address={order.drop.address} />
        ) : (
          <View>
            <AppText variant="small" color="textSecondary">Customer details could not be loaded.</AppText>
            <Button title="Try again" size="sm" variant="outline" full={false} onPress={load} style={{ marginTop: space.sm }} />
          </View>
        )}
      </Card>

      <Card style={{ marginTop: space.lg }}>
        <AppText variant="h3" style={{ marginBottom: space.sm }}>Items</AppText>
        {items.length === 0 ? <AppText variant="small" color="textSecondary">Item list not available.</AppText> : items.map((i, idx) => (
          <View key={`${i.name}-${idx}`} style={{ flexDirection: 'row', paddingVertical: space.xs }}>
            <AppText color="textSecondary" style={{ width: 36 }}>{i.qty} x</AppText>
            <AppText style={{ flex: 1 }}>{i.name}</AppText>
          </View>
        ))}
      </Card>

      <Card style={{ marginTop: space.lg }}>
        <AppText variant="h3" style={{ marginBottom: space.sm }}>Payment</AppText>
        <Line label="Method" value={isCod ? 'Cash on delivery' : 'Paid online'} />
        <Line label="Order total" value={rupees(total)} />
        {!cancelled && isCod ? <Line label="Cash collected" value={rupees(trip.cod || total)} last /> : <Line label="Cash collected" value={cancelled ? 'None' : 'None, paid online'} last />}
      </Card>
    </Screen>
  );
}

function Place({ icon: Icon, label, name, address }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row' }}>
      <View style={{ width: 40, height: 40, borderRadius: radius.md, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}>
        <Icon size={20} color={colors.primary} />
      </View>
      <View style={{ flex: 1 }}>
        <AppText variant="caption" color="textMuted">{label.toUpperCase()}</AppText>
        <AppText variant="bodyStrong">{name || 'Not available'}</AppText>
        {address ? <AppText variant="small" color="textSecondary">{address}</AppText> : null}
      </View>
    </View>
  );
}

function Line({ label, value, last }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: space.sm, borderBottomWidth: last ? 0 : 1, borderBottomColor: colors.borderLight }}>
      <AppText color="textSecondary">{label}</AppText>
      <AppText variant="bodyStrong">{value}</AppText>
    </View>
  );
}
