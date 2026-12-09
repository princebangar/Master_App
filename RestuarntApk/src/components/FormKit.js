import React, { useMemo, useState } from 'react';
import { Image, StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import AppText from './AppText';
import LinearGradient from 'react-native-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Camera, X } from 'lucide-react-native';
import { useTheme } from '../theme';
import { useHeaderGradient } from '../utils/headerGradient';
import { imageUri } from '../utils/imageUri';
import { FieldLabel } from '../screens/auth/ui';
import { PhotoSourceSheet } from './PhotoPick';
import { fs, lh, fw } from '../theme/typography';

/*
 * One look for the outlet forms: "Add an outlet" and "Edit outlet" are built from these same pieces, so they read as one screen.
 *   FormHeader   the green gradient top bar (back, title) for a form that opens on top of the app
 *   FormSection  a rounded card with a round icon, a title and a thin rule
 *   SquarePhotos square photo tiles with a square "Add photo" tile after them
 *   FormBar      the bar with the main button along the bottom
 * All of them are module-level components on purpose: one made inside a screen would remount on every keystroke.
 */

const GAP = 10;

export function FormHeader({ title, onBack, disabled }) {
  const insets = useSafeAreaInsets();
  const gradient = useHeaderGradient();
  const s = useMemo(() => headerStyles(), []);
  return (
    <LinearGradient colors={gradient} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[s.bar, { paddingTop: insets.top + 8 }]}>
      <View style={s.row}>
        <TouchableOpacity style={s.round} onPress={onBack} disabled={disabled} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel="Back">
          <ArrowLeft color="#FFFFFF" size={20} />
        </TouchableOpacity>
        <AppText style={s.title} numberOfLines={1}>{title}</AppText>
      </View>
    </LinearGradient>
  );
}

export function FormSection({ icon: Icon, title, sub, children }) {
  const { colors } = useTheme();
  const s = useMemo(() => sectionStyles(colors), [colors]);
  return (
    <View style={s.card}>
      <View style={s.head}>
        {!!Icon && <View style={s.icon}><Icon color={colors.primary} size={18} /></View>}
        <View style={{ flex: 1 }}>
          <AppText style={s.title}>{title}</AppText>
          {!!sub && <AppText style={s.sub}>{sub}</AppText>}
        </View>
      </View>
      <View style={s.rule} />
      {children}
    </View>
  );
}

const srcOf = v => imageUri(typeof v === 'string' ? v : v?.uri || '');

/**
 * Photos as squares, three to a row, the dashed "Add photo" square last. `items` are links or fresh picks ({ uri }).
 * With `max` of 1 it is a single photo: the square shows it, the cross removes it, and the add square comes back.
 */
export function SquarePhotos({ label, required, items = [], max = 10, sheetTitle, onAdd, onRemove, error, hint }) {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  // Screen padding 16 + 16, card padding 18 + 18 and its border 1 + 1, then two gaps between three tiles.
  const size = Math.floor((width - 32 - 36 - 2 - GAP * 2) / 3);
  const s = useMemo(() => tileStyles(colors, size), [colors, size]);
  return (
    <View>
      {!!label && <FieldLabel label={label} required={required} />}
      <View style={s.grid}>
        {items.map((it, i) => (
          <View key={`${srcOf(it)}-${i}`} style={s.tile}>
            <Image source={{ uri: srcOf(it) }} style={s.img} accessibilityIgnoresInvertColors />
            <TouchableOpacity style={s.x} onPress={() => onRemove(i)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Remove photo">
              <X color="#FFFFFF" size={13} strokeWidth={3} />
            </TouchableOpacity>
          </View>
        ))}
        {items.length < max && (
          <TouchableOpacity style={[s.tile, s.add, !!error && { borderColor: colors.danger }]} onPress={() => setOpen(true)} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel={sheetTitle || 'Add photo'}>
            <View style={s.addIcon}><Camera color={colors.primary} size={20} /></View>
            <AppText style={s.addText}>Add photo</AppText>
          </TouchableOpacity>
        )}
      </View>
      {!!hint && !error && <AppText style={s.hint}>{hint}</AppText>}
      {!!error && <AppText style={s.err}>{error}</AppText>}
      <PhotoSourceSheet visible={open} title={sheetTitle || label || 'Add photo'} onClose={() => setOpen(false)} onChoose={onAdd} />
    </View>
  );
}

/** The bottom bar that carries the main button. `bottom` lifts it above a tab bar or the keyboard. */
export function FormBar({ bottom = 0, children }) {
  const { colors } = useTheme();
  return <View style={{ position: 'absolute', left: 0, right: 0, bottom, paddingHorizontal: 16, paddingBottom: 12, paddingTop: 4, backgroundColor: colors.bg }}>{children}</View>;
}

const headerStyles = () =>
  StyleSheet.create({
    bar: { paddingHorizontal: 16, paddingBottom: 14, borderBottomLeftRadius: 26, borderBottomRightRadius: 26, shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.18, shadowRadius: 10, elevation: 6, zIndex: 2 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 },
    round: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.14)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.2)' },
    title: { flex: 1, color: '#FFFFFF', fontSize: fs.title, fontWeight: fw.bold, letterSpacing: -0.3 },
  });

const sectionStyles = colors =>
  StyleSheet.create({
    card: { backgroundColor: colors.cardBg, borderRadius: 26, borderWidth: 1, borderColor: colors.cardBorder, padding: 18, marginBottom: 16, shadowColor: '#0B3D2E', shadowOpacity: 0.1, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 3 },
    head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    icon: { width: 38, height: 38, borderRadius: 19, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
    title: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold },
    sub: { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 2, lineHeight: lh.secondary },
    rule: { height: 1, backgroundColor: colors.cardBorder, marginTop: 14, marginBottom: 2 },
  });

const tileStyles = (colors, size) =>
  StyleSheet.create({
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: GAP, marginTop: 2 },
    tile: { width: size, height: size },
    img: { width: size, height: size, borderRadius: 18, backgroundColor: colors.surfaceLight },
    x: { position: 'absolute', top: 6, right: 6, width: 24, height: 24, borderRadius: 12, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center' },
    add: { borderRadius: 18, borderWidth: 1.5, borderStyle: 'dashed', borderColor: colors.primary, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', gap: 6 },
    addIcon: { width: 38, height: 38, borderRadius: 19, backgroundColor: colors.cardBg, alignItems: 'center', justifyContent: 'center' },
    addText: { color: colors.primary, fontSize: fs.secondary, fontWeight: fw.semibold },
    hint: { color: colors.textMuted, fontSize: fs.label, marginTop: 8 },
    err: { color: colors.danger, fontSize: fs.label, marginTop: 6 },
  });
