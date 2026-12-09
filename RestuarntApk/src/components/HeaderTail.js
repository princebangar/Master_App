import React from 'react';
import { StyleSheet } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { mixHex, useHeaderGradient } from '../utils/headerGradient';

/**
 * The lower half of the navy top bar, for screens that keep their search and filter chips inside it (Orders, Outlets).
 * The title row above it is drawn "flat" (from -> middle colour); this carries on (middle -> to) with the rounded bottom,
 * so the two read as one bar.
 */
export default function HeaderTail({ children }) {
  const [from, to] = useHeaderGradient();
  return (
    <LinearGradient colors={[mixHex(from, to), to]} start={{ x: 0, y: 0 }} end={{ x: 0, y: 1 }} style={styles.tail}>
      {children}
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  tail: {
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 14,
    gap: 10,
    borderBottomLeftRadius: 26,
    borderBottomRightRadius: 26,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.18,
    shadowRadius: 10,
    elevation: 6,
    zIndex: 2,
  },
});
