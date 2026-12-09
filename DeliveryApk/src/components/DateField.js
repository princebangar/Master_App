import React, { useMemo, useState } from 'react';
import { View } from 'react-native';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react-native';
import { radius, space, useTheme } from '../theme';
import { parseDmy } from '../utils/inputRules';
import AppText from './AppText';
import Field from './Field';
import Pressable from './Pressable';
import Sheet from './Sheet';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEK = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const pad = n => String(n).padStart(2, '0');
const toDmy = (y, m, d) => `${pad(d)}/${pad(m + 1)}/${y}`;
const utc = (y, m, d) => Date.UTC(y, m, d);
const today = () => { const n = new Date(); return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate())); };

export const todayUtcDate = today;
/** The latest birth date that is 18 years old today. */
export const dobMax = () => { const t = today(); return new Date(Date.UTC(t.getUTCFullYear() - 18, t.getUTCMonth(), t.getUTCDate())); };

/**
 * A date field that opens a calendar sheet instead of the keyboard. The value stays a 'DD/MM/YYYY' string, so the existing date rules
 * and the isoDay(parseDmy()) upload code work unchanged. `minDate` / `maxDate` are Dates (UTC); days outside them cannot be tapped.
 * `startDate` is where the calendar opens when the field is empty (a date of birth should open near 18 years ago, not today).
 */
