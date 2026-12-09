import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Image, View } from 'react-native';
import { launchCamera, launchImageLibrary } from 'react-native-image-picker';
import { ensureCameraPermission, CAMERA_DENIED } from '../../utils/cameraPermission';
import { Camera, Image as ImageIcon } from 'lucide-react-native';
import { radius, space, useTheme } from '../../theme';
import { VERTICALS } from '../../config';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import Pressable from '../../components/Pressable';
import Sheet from '../../components/Sheet';
import { errorText } from '../../utils/errorText';
import { imageUri } from '../../utils/imageUri';

/** Shared pieces of the Profile screens: errors, per-business writes, photo picking, small layout parts. */

export const errMsg = e => errorText(e);
export const isOffline = e => Boolean(e) && e.status === 0;
export const verticalLabel = v => (VERTICALS[v] ? VERTICALS[v].label : String(v));

/** Run `fn(vertical)` for every business at once; never throws. Returns [{ v, ok, value?, error? }]. */
export async function eachVertical(verticals, fn) {
  return Promise.all((verticals || []).map(async v => {
    try { return { v, ok: true, value: await fn(v) }; } catch (error) { return { v, ok: false, error }; }
  }));
}

/** Toast the honest outcome of a write that went to several businesses. Returns true when at least one business saved. */
export function reportResults(toast, results, doneTitle) {
  const okList = results.filter(r => r.ok);
  const bad = results.filter(r => !r.ok);
  if (!bad.length) { toast({ type: 'success', title: doneTitle }); return true; }
  if (!okList.length) { toast({ type: 'error', title: 'Could not save', message: errMsg(bad[0].error) }); return false; }
  toast({
    type: 'warning', title: 'Saved in part',
    message: `Saved for ${okList.map(r => verticalLabel(r.v)).join(', ')}. Not saved for ${bad.map(r => `${verticalLabel(r.v)} (${errMsg(r.error)})`).join('; ')}`,
    duration: 7000,
  });
  return true;
}

/** Pick a photo from camera or gallery. Resolves to { uri, name, type } or null (cancelled / failed, with `onError` told why). */
export async function pickImage(source, onError) {
  try {
    if (source === 'camera' && !(await ensureCameraPermission())) {
      onError?.(CAMERA_DENIED);
      return null;
    }
    const opts = { mediaType: 'photo', quality: 0.8, maxWidth: 1600, maxHeight: 1600, selectionLimit: 1, includeBase64: false };
    const res = source === 'camera' ? await launchCamera(opts) : await launchImageLibrary(opts);
    if (res?.didCancel) return null;
    if (res?.errorCode) {
      onError?.(res.errorCode === 'permission' ? 'Allow camera or photo access in Settings to add a photo.' : res.errorMessage || 'Could not open the picture.');
      return null;
    }
    const a = res?.assets && res.assets[0];
    if (!a || !a.uri) return null;
    return { uri: a.uri, name: a.fileName || `photo-${Date.now()}.jpg`, type: a.type || 'image/jpeg' };
  } catch (e) {
    onError?.(errorText(e, 'Could not open the picture.'));
    return null;
  }
}

/** A sheet asking Camera or Gallery. */
export function PhotoSheet({ visible, onClose, onPick, title = 'Add a photo' }) {
  return (
    <Sheet visible={visible} onClose={onClose} title={title}>
      <View style={{ paddingBottom: space.lg }}>
        <Button title="Take a photo" icon={Camera} onPress={() => onPick('camera')} style={{ marginBottom: space.md }} />
        <Button title="Choose from gallery" icon={ImageIcon} variant="outline" onPress={() => onPick('gallery')} />
      </View>
    </Sheet>
  );
}

export function VerticalBadge({ v }) {
  return <Badge label={VERTICALS[v] ? (VERTICALS[v].short || VERTICALS[v].label) : v} tone={v === 'qc' ? 'qc' : 'food'} />;
}

export function SectionTitle({ children, style }) {
  return <AppText variant="caption" color="textMuted" style={[{ marginTop: space.lg, marginBottom: space.sm, marginLeft: space.xs }, style]}>{String(children).toUpperCase()}</AppText>;
}

