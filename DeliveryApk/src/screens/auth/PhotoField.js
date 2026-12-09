import React, { useRef, useState } from 'react';
import { Image, View } from 'react-native';
import { launchCamera, launchImageLibrary } from 'react-native-image-picker';
import { Camera, Image as ImageIcon, Pencil, Trash2 } from 'lucide-react-native';
import { radius, space, useTheme } from '../../theme';
import AppText from '../../components/AppText';
import Pressable from '../../components/Pressable';
import Row from '../../components/Row';
import Sheet from '../../components/Sheet';
import { errorText } from '../../utils/errorText';
import { ensureCameraPermission, CAMERA_DENIED } from '../../utils/cameraPermission';

const MAX_BYTES = 10 * 1024 * 1024;
const OPTIONS = { mediaType: 'photo', quality: 0.75, maxWidth: 1600, maxHeight: 1600, selectionLimit: 1, includeBase64: false };

/** Opens the camera or gallery. Resolves { uri, name, type } or null when cancelled; throws Error(message) for a readable failure. */
export async function pickImage(source) {
  if (source === 'camera' && !(await ensureCameraPermission())) throw new Error(CAMERA_DENIED);
  const res = await (source === 'camera' ? launchCamera : launchImageLibrary)(OPTIONS);
  if (!res || res.didCancel) return null;
  if (res.errorCode) {
    if (res.errorCode === 'permission') throw new Error(`Allow ${source === 'camera' ? 'camera' : 'photo'} access in Settings to add a photo.`);
    if (res.errorCode === 'camera_unavailable') throw new Error('No camera is available on this phone.');
    throw new Error(res.errorMessage || 'Could not open the photo. Please try again.');
  }
  const a = Array.isArray(res.assets) ? res.assets[0] : null;
  if (!a?.uri) return null;
  if (a.fileSize && a.fileSize > MAX_BYTES) throw new Error('That photo is too large. Choose one under 10 MB.');
  const type = a.type && a.type.startsWith('image/') ? a.type : 'image/jpeg';
  return { uri: a.uri, name: a.fileName || `photo-${Date.now()}.${type === 'image/png' ? 'png' : 'jpg'}`, type };
}

/**
 * One photo slot. `value` is null, a new local photo { uri, name, type }, or { uri, existing: true } for a photo already on file
 * (reverify) which is shown but not re-sent. Tap to add; replace / remove once there is one.
 */
export default function PhotoField({ label, hint, value, onChange, error, disabled, circle }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState('');
  const picking = useRef(false);

  const choose = source => {
    setOpen(false);
    // Let the sheet close before the native picker takes over.
    setTimeout(async () => {
      if (picking.current) return;
      picking.current = true; setProblem('');
      try {
        const img = await pickImage(source);
        if (img) onChange(img);
      } catch (e) {
        setProblem(errorText(e, 'Could not add the photo.'));
      } finally { picking.current = false; }
    }, 250);
  };

  const size = 72;
  const shape = circle ? size / 2 : radius.md;
  const shownError = error || problem;
  return (
    <View style={{ marginBottom: space.lg }}>
      {label ? <AppText variant="smallStrong" color="textSecondary" style={{ marginBottom: space.xs + 2 }}>{label}</AppText> : null}
      <Pressable
        onPress={() => setOpen(true)}
        disabled={disabled}
        accessibilityLabel={value ? `Change ${label}` : `Add ${label}`}
        style={{ flexDirection: 'row', alignItems: 'center', borderWidth: 1.5, borderStyle: value ? 'solid' : 'dashed', borderColor: shownError ? colors.danger : colors.border, borderRadius: radius.md, backgroundColor: colors.cardBg, padding: space.md, minHeight: size + space.lg * 2 }}
      >
        <View style={{ width: size, height: size, borderRadius: shape, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
          {value?.uri ? <Image source={{ uri: value.uri }} style={{ width: size, height: size }} resizeMode="cover" /> : <Camera size={26} color={colors.primary} />}
        </View>
        <View style={{ flex: 1, marginLeft: space.md }}>
          <AppText variant="bodyStrong">{value ? (value.existing ? 'On file' : 'Photo added') : 'Add photo'}</AppText>
          <AppText variant="small" color="textSecondary">{value ? 'Tap to replace or remove' : hint || 'Camera or gallery'}</AppText>
        </View>
        {value ? <Pencil size={18} color={colors.textMuted} /> : null}
      </Pressable>
      {shownError ? <AppText variant="small" color="danger" style={{ marginTop: space.xs }}>{shownError}</AppText> : null}
      <Sheet visible={open} onClose={() => setOpen(false)} title={label || 'Photo'}>
        <Row icon={Camera} title="Take a photo" subtitle="Use the camera" onPress={() => choose('camera')} />
        <Row icon={ImageIcon} title="Choose from gallery" subtitle="Pick a saved photo" onPress={() => choose('gallery')} divider={Boolean(value)} />
        {value ? <Row icon={Trash2} title="Remove photo" danger onPress={() => { setOpen(false); onChange(null); }} divider={false} /> : null}
      </Sheet>
    </View>
  );
}
