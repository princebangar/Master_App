import React from 'react';
import { StyleSheet, TouchableOpacity } from 'react-native';
import { Plus } from 'lucide-react-native';
import { useMint } from './InvKit';

/**
 * The one "add something" button of the app: a round plus floating at the bottom right, as on the Inventory tabs.
 * Every screen that creates something (category, item, add-on, combo, coupon, ticket, zone, product, outlet) uses this, so they all look and sit the same.
 * Place it as the last child of the screen's container; `style` can move it (e.g. `{ right: 4 }` inside a padded panel).
 */
export default function AddFab({ onPress, label, disabled, style }) {
  const M = useMint();
  return (
    <TouchableOpacity
      style={[s.fab, { backgroundColor: M.deep, borderColor: M.line, shadowColor: M.deep }, disabled && s.off, style]}
      onPress={onPress}
      disabled={disabled}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
    >
      <Plus color="#FFFFFF" size={22} strokeWidth={2.8} />
    </TouchableOpacity>
  );
}

const s = StyleSheet.create({
  fab: { position: 'absolute', right: 20, bottom: 24, width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, elevation: 8, shadowOpacity: 0.55, shadowRadius: 14, shadowOffset: { width: 0, height: 4 } },
  off: { opacity: 0.5 },
});
