import React, { useEffect, useState } from 'react';
import { Text, StyleSheet, View } from 'react-native';
import { useTheme, useThemedStyles, radius } from '../theme';
import { useBottomSpace } from '../utils/safeArea';
import { navigationRef } from '../navigation/ref';
import { useOrders } from '../navigation/OrdersContext';
import { useActiveService } from '../navigation/activeService';
import Press from './Pressable';

// the screens that already show the live order themselves (or ask for a login), where the tag would only be in the way
const HIDDEN_ON = ['OrderTracking', 'OrderSuccess', 'OrderDetail', 'Taxi', 'Parcel', 'Checkout', 'Login', 'Signup', 'Cart'];

/**
 * "1 Active Ride": a small tag on the left edge of Home, only on the Taxi tab, while a ride is on its way. Tapping it opens the live
 * screen of the newest one. It is the way back to a ride or an order the customer has navigated away from.
 */
export default function ActiveOrderTag() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const { tabTop } = useBottomSpace();
  const { orders } = useOrders();
  const service = useActiveService();
  const [route, setRoute] = useState('');
  useEffect(() => {
    const update = () => setRoute(navigationRef.getCurrentRoute()?.name || '');
    update();
    return navigationRef.addListener('state', update);
  }, []);
  // only a live ride, and only while the customer is on the Taxi side of Home
  const active = orders.filter(o => o.status === 'active' && o.type === 'ride' && !o.scheduled);
  if (!active.length || service !== 'taxi' || route !== 'Home' || HIDDEN_ON.includes(route)) return null;
  const newest = [...active].sort((a, b) => b.createdAt - a.createdAt)[0];
  const open = () => navigationRef.navigate('OrderTracking', { id: newest.id, type: newest.type });
  return (
    <View pointerEvents="box-none" style={[s.wrap, { bottom: tabTop + 100 }]}>
      <Press
        feel
        onPress={open}
        accessibilityRole="button"
        accessibilityLabel={`${active.length} active ${active.length === 1 ? 'ride' : 'rides'}. Open`}
        style={s.tag}
      >
        <View style={[s.count, { backgroundColor: colors.surface }]}>
          <Text style={[s.countText, { color: colors.text }]}>{active.length}</Text>
        </View>
        <Text style={s.label}>Active {active.length === 1 ? 'Ride' : 'Rides'}</Text>
      </Press>
    </View>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    wrap: { position: 'absolute', left: 0, zIndex: 50 },
    tag: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      minHeight: 44,
      paddingLeft: 8,
      paddingRight: 16,
      borderTopRightRadius: radius.pill,
      borderBottomRightRadius: radius.pill,
      backgroundColor: colors.text,
      borderWidth: 2,
      borderLeftWidth: 0,
      borderColor: colors.gold,
      shadowColor: '#000',
      shadowOpacity: 0.25,
      shadowRadius: 8,
      shadowOffset: { width: 0, height: 4 },
      elevation: 8,
    },
    count: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
    countText: { fontSize: 14, fontWeight: '700' },
    label: { fontSize: 14, fontWeight: '700', color: colors.bg },
  });
