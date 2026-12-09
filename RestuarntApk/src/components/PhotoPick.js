import React, { useState } from 'react';
import { Image, Modal, Pressable, TouchableOpacity, View } from 'react-native';
import AppText from './AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Camera, Image as ImageIcon, Pencil } from 'lucide-react-native';
import { HelperText, Surface, TouchableRipple } from 'react-native-paper';
import { REQUIRED_RED } from '../screens/auth/ui';
import { useTheme } from '../theme';
import { fs, fw } from '../theme/typography';
import { ToastOverlay } from '../context/ToastContext';
import { sameProps } from '../utils/sameProps';

// Tap opens a Camera / Gallery sheet; whichever is chosen goes through the cropper before it lands here.
// `existing` is the link of a photo already on file: it is shown ("On file") until a new one is picked, so only what is wrong has to be sent again.
export function PhotoSourceSheet({ visible, title, onClose, onChoose }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const choose = source => {
    onClose();
    // Let the sheet close before the native picker takes over the screen.
    setTimeout(() => onChoose(source), 250);
  };
  const option = (source, Icon, name, sub) => (
    <TouchableOpacity
      onPress={() => choose(source)}
      activeOpacity={0.8}
      style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 14, paddingHorizontal: 4 }}
    >
      <View style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' }}>
        <Icon size={20} color={colors.primary} />
      </View>
      <View style={{ marginLeft: 14, flex: 1 }}>
        <AppText style={{ color: colors.text, fontWeight: fw.semibold, fontSize: fs.cardTitle }}>{name}</AppText>
        <AppText style={{ color: colors.textSecondary, fontSize: fs.label, marginTop: 2 }}>{sub}</AppText>
      </View>
    </TouchableOpacity>
  );
  return (
    <Modal visible={visible} transparent animationType="slide" statusBarTranslucent onRequestClose={onClose}>
      <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' }} onPress={onClose} />
      <View
        style={{
          backgroundColor: colors.cardBg,
          borderTopLeftRadius: 20,
          borderTopRightRadius: 20,
          paddingHorizontal: 20,
          paddingTop: 10,
          paddingBottom: 16 + insets.bottom,
        }}
      >
        <View style={{ alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: colors.cardBorder, marginBottom: 12 }} />
        <AppText style={{ color: colors.text, fontWeight: fw.semibold, fontSize: fs.section, marginBottom: 4 }}>{title}</AppText>
        {option('camera', Camera, 'Take photo', 'Use the camera, then crop')}
        {option('gallery', ImageIcon, 'Choose from gallery', 'Pick a saved photo, then crop')}
        <TouchableOpacity onPress={onClose} activeOpacity={0.8} style={{ alignItems: 'center', paddingVertical: 12, marginTop: 4 }}>
          <AppText style={{ color: colors.textSecondary, fontWeight: fw.semibold }}>Cancel</AppText>
        </TouchableOpacity>
      </View>
      <ToastOverlay />
    </Modal>
  );
}

export default function PhotoPick({ label, required, value, existing, error, onPick }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const onFile = !value && !!existing;
  const shown = value || (existing ? { uri: existing } : null);
  const edge = error ? colors.danger : shown ? colors.primary : colors.cardBorder;
  return (
    <View style={{ marginTop: 14 }}>
      <Surface style={{ borderRadius: 12, backgroundColor: colors.cardBg, borderWidth: shown ? 1.5 : 1, borderColor: edge, overflow: 'hidden' }} elevation={0}>
        <TouchableRipple
          onPress={() => setOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={`${label}${required ? ', required' : ''}. ${shown ? 'Photo added. Tap to change' : 'No photo. Tap to add'}`}
          style={{ paddingHorizontal: 14, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', minHeight: 72 }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            {shown ? (
              <Image source={{ uri: shown.uri }} fadeDuration={0} style={{ width: 48, height: 48, borderRadius: 8, backgroundColor: colors.surface }} />
            ) : (
              <View style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' }}>
                <Camera size={22} color={colors.primary} />
              </View>
            )}
            <View style={{ flex: 1, marginLeft: 14 }}>
              <AppText style={{ color: colors.text, fontWeight: fw.semibold, fontSize: fs.secondary }}>
                {label}
                {!!required && <AppText style={{ color: REQUIRED_RED }}> *</AppText>}
              </AppText>
              <AppText style={{ color: shown ? colors.primary : colors.textSecondary, fontSize: fs.meta, marginTop: 2 }}>
                {shown ? (onFile ? 'On file. Tap to replace' : 'Added. Tap to change') : 'Tap to take or choose a photo'}
              </AppText>
            </View>
            <Pencil size={18} color={colors.textSecondary} />
          </View>
        </TouchableRipple>
      </Surface>
      {!!error && (
        <HelperText type="error" visible padding="none" style={{ marginTop: 4, fontSize: fs.meta }}>
          {error}
        </HelperText>
      )}
      <PhotoSourceSheet visible={open} title={label} onClose={() => setOpen(false)} onChoose={onPick} />
    </View>
  );
}

/** PhotoPick for the long sign-up forms: redrawn only when its photo, label or error changes. */
export const FastPhotoPick = React.memo(PhotoPick, sameProps);