export default function DateField({ label, value, onChange, minDate, maxDate, startDate, required, error, hint, placeholder = 'DD/MM/YYYY', style }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState({ y: 0, m: 0 });
  const [mode, setMode] = useState('days'); // 'days' | 'years'
  const picked = parseDmy(value);

  const minY = minDate ? minDate.getUTCFullYear() : (maxDate ? maxDate.getUTCFullYear() - 100 : today().getUTCFullYear() - 100);
  const maxY = maxDate ? maxDate.getUTCFullYear() : (minDate ? minDate.getUTCFullYear() + 50 : today().getUTCFullYear() + 50);

  const show = () => {
    let base = picked || startDate || maxDate || today();
    if (minDate && base < minDate) base = minDate; // e.g. an already-expired licence date: open at the first date that can be chosen
    if (maxDate && base > maxDate) base = maxDate;
    setView({ y: base.getUTCFullYear(), m: base.getUTCMonth() });
    setMode('days');
    setOpen(true);
  };

  const outside = (y, m, d) => {
    const t = utc(y, m, d);
    return (minDate && t < minDate.getTime()) || (maxDate && t > maxDate.getTime());
  };
  // a month is out of reach when all its days are before minDate or after maxDate
  const monthBlocked = (y, m) => {
    const first = utc(y, m, 1);
    const last = utc(y, m + 1, 0);
    return Boolean((minDate && last < minDate.getTime()) || (maxDate && first > maxDate.getTime()));
  };
  const prevOf = ({ y, m }) => (m === 0 ? { y: y - 1, m: 11 } : { y, m: m - 1 });
  const nextOf = ({ y, m }) => (m === 11 ? { y: y + 1, m: 0 } : { y, m: m + 1 });
  const reachable = t => t.y >= minY && t.y <= maxY && !monthBlocked(t.y, t.m);
  const step = dir => { const t = dir < 0 ? prevOf(view) : nextOf(view); if (reachable(t)) setView(t); };
  const canPrev = reachable(prevOf(view));
  const canNext = reachable(nextOf(view));
  // picking a year keeps the month when it is allowed there, else moves to the nearest allowed month
  const pickYear = y => {
    let m = view.m;
    while (m > 0 && monthBlocked(y, m) && maxDate && utc(y, m, 1) > maxDate.getTime()) m -= 1;
    while (m < 11 && monthBlocked(y, m) && minDate && utc(y, m + 1, 0) < minDate.getTime()) m += 1;
    setView({ y, m });
    setMode('days');
  };

  const cells = useMemo(() => {
    const first = new Date(utc(view.y, view.m, 1)).getUTCDay();
    const count = new Date(utc(view.y, view.m + 1, 0)).getUTCDate();
    const out = Array(first).fill(null);
    for (let d = 1; d <= count; d += 1) out.push(d);
    while (out.length % 7) out.push(null);
    return out;
  }, [view.y, view.m]);

  const years = useMemo(() => {
    const list = [];
    for (let y = minY; y <= maxY; y += 1) list.push(y);
    return maxDate ? list.reverse() : list;
  }, [minY, maxY, maxDate]);

  const pickDay = d => { onChange(toDmy(view.y, view.m, d)); setOpen(false); };
  const now = today();
  const isSel = d => picked && picked.getUTCFullYear() === view.y && picked.getUTCMonth() === view.m && picked.getUTCDate() === d;
  const isNow = d => now.getUTCFullYear() === view.y && now.getUTCMonth() === view.m && now.getUTCDate() === d;

  return (
    <>
      <Pressable onPress={show} accessibilityRole="button" accessibilityLabel={`${label}. ${value || 'Not set'}. Tap to choose a date`}>
        <View pointerEvents="none">
          <Field
            label={label} required={required} value={value} onChangeText={() => {}} placeholder={placeholder} error={error} hint={hint} style={style}
            showSoftInputOnFocus={false} caretHidden right={<CalendarDays size={20} color={colors.textSecondary} />}
          />
        </View>
      </Pressable>
      <Sheet visible={open} onClose={() => setOpen(false)} title={label} subtitle={picked ? value : 'Choose a date'}>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: space.md }}>
          <Pressable onPress={() => step(-1)} disabled={!canPrev || mode === 'years'} accessibilityLabel="Previous month" style={[navBtn(colors), { opacity: canPrev && mode === 'days' ? 1 : 0.3 }]}>
            <ChevronLeft size={22} color={colors.text} />
          </Pressable>
          <Pressable onPress={() => setMode(mode === 'days' ? 'years' : 'days')} accessibilityLabel="Choose year" style={{ flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center', flexDirection: 'row' }}>
            <AppText variant="h3">{MONTHS[view.m]} {view.y}</AppText>
            <AppText variant="smallStrong" color="primary" style={{ marginLeft: space.sm }}>{mode === 'days' ? 'Year' : 'Days'}</AppText>
          </Pressable>
          <Pressable onPress={() => step(1)} disabled={!canNext || mode === 'years'} accessibilityLabel="Next month" style={[navBtn(colors), { opacity: canNext && mode === 'days' ? 1 : 0.3 }]}>
            <ChevronRight size={22} color={colors.text} />
          </Pressable>
        </View>

        {mode === 'years' ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
            {years.map(y => {
              const sel = y === view.y;
              return (
                <View key={y} style={{ width: '25%', padding: space.xxs }}>
                  <Pressable onPress={() => pickYear(y)} accessibilityLabel={`Year ${y}`}
                    style={{ minHeight: 48, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', backgroundColor: sel ? colors.primary : colors.borderLight }}>
                    <AppText variant="bodyStrong" color={sel ? 'white' : 'text'}>{y}</AppText>
                  </Pressable>
                </View>
              );
            })}
          </View>
        ) : (
          <>
            <View style={{ flexDirection: 'row' }}>
              {WEEK.map((w, i) => (
                <View key={i} style={{ width: `${100 / 7}%`, alignItems: 'center', paddingVertical: space.xs }}>
                  <AppText variant="caption" color="textMuted">{w}</AppText>
                </View>
              ))}
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
              {cells.map((d, i) => {
                if (!d) return <View key={`e${i}`} style={{ width: `${100 / 7}%`, height: 48 }} />;
                const off = outside(view.y, view.m, d);
                const sel = isSel(d);
                return (
                  <View key={d} style={{ width: `${100 / 7}%`, height: 48, alignItems: 'center', justifyContent: 'center' }}>
                    <Pressable onPress={() => pickDay(d)} disabled={off} accessibilityLabel={`${d} ${MONTHS[view.m]} ${view.y}`}
                      style={{ width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', backgroundColor: sel ? colors.primary : 'transparent', borderWidth: isNow(d) && !sel ? 1.5 : 0, borderColor: colors.primary, opacity: off ? 0.28 : 1 }}>
                      <AppText variant="body" color={sel ? 'white' : 'text'}>{d}</AppText>
                    </Pressable>
                  </View>
                );
              })}
            </View>
          </>
        )}
      </Sheet>
    </>
  );
}

const navBtn = colors => ({ width: 48, height: 48, borderRadius: 24, backgroundColor: colors.borderLight, alignItems: 'center', justifyContent: 'center' });
