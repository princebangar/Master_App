import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Modal, PermissionsAndroid, Platform, View } from 'react-native';
import { Camera } from 'react-native-camera-kit';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MousePointerClick, QrCode, ShieldCheck, X } from 'lucide-react-native';
import { radius, space, useTheme } from '../theme';
import AppText from './AppText';
import Button from './Button';
import CodeBoxes from './CodeBoxes';
import Pressable from './Pressable';
import { ToastOverlay } from '../context/ToastContext';

/**
 * The pickup check at the restaurant / store, one of four kinds the admin chose when the order was placed (the app never decides):
 *   otp      type the 4-digit code the restaurant shows            -> PickupOtp
 *   qr       scan the order's QR on the restaurant's app           -> PickupQr + QrScanner
 *   image    photograph the order                                  -> (the photo slot in the screen)
 *   direct   just confirm                                          -> PickupDirect
 * Orders placed before a method was configured keep the old "type the order number from the bill" check (in the screen).
 */

export function PickupOtp({ value, onChange, error }) {
  return (
    <View style={{ alignItems: 'center', marginBottom: space.lg }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: space.xs }}>
        <ShieldCheck size={18} color="#6B7280" />
        <AppText variant="h3" style={{ marginLeft: space.sm }}>Pickup OTP</AppText>
      </View>
      <AppText variant="small" color="textSecondary" style={{ textAlign: 'center', marginBottom: space.lg }}>Ask the restaurant for the 4-digit pickup code shown in their app.</AppText>
      <CodeBoxes length={4} value={value} onChange={onChange} error={Boolean(error)} label="Pickup OTP" />
      <AppText variant="smallStrong" color={error ? 'danger' : 'textMuted'} style={{ textAlign: 'center', marginTop: space.md }}>{error || 'You need this code to confirm the pickup.'}</AppText>
    </View>
  );
}

export function PickupQr({ onScan, error, busy }) {
  const { colors } = useTheme();
  return (
    <View style={{ alignItems: 'center', marginBottom: space.lg }}>
      <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginBottom: space.md }}>
        <QrCode size={30} color={colors.primary} />
      </View>
      <AppText variant="h3">Scan the order QR</AppText>
      <AppText variant="small" color="textSecondary" style={{ textAlign: 'center', marginTop: space.xs, marginBottom: space.md }}>Ask the restaurant to open this order in their app, then scan the QR code shown there.</AppText>
      <Button title="Scan QR code" icon={QrCode} onPress={onScan} disabled={busy} full={false} />
      {error ? <AppText variant="smallStrong" color="danger" style={{ textAlign: 'center', marginTop: space.md }}>{error}</AppText> : null}
    </View>
  );
}

export function PickupDirect({ error }) {
  const { colors } = useTheme();
  return (
    <View style={{ alignItems: 'center', marginBottom: space.lg }}>
      <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginBottom: space.md }}>
        <MousePointerClick size={30} color={colors.primary} />
      </View>
      <AppText variant="h3">Check the order</AppText>
      <AppText variant="small" color="textSecondary" style={{ textAlign: 'center', marginTop: space.xs }}>Make sure what you are given matches the order number shown above, then confirm the pickup.</AppText>
      {error ? <AppText variant="smallStrong" color="danger" style={{ textAlign: 'center', marginTop: space.md }}>{error}</AppText> : null}
    </View>
  );
}

/** A full-screen camera that reads one QR code and hands its text back. Asks for the camera permission first and says so if it is refused. */
export function QrScanner({ visible, onClose, onCode }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [perm, setPerm] = useState('asking'); // 'asking' | 'granted' | 'denied' | 'blocked'
  const handled = useRef(false);

  const ask = useCallback(async () => {
    if (Platform.OS !== 'android') { setPerm('granted'); return; }
    try {
      const has = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.CAMERA);
      if (has) { setPerm('granted'); return; }
      const r = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA, {
        title: 'Camera access', message: 'The camera is used only to scan the order QR code at pickup.', buttonPositive: 'Allow', buttonNegative: 'Not now',
      });
      setPerm(r === PermissionsAndroid.RESULTS.GRANTED ? 'granted' : r === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN ? 'blocked' : 'denied');
    } catch { setPerm('denied'); }
  }, []);

  useEffect(() => { if (visible) { handled.current = false; setPerm('asking'); ask(); } }, [visible, ask]);

  const read = e => {
    const text = e?.nativeEvent?.codeStringValue;
    if (!text || handled.current) return;
    handled.current = true; // one scan, one answer: the camera keeps reporting the same code
    onCode(String(text));
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: '#000000' }}>
        {perm === 'granted' ? (
          <Camera
            style={{ flex: 1 }} scanBarcode showFrame laserColor={colors.primary} frameColor="#FFFFFF" allowedBarcodeTypes={['qr']}
            scanThrottleDelay={800} onReadCode={read}
          />
        ) : (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl }}>
            <AppText variant="h3" color="#FFFFFF" style={{ textAlign: 'center' }}>{perm === 'asking' ? 'Opening the camera…' : 'Camera access is needed'}</AppText>
            {perm !== 'asking' ? (
              <>
                <AppText variant="small" color="rgba(255,255,255,0.8)" style={{ textAlign: 'center', marginTop: space.sm, marginBottom: space.lg }}>
                  {perm === 'blocked' ? 'Camera access was turned off for this app. Turn it on in Settings to scan the QR code.' : 'Allow the camera to scan the order QR code at pickup.'}
                </AppText>
                <Button title={perm === 'blocked' ? 'Open Settings' : 'Allow camera'} onPress={perm === 'blocked' ? () => Linking.openSettings() : ask} full={false} />
              </>
            ) : null}
          </View>
        )}
        <View pointerEvents="box-none" style={{ position: 'absolute', top: insets.top + space.md, left: space.lg, right: space.lg, flexDirection: 'row', alignItems: 'center' }}>
          <Pressable accessibilityLabel="Close the scanner" onPress={onClose} style={{ width: 46, height: 46, borderRadius: 23, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center' }}>
            <X size={22} color="#FFFFFF" />
          </Pressable>
          <AppText variant="bodyStrong" color="#FFFFFF" style={{ marginLeft: space.md }}>Scan the order QR code</AppText>
        </View>
        {perm === 'granted' ? (
          <View style={{ position: 'absolute', left: 0, right: 0, bottom: insets.bottom + space.xl, alignItems: 'center' }}>
            <View style={{ backgroundColor: 'rgba(0,0,0,0.55)', borderRadius: radius.pill, paddingHorizontal: space.lg, paddingVertical: space.sm }}>
              <AppText variant="small" color="#FFFFFF">Point the camera at the QR shown in the restaurant's app</AppText>
            </View>
          </View>
        ) : null}
      </View>
      <ToastOverlay />
    </Modal>
  );
}
