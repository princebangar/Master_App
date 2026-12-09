import React, { useMemo } from 'react';
import { Image, Modal, Pressable, StyleSheet, TouchableOpacity, View } from 'react-native';
import Switch from './MaterialSwitch';
import AppText, { AppTextInput } from './AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Eye, Pencil, Search, Trash2, X } from 'lucide-react-native';
import { useTheme } from '../theme';
import { imageUri } from '../utils/imageUri';
import { fs, lh, fw } from '../theme/typography';
import { ToastOverlay } from '../context/ToastContext';

/*
 * The small parts the Inventory screens share, so Categories, Items and Add-ons look like one family:
 * a search bar, filter chips, the round view / edit / delete buttons, a green switch, a veg mark, and two sheets.
 */

export const MINT_DARK = { deep: '#4ADE9A', main: '#34D399', soft: 'rgba(52, 211, 153, 0.16)', softer: 'rgba(52, 211, 153, 0.08)', line: 'rgba(52, 211, 153, 0.30)', red: '#F87171', redSoft: 'rgba(248, 113, 113, 0.16)' };

/** Light-theme tint colours and their dark-theme equivalents (text/icon tints get lighter, soft backgrounds turn translucent). */
const DARK_TONES = {
  '#DC2626': '#F87171', '#FDECEC': 'rgba(248, 113, 113, 0.16)',
  '#B45309': '#FBBF24', '#FEF3C7': 'rgba(251, 191, 36, 0.16)', '#92400E': '#FCD34D', '#D97706': '#FBBF24', '#F6D77A': 'rgba(251, 191, 36, 0.35)',
  '#047857': '#34D399', '#DCFCE7': 'rgba(52, 211, 153, 0.16)',
  '#1D4ED8': '#7AA2FF', '#DBEAFE': 'rgba(122, 162, 255, 0.16)',
  '#0B5D3B': '#4ADE9A', '#E3F5EC': 'rgba(52, 211, 153, 0.16)',
  '#6B7280': '#9CA3AF', '#F1F5F9': 'rgba(148, 163, 184, 0.16)',
  '#E5EDE8': 'rgba(255, 255, 255, 0.10)', '#D6F0E2': 'rgba(52, 211, 153, 0.22)', '#1F2937': '#F3F4F6', '#4B5563': '#A8B3C2', '#F7FBF9': 'rgba(255, 255, 255, 0.05)', '#E3EFE8': 'rgba(255, 255, 255, 0.10)', '#EEF3F0': 'rgba(255, 255, 255, 0.08)', '#BFE6D2': 'rgba(52, 211, 153, 0.35)',
};

const isHex = v => /^#[0-9a-fA-F]{6}$/.test(String(v || ''));
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const rgba = (hex, a) => `rgba(${rgb(hex).join(', ')}, ${a})`;
/** Blend `hex` toward white by `k` (0 = unchanged, 1 = white): the light tones a dark screen needs. */
const lighten = (hex, k) => `#${rgb(hex).map(c => Math.round(c + (255 - c) * k).toString(16).padStart(2, '0')).join('')}`;

/**
 * The accent set every card, chip, pill and icon in these screens draws from, built from the two colours the admin controls in Master
 * settings > Partner app: the brand colour (buttons and chips) and the top bar. Change either there and every screen follows, so nothing
 * is a separate hard-coded green.
 *   main  the brand colour        deep  the top bar's colour (solid pills, the + button, figures)
 *   soft / softer / line  light tints of the brand colour for backgrounds and borders
 * On a dark screen the colours are lightened so they stay readable.
 */
export const useMint = () => {
  const { colors, isDark, headerGradient } = useTheme();
  const primary = colors.primary;
  const top = headerGradient?.[0];
  return useMemo(() => {
    const base = isHex(primary) ? primary : MINT.main;
    const bar = isHex(top) ? top : MINT.deep;
    if (isDark) {
      return { deep: lighten(base, 0.12), main: lighten(base, 0.3), soft: rgba(base, 0.18), softer: rgba(base, 0.09), line: rgba(base, 0.32), red: MINT_DARK.red, redSoft: MINT_DARK.redSoft };
    }
    return { deep: bar, main: base, soft: rgba(base, 0.12), softer: rgba(base, 0.06), line: rgba(base, 0.28), red: MINT.red, redSoft: MINT.redSoft };
  }, [primary, top, isDark]);
};

/** Maps a fixed light-theme colour to its dark-theme equivalent when dark is on: `const tone = useTone(); tone('#FEF3C7')`. */
export const useTone = () => {
  const { isDark } = useTheme();
  return c => (isDark && DARK_TONES[c]) || c;
};

export const MINT = { deep: '#0B5D3B', main: '#12805A', soft: '#E3F5EC', softer: '#F2FBF6', line: '#BFE6D2', red: '#DC2626', redSoft: '#FDECEC' };

