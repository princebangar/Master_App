import React from 'react';
import { View } from 'react-native';
import { Check, Utensils, ShoppingBag, CarFront, Package } from 'lucide-react-native';
import { radius, space, useTheme } from '../../theme';
import AppText from '../../components/AppText';
import Button from '../../components/Button';
import Pressable from '../../components/Pressable';
import Screen from '../../components/Screen';
import { Heading } from './authKit';

/**
 * What the partner wants to do, limited to what the chosen vehicle (vehicleKinds.js) can do.
 * Food / QC go through the delivery sign-up (and Rides / Parcel ticked with them open a taxi application beside it); only Rides
 * and / or Parcel go to the taxi sign-up. An admin can add or remove a service later from the panel.
 */
export const SERVICE_OPTIONS = [
  { key: 'food', label: 'Food delivery', hint: 'Restaurant orders to customers', icon: Utensils },
  { key: 'qc', label: 'Quick Commerce', hint: 'Grocery and daily needs, in minutes', icon: ShoppingBag },
  { key: 'rides', label: 'Rides', hint: 'Take passengers in your bike, auto or cab', icon: CarFront },
  { key: 'parcel', label: 'Parcel', hint: 'Pick up and drop parcels across the city', icon: Package },
  { key: 'outstation', label: 'Outstation', hint: 'Take passengers to other cities, one way or round trip', icon: CarFront },
];
export const DEFAULT_SERVICES = ['food', 'qc'];
export const hasDelivery = services => services.includes('food') || services.includes('qc');
/** food + qc -> 'both', one of them -> that one, neither -> '' (the delivery sign-up is then not used). */
export const deliveryTypeOf = services => {
  const f = services.includes('food'); const q = services.includes('qc');
  return f && q ? 'both' : f ? 'food' : q ? 'qc' : '';
};

export default function ServicesScreen({ kind, services, onChange, onContinue, onBack }) {
  const { colors } = useTheme();
  const toggle = key => onChange(services.includes(key) ? services.filter(k => k !== key) : [...services, key]);
  return (
    <Screen
      title="Your work"
      onBack={onBack}
      bottom={(
        <View style={{ paddingHorizontal: space.lg, paddingVertical: space.md }}>
          <Button title="Continue" disabled={!services.length} onPress={onContinue} />
        </View>
      )}>
      <Heading title="What do you want to do?" subtitle={`${kind.label}: choose one or more. Each service is approved on its own.`} style={{ marginBottom: space.lg }} />
      {SERVICE_OPTIONS.filter(o => kind.services.includes(o.key)).map(o => {
        const label = kind.labels[o.key] || o.label;
        const on = services.includes(o.key);
        const Icon = o.icon;
        return (
          <Pressable
            key={o.key}
            onPress={() => toggle(o.key)}
            accessibilityRole="checkbox"
            accessibilityLabel={label}
            accessibilityState={{ checked: on }}
            style={{ flexDirection: 'row', alignItems: 'center', minHeight: 64, padding: space.md, marginBottom: space.sm, borderRadius: radius.lg, borderWidth: 1.5, borderColor: on ? colors.primary : colors.border, backgroundColor: on ? colors.primaryLight : colors.cardBg }}>
            <View style={{ width: 44, height: 44, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? colors.primary : colors.borderLight }}>
              <Icon size={22} color={on ? colors.white : colors.textSecondary} />
            </View>
            <View style={{ flex: 1, marginHorizontal: space.md }}>
              <AppText variant="bodyStrong">{label}</AppText>
              <AppText variant="small" color="textSecondary">{o.hint}</AppText>
            </View>
            <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: on ? colors.primary : colors.border, backgroundColor: on ? colors.primary : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
              {on ? <Check size={14} color={colors.white} strokeWidth={3} /> : null}
            </View>
          </Pressable>
        );
      })}
      {!services.length ? <AppText variant="small" color="danger" style={{ marginTop: space.sm }}>Choose at least one.</AppText> : null}
    </Screen>
  );
}
