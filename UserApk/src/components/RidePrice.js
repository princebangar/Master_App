import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, PanResponder } from 'react-native';
import { TrendingDown, TrendingUp, Lightbulb, RotateCcw } from 'lucide-react-native';
import { radius, useTheme, useThemedStyles } from '../theme';
import Press from './Pressable';
import { BottomSheet, Btn } from './Kit';
import { formatINR } from '../utils/pricing';
import { haptic } from '../utils/haptics';

/**
 * "Set a price that works for you": shown when the customer taps Book. A slider moves the fare a little down or up from the price rule's fare,
 * inside the range the admin allows (the server sends it with the quote and checks it again when the ride is booked).
 * Asking for the lowest price shows a short "on the low side" page first, with the choice to raise it or book anyway.
 */
const THUMB = 28;

/** The prices the slider can rest on: steps of `step` around the suggested fare, plus the two ends of the range. */
export function priceStops({ min, max, suggested, step }) {
  const set = new Set([min, suggested, max]);
  for (let p = suggested - step; p > min; p -= step) set.add(p);
  for (let p = suggested + step; p < max; p += step) set.add(p);
  return [...set].sort((a, b) => a - b);
}

const delta = n => (n === 0 ? '' : n > 0 ? `+${n}` : `−${Math.abs(n)}`);

function PriceSlider({ stops, index, onIndex, suggestedIndex }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const [w, setW] = useState(0);
  const live = useRef({ w: 0, n: stops.length, index, onIndex });
  live.current = { w, n: stops.length, index, onIndex };
  const usable = Math.max(1, w - THUMB);
  const at = i => (stops.length > 1 ? (i / (stops.length - 1)) * usable : 0);
  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false, // a sheet that scrolls must not steal the drag
      onPanResponderGrant: e => move(e.nativeEvent.locationX),
      onPanResponderMove: e => move(e.nativeEvent.locationX),
    }),
  ).current;
  function move(x) {
    const { w: width, n, index: cur, onIndex: set } = live.current;
    if (n < 2 || width <= THUMB) return;
    const i = Math.max(0, Math.min(n - 1, Math.round(((x - THUMB / 2) / (width - THUMB)) * (n - 1))));
    if (i !== cur) {
      haptic('light');
      set(i);
    }
  }
  const low = index < suggestedIndex;
  const fill = low ? colors.danger : colors.success;
  return (
    <View
      onLayout={e => setW(e.nativeEvent.layout.width)}
      style={s.sliderWrap}
      accessibilityRole="adjustable"
      accessibilityLabel="Price"
      accessibilityValue={{ text: formatINR(stops[index]) }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={e => {
        const next = e.nativeEvent.actionName === 'increment' ? index + 1 : index - 1;
        if (next >= 0 && next < stops.length) onIndex(next);
      }}
      {...pan.panHandlers}
    >
      <View style={[s.track, { backgroundColor: colors.chipBg }]} pointerEvents="none" />
      <View style={[s.fill, { backgroundColor: fill, width: at(index) + THUMB / 2 }]} pointerEvents="none" />
      {stops.map((_, i) => (i === index || i === 0 || i === stops.length - 1 ? null : (
        <View key={i} style={[s.dot, { left: at(i) + THUMB / 2 - 3, backgroundColor: i < index ? colors.onPrimary : colors.border }]} pointerEvents="none" />
      )))}
      <View style={[s.thumb, { left: at(index), borderColor: fill }]} pointerEvents="none" />
    </View>
  );
}