export function SearchBar({ value, onChangeText, placeholder }) {
  const { colors, isDark } = useTheme();
  const M = useMint();
  return (
    <View style={[k.search, { borderColor: M.line }, isDark && { backgroundColor: colors.cardBg }]}>
      <Search color={M.main} size={17} />
      <AppTextInput
        style={[k.searchInput, { color: colors.text }]}
        placeholder={placeholder}
        placeholderTextColor={colors.textMuted}
        value={value}
        onChangeText={onChangeText}
        accessibilityLabel={placeholder}
      />
    </View>
  );
}

/** Pill chips: the chosen one is solid deep green. `items` are { id, label, icon? } with icon an element. */
export function FilterChips({ items, value, onChange }) {
  const { colors, isDark } = useTheme();
  const M = useMint();
  return (
    <View style={k.chips}>
      {items.map(c => {
        const on = value === c.id;
        return (
          <TouchableOpacity key={c.id} style={[k.chip, on ? k.chipOn : k.chipOff, on ? { backgroundColor: M.deep } : { backgroundColor: isDark ? colors.cardBg : '#FFFFFF', borderColor: M.line }]} onPress={() => onChange(c.id)} activeOpacity={0.85} accessibilityRole="button" accessibilityState={{ selected: on }}>
            {!!c.icon && c.icon}
            <AppText style={[k.chipText, isDark && { color: colors.text }, on && { color: isDark ? '#06140E' : '#FFFFFF' }]}>{c.label}</AppText>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

function RoundBtn({ icon: Icon, color, bg, onPress, label, busy }) {
  return (
    <TouchableOpacity style={[k.round, { backgroundColor: bg }]} onPress={onPress} disabled={busy} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel={label}>
      <Icon color={color} size={14} strokeWidth={2.2} />
    </TouchableOpacity>
  );
}

/** View, edit and delete as three small round buttons. A button whose handler is missing is left out. */
export function RowActions({ name, onView, onEdit, onDelete, busy }) {
  const MINT = useMint();
  return (
    <View style={k.actions}>
      {!!onView && <RoundBtn icon={Eye} color={MINT.main} bg={MINT.soft} onPress={onView} label={`View ${name}`} />}
      {!!onEdit && <RoundBtn icon={Pencil} color={MINT.main} bg={MINT.soft} onPress={onEdit} label={`Edit ${name}`} />}
      {!!onDelete && <RoundBtn icon={Trash2} color={MINT.red} bg={MINT.redSoft} onPress={onDelete} busy={busy} label={`Delete ${name}`} />}
    </View>
  );
}

export const GreenSwitch = ({ value, onValueChange, label, disabled }) => {
  const { isDark } = useTheme();
  const M = useMint();
  return (
    <Switch
      value={value}
      onValueChange={onValueChange}
      disabled={disabled}
      trackColor={{ false: isDark ? '#3B4651' : '#CBD5E1', true: M.main }}
      thumbColor={isDark && !value ? '#D1D5DB' : '#FFFFFF'}
      accessibilityLabel={label}
      style={{ transform: [{ scaleX: 0.9 }, { scaleY: 0.9 }] }}
    />
  );
};

export const VegMark = ({ veg }) => {
  const { colors, isDark } = useTheme();
  const c = veg ? '#16A34A' : '#DC2626';
  return (
    <View style={[k.veg, { borderColor: c }, isDark && { backgroundColor: colors.cardBg }]}>
      <View style={[k.vegDot, { backgroundColor: c }]} />
    </View>
  );
};

/** A dish, category or add-on picture on a soft square; a plain tile with `fallback` (an icon element) when there is none. */
export function Thumb({ uri, size, height, radius = 18, fallback }) {
  const MINT = useMint();
  const h = height || size;
  return uri ? (
    <Image source={{ uri: imageUri(uri) }} style={{ width: size, height: h, borderRadius: radius, backgroundColor: MINT.softer }} resizeMode="cover" accessibilityIgnoresInvertColors />
  ) : (
    <View style={{ width: size, height: h, borderRadius: radius, backgroundColor: MINT.soft, alignItems: 'center', justifyContent: 'center' }}>{fallback}</View>
  );
}

function SheetShell({ visible, onClose, children }) {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" statusBarTranslucent onRequestClose={onClose}>
      <Pressable style={{ flex: 1, backgroundColor: isDark ? 'rgba(0,0,0,0.65)' : 'rgba(6,20,14,0.5)' }} onPress={onClose} accessibilityLabel="Close" />
      <View style={{ backgroundColor: colors.cardBg, borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 18 + insets.bottom }}>
        <View style={{ alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: colors.cardBorder, marginBottom: 12 }} />
        {children}
      </View>
      <ToastOverlay />
    </Modal>
  );
}

/** A short list of things to do with one row: [{ label, icon, danger, onPress }]. */
export function ActionSheet({ visible, title, actions = [], onClose }) {
  const { colors } = useTheme();
  const MINT = useMint();
  return (
    <SheetShell visible={visible} onClose={onClose}>
      <AppText style={{ color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold, marginBottom: 6 }} numberOfLines={1}>{title}</AppText>
      {actions.map(a => {
        const Icon = a.icon;
        const c = a.danger ? MINT.red : MINT.main;
        return (
          <TouchableOpacity key={a.label} style={k.sheetRow} onPress={() => { onClose(); setTimeout(a.onPress, 200); }} activeOpacity={0.8} accessibilityRole="button">
            <View style={[k.sheetIcon, { backgroundColor: a.danger ? MINT.redSoft : MINT.soft }]}><Icon color={c} size={16} /></View>
            <AppText style={{ color: a.danger ? MINT.red : colors.text, fontSize: fs.body, fontWeight: fw.semibold }}>{a.label}</AppText>
          </TouchableOpacity>
        );
      })}
      <TouchableOpacity onPress={onClose} activeOpacity={0.8} style={{ alignItems: 'center', paddingVertical: 12, marginTop: 4 }}>
        <AppText style={{ color: colors.textSecondary, fontWeight: fw.semibold }}>Cancel</AppText>
      </TouchableOpacity>
    </SheetShell>
  );
}

/** Read-only details of one dish or add-on: its picture, name, price, a line about it, and facts as label / value rows. */
export function DetailSheet({ visible, title, image, price, description, chips = [], rows = [], fallback, onClose }) {
  const { colors } = useTheme();
  const MINT = useMint();
  const tone = useTone();
  const s = useMemo(() => k, []);
  return (
    <SheetShell visible={visible} onClose={onClose}>
      <View style={s.detailHead}>
        <Thumb uri={image} size={72} radius={16} fallback={fallback} />
        <View style={{ flex: 1 }}>
          <AppText style={{ color: colors.text, fontSize: fs.section, fontWeight: fw.semibold }} numberOfLines={2}>{title}</AppText>
          {price !== undefined && price !== null && <AppText style={{ color: MINT.deep, fontSize: fs.cardTitle, fontWeight: fw.semibold, marginTop: 3 }}>{`₹${price}`}</AppText>}
        </View>
        <TouchableOpacity onPress={onClose} style={s.closeBtn} accessibilityRole="button" accessibilityLabel="Close"><X color={colors.textSecondary} size={18} /></TouchableOpacity>
      </View>
      {!!description && <AppText style={{ color: colors.textSecondary, fontSize: fs.secondary, lineHeight: lh.secondary, marginTop: 12 }}>{description}</AppText>}
      {chips.length > 0 && (
        <View style={s.detailChips}>
          {chips.map(x => <View key={x.label} style={[s.smallChip, { backgroundColor: tone(x.bg) }]}><AppText style={[s.smallChipText, { color: tone(x.color) }]}>{x.label}</AppText></View>)}
        </View>
      )}
      {rows.length > 0 && (
        <View style={[s.facts, { borderTopColor: tone('#E5EDE8') }]}>
          {rows.map(r => (
            <View key={r.label} style={[s.factRow, { borderBottomColor: tone('#EEF3F0') }]}>
              <AppText style={{ color: colors.textSecondary, fontSize: fs.secondary }}>{r.label}</AppText>
              <AppText style={{ color: colors.text, fontSize: fs.secondary, fontWeight: fw.semibold, flexShrink: 1, textAlign: 'right' }}>{r.value}</AppText>
            </View>
          ))}
        </View>
      )}
    </SheetShell>
  );
}

/** The soft status chip under a row ("Pending approval", "Changes in review" ...). */
export const StatusChips = ({ chips }) => {
  const tone = useTone();
  return chips.length ? (
    <View style={k.rowChips}>
      {chips.map(x => <View key={x.label} style={[k.smallChip, { backgroundColor: tone(x.bg) }]}><AppText style={[k.smallChipText, { color: tone(x.color) }]}>{x.label}</AppText></View>)}
    </View>
  ) : null;
};

export const k = StyleSheet.create({
  search: { flexDirection: 'row', alignItems: 'center', gap: 10, height: 42, paddingHorizontal: 14, borderRadius: 21, borderWidth: 1, backgroundColor: '#FFFFFF' },
  searchInput: { flex: 1, fontSize: fs.body, paddingVertical: 0 },
  chips: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, paddingHorizontal: 16, borderRadius: 18 },
  chipOn: { backgroundColor: MINT.deep },
  chipOff: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: MINT.line },
  chipText: { color: '#1F2937', fontSize: fs.secondary, fontWeight: fw.semibold },
  round: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  actions: { flexDirection: 'row', gap: 6 },
  veg: { width: 13, height: 13, borderWidth: 1.5, borderRadius: 3, alignItems: 'center', justifyContent: 'center', backgroundColor: '#FFFFFF' },
  vegDot: { width: 6, height: 6, borderRadius: 3 },
  rowChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  smallChip: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10 },
  smallChipText: { fontSize: fs.meta, fontWeight: fw.semibold },
  sheetRow: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12 },
  sheetIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  detailHead: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  closeBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-start', marginRight: -8 },
  detailChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 12 },
  facts: { marginTop: 14, borderTopWidth: 1, borderTopColor: '#E5EDE8' },
  factRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12, paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: '#EEF3F0' },
});
