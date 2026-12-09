import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { useVocab } from '../utils/vertical';
import { View, StyleSheet, ScrollView, TouchableOpacity } from 'react-native';
import { Alert } from '../components/AppAlert';
import Switch from '../components/MaterialSwitch';
import AppText from '../components/AppText';
import {
  Settings,
  Volume2,
  Moon,
  ShieldCheck,
  LogOut,
  Info,
} from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { useAuth } from '../context/AuthContext';
import { fs, lh, fw } from '../theme/typography';
import { orderAlert } from '../utils/orderAlert';
import { OverlayRow } from '../components/OverlayPermission';

export default function SettingsScreen() {
  const { colors } = useTheme();
  const { isQc } = useVocab();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { signOut } = useAuth();
  const {
    isSoundAlertEnabled,
    setIsSoundAlertEnabled,
  } = useRestaurant();

  // Rings the phone for real for a few seconds, the way a new order does.
  const [testing, setTesting] = useState(false);
  const handleTestSiren = () => {
    if (!orderAlert.available) {
      Alert.alert('Not available', 'This phone build cannot ring for orders yet. Install the latest app.');
      return;
    }
    if (testing) {
      orderAlert.stopRinging();
      setTesting(false);
      return;
    }
    orderAlert.startRinging(5000);
    setTesting(true);
    setTimeout(() => setTesting(false), 5000);
  };

  // Android 14+ can switch full-screen alerts off for an app; without them a new order cannot open over the lock screen.
  const [fullScreenOk, setFullScreenOk] = useState(true);
  const checkFullScreen = useCallback(() => { orderAlert.canUseFullScreen().then(setFullScreenOk); }, []);
  useEffect(() => { checkFullScreen(); }, [checkFullScreen]);

  return (
    <ScrollView style={styles.container} showsVerticalScrollIndicator={false}>
      {/* Sound & Notifications */}
      <AppText style={styles.sectionTitle}>Sound & Order Alerts</AppText>
      <View style={styles.card}>
        <View style={styles.settingRow}>
          <View style={styles.iconBox}>
            <Volume2 color={colors.primary} size={18} />
          </View>
          <View style={{ flex: 1, marginLeft: 12 }}>
            <AppText style={styles.settingTitle}>Loud order alert siren</AppText>
            <AppText style={styles.settingSub}>Plays a continuous ringtone when new orders arrive.</AppText>
          </View>
          <Switch
            value={isSoundAlertEnabled}
            onValueChange={setIsSoundAlertEnabled}
            trackColor={{ false: colors.cardBorder, true: colors.primaryLight }}
            thumbColor={isSoundAlertEnabled ? colors.primary : colors.textMuted}
          />
        </View>

        <TouchableOpacity
          style={styles.testSoundBtn}
          onPress={handleTestSiren}
          activeOpacity={0.7}
        >
          <AppText style={styles.testSoundText}>{testing ? '■ Stop the test ring' : '▶ Test alert sound & volume'}</AppText>
        </TouchableOpacity>

        <OverlayRow style={{ marginTop: 14 }} />

        {!fullScreenOk && (
          <TouchableOpacity style={styles.testSoundBtn} onPress={() => { orderAlert.openFullScreenSettings(); setTimeout(checkFullScreen, 1500); }} activeOpacity={0.7} accessibilityRole="button">
            <AppText style={styles.testSoundText}>Allow full-screen order alerts</AppText>
          </TouchableOpacity>
        )}
      </View>

      <AppText style={styles.sectionTitle}>Application Diagnostics</AppText>
      <View style={styles.card}>
        <View style={[styles.actionRow, { borderTopWidth: 1, borderTopColor: colors.borderLight }]}>
          <Info color={colors.textSecondary} size={18} />
          <View style={{ flex: 1, marginLeft: 10 }}>
            <AppText style={styles.infoTitle}>{isQc ? 'Aodo Store Partner APK' : 'Aodo Restaurant Partner APK'}</AppText>
            <AppText style={styles.infoSub}>Version 1.0.0</AppText>
          </View>
        </View>
      </View>

      {/* Logout Button */}
      <TouchableOpacity
        style={styles.logoutBtn}
        onPress={() =>
          Alert.alert('Log out', `Are you sure you want to log out of the ${isQc ? 'store' : 'restaurant'} terminal?`, [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Log out', style: 'destructive', onPress: signOut },
          ])
        }
        activeOpacity={0.8}
      >
        <LogOut color={colors.danger} size={18} />
        <AppText style={styles.logoutText}>Log out of terminal</AppText>
      </TouchableOpacity>

      <View style={{ height: 40 }} />
    </ScrollView>
  );
}

const createStyles = colors => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  sectionTitle: {
    color: colors.textMuted,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    letterSpacing: 0.8,
    marginBottom: 8,
  },
  card: {
    backgroundColor: colors.surface,
    padding: 14,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginBottom: 16,
  },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  iconBox: {
    width: 36,
    height: 36,
    borderRadius: radius.sm,
    backgroundColor: colors.cardBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  settingTitle: {
    color: colors.text,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  settingSub: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    marginTop: 2,
    lineHeight: lh.meta,
  },
  testSoundBtn: {
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: colors.borderLight,
  },
  testSoundText: {
    color: colors.primary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  connectedBadge: {
    backgroundColor: colors.successLight,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
  },
  connectedText: {
    color: colors.success,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
  },
  actionText: {
    color: colors.text,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    marginLeft: 10,
  },
  infoTitle: {
    color: colors.text,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  infoSub: {
    color: colors.textMuted,
    fontSize: fs.meta,
    marginTop: 2,
  },
  logoutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(239, 68, 68, 0.1)',
    borderRadius: radius.sm,
    paddingVertical: 13,
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.3)',
    gap: 8,
  },
  logoutText: {
    color: colors.danger,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
});