export default function RidePriceSheet({ visible, onClose, range, vehicleName, onBook, booking, verb = 'Book' }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const stops = useMemo(() => (range ? priceStops(range) : []), [range]);
  const suggestedIndex = range ? stops.indexOf(range.suggested) : 0;
  const [index, setIndex] = useState(suggestedIndex);
  const [lowCheck, setLowCheck] = useState(false);
  useEffect(() => {
    if (visible) {
      setIndex(Math.max(0, suggestedIndex));
      setLowCheck(false);
    }
  }, [visible, suggestedIndex]);
  if (!range || !stops.length) return null;
  const price = stops[Math.min(index, stops.length - 1)];
  const lower = price < range.suggested;
  const higher = price > range.suggested;
  const atFloor = lower && index === 0;
  const raiseTo = [range.suggested, ...stops.filter(p => p > range.suggested).slice(0, 2)];
  const hint = lower
    ? { Icon: TrendingDown, text: 'Lower chance of getting a ride', color: colors.danger }
    : higher
    ? { Icon: TrendingUp, text: 'Higher chance of getting a ride', color: colors.success }
    : { Icon: Lightbulb, text: 'Higher the price, higher the chance of getting a ride', color: colors.textSecondary };
  const go = () => {
    if (booking) return;
    if (atFloor && !lowCheck) {
      setLowCheck(true);
      return;
    }
    onBook(price);
  };
  const markerEvery = stops.length > 7 ? Math.ceil(stops.length / 6) : 1;

  return (
    <BottomSheet visible={visible} onClose={booking ? () => {} : onClose} title={lowCheck ? undefined : 'Set a price that works for you'}>
      {lowCheck ? (
        <View style={s.body}>
          <View style={[s.lowIcon, { backgroundColor: colors.dangerLight }]}>
            <TrendingDown size={36} color={colors.danger} />
          </View>
          <Text style={s.lowTitle}>{formatINR(price)} is on the low side for the captain’s effort</Text>
          <Text style={s.lowBody}>Captains may not accept it. Add a little to get a ride faster.</Text>
          <View style={s.chips}>
            {raiseTo.map(p => (
              <Press
                key={p}
                feel
                onPress={() => {
                  setIndex(stops.indexOf(p));
                  setLowCheck(false);
                }}
                accessibilityRole="button"
                accessibilityLabel={`Raise the price to ${p} rupees`}
                style={[s.chip, { borderColor: colors.border, backgroundColor: colors.surface }]}
              >
                <Text style={s.chipText}>{formatINR(p)}</Text>
              </Press>
            ))}
          </View>
          <Btn title={booking ? 'Booking...' : `${verb} for ${formatINR(price)} anyway`} onPress={go} loading={booking} outline style={s.cta} />
        </View>
      ) : (
        <View style={s.body}>
          <View style={[s.priceBox, { backgroundColor: colors.chipBg }]} accessibilityLiveRegion="polite">
            <Text style={s.price}>{formatINR(price)}</Text>
          </View>
          <View style={s.hintRow}>
            <hint.Icon size={18} color={hint.color} />
            <Text style={[s.hint, { color: hint.color }]}>{hint.text}</Text>
          </View>
          <View style={s.labels}>
            {stops.map((p, i) => (
              <Text key={p} style={[s.label, i < suggestedIndex && { color: colors.danger }, i === suggestedIndex && { color: colors.text }, (i % markerEvery !== 0 && i !== stops.length - 1 && i !== suggestedIndex) && { opacity: 0 }]}>
                {i === suggestedIndex ? '◆' : delta(p - range.suggested)}
              </Text>
            ))}
          </View>
          <PriceSlider stops={stops} index={index} onIndex={setIndex} suggestedIndex={suggestedIndex} />
          {price !== range.suggested ? (
            <Press feel onPress={() => setIndex(suggestedIndex)} accessibilityRole="button" accessibilityLabel={`Reset to ${range.suggested} rupees`} style={[s.reset, { borderColor: colors.border }]}>
              <RotateCcw size={18} color={colors.text} />
              <Text style={s.resetText}>Reset to {formatINR(range.suggested)}</Text>
            </Press>
          ) : null}
          <Btn title={booking ? 'Booking...' : `${verb} ${vehicleName || 'Ride'} for ${formatINR(price)}`} onPress={go} loading={booking} style={s.cta} />
        </View>
      )}
    </BottomSheet>
  );
}

const makeStyles = colors => StyleSheet.create({
  body: { paddingHorizontal: 20, paddingBottom: 16, alignItems: 'center' },
  priceBox: { minWidth: 164, paddingVertical: 20, paddingHorizontal: 24, borderRadius: radius.lg, alignItems: 'center', marginTop: 8 },
  price: { fontSize: 44, fontWeight: '800', color: colors.text },
  hintRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12, paddingHorizontal: 8 },
  hint: { fontSize: 15, fontWeight: '500', flexShrink: 1, textAlign: 'center' },
  labels: { flexDirection: 'row', justifyContent: 'space-between', alignSelf: 'stretch', marginTop: 28, paddingHorizontal: 4 },
  label: { fontSize: 15, fontWeight: '600', color: colors.success, minWidth: 28, textAlign: 'center' },
  sliderWrap: { alignSelf: 'stretch', height: 48, justifyContent: 'center', marginTop: 4 },
  track: { position: 'absolute', left: 0, right: 0, height: 14, borderRadius: 7 },
  fill: { position: 'absolute', left: 0, height: 14, borderRadius: 7 },
  dot: { position: 'absolute', width: 6, height: 6, borderRadius: 3 },
  thumb: { position: 'absolute', width: THUMB, height: THUMB, borderRadius: THUMB / 2, backgroundColor: colors.surface, borderWidth: 5 },
  reset: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 20, borderRadius: radius.pill, borderWidth: 1, marginTop: 20 },
  resetText: { fontSize: 15, fontWeight: '600', color: colors.text },
  cta: { alignSelf: 'stretch', marginTop: 20 },
  lowIcon: { width: 80, height: 80, borderRadius: 40, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
  lowTitle: { fontSize: 20, fontWeight: '700', color: colors.text, textAlign: 'center', marginTop: 16 },
  lowBody: { fontSize: 14, color: colors.textSecondary, textAlign: 'center', marginTop: 8, lineHeight: 20 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10, marginTop: 16 },
  chip: { minHeight: 44, paddingHorizontal: 18, borderRadius: radius.pill, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  chipText: { fontSize: 15, fontWeight: '700', color: colors.text },
});
