import React from 'react';
import { KeyboardAvoidingView, Modal, Pressable as RNPressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { X } from 'lucide-react-native';
import { radius, space, useTheme } from '../theme';
import AppText from './AppText';
import Pressable from './Pressable';
import { ToastOverlay } from '../context/ToastContext';

/** A bottom sheet. Tap outside or the X to close (unless `locked`, e.g. while a request is running). Content scrolls if tall. */
export default function Sheet({ visible, onClose, title, subtitle, children, locked, footer }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={locked ? undefined : onClose} statusBarTranslucent navigationBarTranslucent>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1, justifyContent: 'flex-end' }}>
        <RNPressable style={{ ...StyleAbs, backgroundColor: 'rgba(5,8,15,0.55)' }} onPress={locked ? undefined : onClose} accessibilityLabel="Close" />
        <View style={{ backgroundColor: colors.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, maxHeight: '90%', paddingBottom: insets.bottom + space.md }}>
          <View style={{ alignItems: 'center', paddingTop: space.sm }}>
            <View style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: colors.border }} />
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.xl, paddingTop: space.md, paddingBottom: space.sm }}>
            <View style={{ flex: 1 }}>
              {title ? <AppText variant="h2">{title}</AppText> : null}
              {subtitle ? <AppText variant="small" color="textSecondary">{subtitle}</AppText> : null}
            </View>
            {!locked ? (
              <Pressable onPress={onClose} accessibilityLabel="Close" style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: colors.borderLight, alignItems: 'center', justifyContent: 'center' }}>
                <X size={20} color={colors.textSecondary} />
              </Pressable>
            ) : null}
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: space.xl, paddingBottom: space.md }}>{children}</ScrollView>
          {footer ? <View style={{ paddingHorizontal: space.xl, paddingTop: space.sm }}>{footer}</View> : null}
        </View>
      </KeyboardAvoidingView>
      <ToastOverlay />
    </Modal>
  );
}
const StyleAbs = { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 };
