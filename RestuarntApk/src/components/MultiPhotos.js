import React, { useMemo, useState } from 'react';
import { ActivityIndicator, Image, TouchableOpacity, View } from 'react-native';
import { Camera, X } from 'lucide-react-native';
import AppText from './AppText';
import { PhotoSourceSheet } from './PhotoPick';
import { pickPhoto } from '../utils/pickPhoto';
import { imageUri } from '../utils/imageUri';
import { useTheme } from '../theme';
import { fs, fw } from '../theme/typography';

export const MAX_ITEM_PHOTOS = 6;
const GAP = 10;
const COLS = 3;

/** A photo on file arrives as a link, a fresh pick as { uri }: both are shown the same way. */
const srcOf = v => imageUri(typeof v === 'string' ? v : v?.uri || '');

/** The photo list of an item as the form holds it: its `images`, or the single `image` of an older item. */
export const photosOf = it => {
  const list = Array.isArray(it?.images) ? it.images.filter(Boolean) : [];
  return list.length ? list : it?.image ? [it.image] : [];
};

/**
 * Up to MAX_ITEM_PHOTOS photos of one dish / product: square thumbnails, the first is the "Cover" (the photo the customer sees on the
 * list), any other can be made the cover, each has a cross to remove it and a dashed "Add photo" square comes last.
 * `value` is the list (links and fresh picks), `onChange(list)` gets the whole new list. `uploading` is the index being uploaded while the
 * form is sending (that tile shows a spinner and the whole control is locked).
 */
export default function MultiPhotos({ label = 'Photos (optional)', value = [], onChange, uploading = -1, locked = false, max = MAX_ITEM_PHOTOS, error }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [w, setW] = useState(0);
  const size = w > 0 ? Math.floor((w - GAP * (COLS - 1)) / COLS) : 0;
  const s = useMemo(
    () => ({
      grid: { flexDirection: 'row', flexWrap: 'wrap', gap: GAP, marginTop: 8 },
      tile: { width: size, height: size },
      img: { width: size, height: size, borderRadius: 14, backgroundColor: colors.surfaceLight },
      x: { position: 'absolute', top: 6, right: 6, width: 24, height: 24, borderRadius: 12, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center' },
      badge: { position: 'absolute', left: 6, bottom: 6, paddingHorizontal: 8, height: 22, borderRadius: 11, justifyContent: 'center', backgroundColor: colors.primary },
      badgeText: { color: '#FFFFFF', fontSize: fs.meta, fontWeight: fw.semibold },
      make: { position: 'absolute', left: 6, bottom: 6, paddingHorizontal: 8, height: 22, borderRadius: 11, justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.6)' },
      add: { borderRadius: 14, borderWidth: 1.5, borderStyle: 'dashed', borderColor: error ? colors.danger : colors.primary, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', gap: 4 },
      busy: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, borderRadius: 14, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' },
    }),
    [colors, size, error],
  );
  const add = async src => {
    const a = await pickPhoto(src);
    if (a?.uri) onChange([...value, a].slice(0, max));
  };
  const makeCover = i => onChange([value[i], ...value.filter((_, idx) => idx !== i)]);
  const remove = i => onChange(value.filter((_, idx) => idx !== i));
  return (
    <View style={{ marginTop: 14 }} onLayout={e => setW(e.nativeEvent.layout.width)}>
      <AppText style={{ color: colors.text, fontWeight: fw.semibold, fontSize: fs.secondary }}>{label}</AppText>
      <AppText style={{ color: colors.textSecondary, fontSize: fs.meta, marginTop: 2 }}>{`Up to ${max} photos. The first one is the cover.`}</AppText>
      {size > 0 && (
        <View style={s.grid}>
          {value.map((it, i) => (
            <View key={`${srcOf(it)}-${i}`} style={s.tile}>
              <Image source={{ uri: srcOf(it) }} style={s.img} accessibilityIgnoresInvertColors />
              {i === 0 ? (
                <View style={s.badge} pointerEvents="none"><AppText style={s.badgeText}>Cover</AppText></View>
              ) : (
                <TouchableOpacity style={s.make} disabled={locked} onPress={() => makeCover(i)} hitSlop={6} accessibilityRole="button" accessibilityLabel={`Make photo ${i + 1} the cover`}>
                  <AppText style={s.badgeText}>Make cover</AppText>
                </TouchableOpacity>
              )}
              {!locked && (
                <TouchableOpacity style={s.x} onPress={() => remove(i)} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Remove photo ${i + 1}`}>
                  <X color="#FFFFFF" size={13} strokeWidth={3} />
                </TouchableOpacity>
              )}
              {uploading === i && (
                <View style={s.busy} accessibilityLabel="Uploading photo"><ActivityIndicator color="#FFFFFF" /></View>
              )}
            </View>
          ))}
          {value.length < max && !locked && (
            <TouchableOpacity style={[s.tile, s.add]} onPress={() => setOpen(true)} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel="Add photo">
              <Camera color={colors.primary} size={20} />
              <AppText style={{ color: colors.primary, fontSize: fs.meta, fontWeight: fw.semibold }}>Add photo</AppText>
            </TouchableOpacity>
          )}
        </View>
      )}
      {!!error && <AppText style={{ color: colors.danger, fontSize: fs.meta, marginTop: 4 }}>{error}</AppText>}
      <PhotoSourceSheet visible={open} title="Add a photo" onClose={() => setOpen(false)} onChoose={add} />
    </View>
  );
}

/**
 * Uploads the fresh picks of a photo list one after another and returns the list of links, cover first. A failed upload throws with the
 * photo's number, before anything is saved. `onStep(i)` tells the form which tile is uploading (-1 when done).
 */
export async function uploadPhotos(list, upload, onStep) {
  const out = [];
  try {
    for (let i = 0; i < list.length; i += 1) {
      const it = list[i];
      if (typeof it === 'string') { out.push(it); continue; }
      onStep?.(i);
      try {
        out.push(await upload(it));
      } catch (e) {
        throw new Error(`Photo ${i + 1} did not upload: ${e?.message || 'try again.'}`);
      }
    }
  } finally {
    onStep?.(-1);
  }
  return out;
}