/** An inline note (warning / info) with text. */
export function Note({ tone = 'info', title, children, style }) {
  const { colors } = useTheme();
  return (
    <View style={[{ backgroundColor: colors[`${tone}Light`], borderRadius: radius.md, padding: space.md, marginBottom: space.lg }, style]}>
      {title ? <AppText variant="smallStrong" color={colors[tone]}>{title}</AppText> : null}
      <AppText variant="small" color="textSecondary" style={title ? { marginTop: space.xs } : null}>{children}</AppText>
    </View>
  );
}

/** Round avatar: the photo, or the initials on a tinted disc. */
export function Avatar({ uri, label, size = 64 }) {
  const { colors } = useTheme();
  const [bad, setBad] = useState(false);
  useEffect(() => { setBad(false); }, [uri]);
  const base = { width: size, height: size, borderRadius: size / 2 };
  if (uri && !bad) return <Image source={{ uri: imageUri(uri) }} onError={() => setBad(true)} style={[base, { backgroundColor: colors.borderLight }]} />;
  return (
    <View style={[base, { backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' }]}>
      <AppText variant="h2" color="primary">{label}</AppText>
    </View>
  );
}

/** Thumbnail of a document photo; falls back to a text tile when there is none or it fails to load. */
export function DocThumb({ uri, size = 56 }) {
  const { colors } = useTheme();
  const [bad, setBad] = useState(false);
  useEffect(() => { setBad(false); }, [uri]);
  const base = { width: size, height: size, borderRadius: radius.md, backgroundColor: colors.borderLight };
  if (uri && !bad) return <Image source={{ uri: imageUri(uri) }} onError={() => setBad(true)} style={base} resizeMode="cover" />;
  return <View style={[base, { alignItems: 'center', justifyContent: 'center' }]}><AppText variant="caption" color="textMuted">NO PHOTO</AppText></View>;
}

/** Progress bar, `value` between 0 and 1. */
export function Bar({ value, color }) {
  const { colors } = useTheme();
  const w = Math.max(0, Math.min(1, Number(value) || 0));
  return (
    <View style={{ height: 8, borderRadius: 4, backgroundColor: colors.borderLight, overflow: 'hidden' }}>
      <View style={{ width: `${w * 100}%`, height: 8, borderRadius: 4, backgroundColor: color || colors.primary }} />
    </View>
  );
}

/** Press-once guard for async handlers: `const [busy, run] = useBusy(); onPress={() => run(async () => {...})}`. */
export function useBusy() {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const run = useCallback(async fn => {
    if (lock.current) return undefined;
    lock.current = true; setBusy(true);
    try { return await fn(); } finally { lock.current = false; if (live.current) setBusy(false); }
  }, []);
  return [busy, run];
}

/** A tappable row used as a choice. */
export function Choice({ label, on, onPress }) {
  const { colors } = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityState={{ selected: on }} style={{ minHeight: 40, paddingHorizontal: space.lg, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', marginRight: space.sm, marginBottom: space.sm, backgroundColor: on ? colors.primary : colors.cardBg, borderWidth: 1, borderColor: on ? colors.primary : colors.border }}>
      <AppText variant="smallStrong" color={on ? colors.white : colors.textSecondary}>{label}</AppText>
    </Pressable>
  );
}

/** Fill a FormData with text fields (skips undefined) and optional files `{ field: {uri,name,type} }`. */
export function buildForm(fields, files) {
  const f = new FormData();
  Object.keys(fields || {}).forEach(k => { if (fields[k] !== undefined && fields[k] !== null) f.append(k, String(fields[k])); });
  Object.keys(files || {}).forEach(k => { const x = files[k]; if (x && x.uri) f.append(k, { uri: x.uri, name: x.name || `${k}.jpg`, type: x.type || 'image/jpeg' }); });
  return f;
}

/** Why a business has no session: { label for a chip, sentence for a screen }. `reason` comes from AuthContext.linkNote. */
export function linkReason(v, reason) {
  const name = verticalLabel(v);
  if (reason === 'pending') return { chip: `${name} pending approval`, tone: 'warning', text: `Your ${name} application is waiting for approval. You will get ${name} requests once it is approved.` };
  if (reason === 'rejected') return { chip: `${name} rejected`, tone: 'danger', text: `Your ${name} application was not approved. Contact support to find out why.` };
  if (reason === 'not_registered' || !reason) return { chip: `${name} not registered`, tone: 'neutral', text: `You are not registered for ${name} with this phone number.` };
  return { chip: `${name} ${String(reason).replace(/_/g, ' ')}`, tone: 'neutral', text: `${name} is not available for your account right now (${String(reason).replace(/_/g, ' ')}).` };
}
