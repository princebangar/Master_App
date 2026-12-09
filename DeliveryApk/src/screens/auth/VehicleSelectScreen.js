import React from 'react';
import { View } from 'react-native';
import { Bike, Car, CarTaxiFront, ChevronRight, Truck } from 'lucide-react-native';
import { radius, space, useTheme } from '../../theme';
import AppText from '../../components/AppText';
import Pressable from '../../components/Pressable';
import Screen from '../../components/Screen';
import { Heading } from './authKit';
import { availableKinds } from './vehicleKinds';

const ICONS = { bike: Bike, auto: CarTaxiFront, cab: Car, truck: Truck };

/** After the login code, for a number with no delivery account: one tap on a vehicle moves on. The last choice stays marked when the partner comes back. */
export default function VehicleSelectScreen({ selected, onSelect, onBack }) {
  const { colors } = useTheme();
  return (
    <Screen title="Your vehicle" onBack={onBack}>
      <Heading title="What do you drive?" subtitle="Choose your vehicle to continue." style={{ marginBottom: space.lg }} />
      {availableKinds().map(k => {
        const on = k.key === selected;
        const Icon = ICONS[k.key];
        return (
          <Pressable
            key={k.key}
            onPress={() => onSelect(k.key)}
            accessibilityRole="button"
            accessibilityLabel={k.label}
            accessibilityState={{ selected: on }}
            style={{ flexDirection: 'row', alignItems: 'center', minHeight: 88, padding: space.lg, marginBottom: space.md, borderRadius: radius.lg, borderWidth: 1.5, borderColor: on ? colors.primary : colors.border, backgroundColor: on ? colors.primaryLight : colors.cardBg }}>
            <View style={{ width: 56, height: 56, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? colors.primary : colors.primaryLight }}>
              <Icon size={28} color={on ? colors.white : colors.primary} />
            </View>
            <View style={{ flex: 1, marginHorizontal: space.md }}>
              <AppText variant="h3">{k.label}</AppText>
              <AppText variant="small" color="textSecondary" style={{ marginTop: space.xxs }}>{k.hint}</AppText>
            </View>
            <ChevronRight size={20} color={colors.textMuted} />
          </Pressable>
        );
      })}
    </Screen>
  );
}
