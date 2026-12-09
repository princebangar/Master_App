import React, { useRef, useState } from 'react';
import { View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CloudOff } from 'lucide-react-native';
import { space, useTheme } from '../theme';
import AppText from './AppText';
import Button from './Button';
import { fetchAppConfig } from '../api/rider';
import { setFeatures } from '../utils/features';

/**
 * Food, Quick Commerce and Rides are all switched off (Master > Feature flags): this app has no work to offer, so it says so.
 * "Check again" asks the server once more (the button is busy meanwhile, so a second tap does nothing); the app also asks when it
 * comes back to the front. A module switched on again brings the app back with the rider still signed in.
 */
export default function ServiceUnavailable() {
  const { colors } = useTheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const asking = useRef(false);
  const check = async () => {
    if (asking.current) return;
    asking.current = true; setBusy(true); setError('');
    try {
      const fresh = await fetchAppConfig();
      if (fresh?.features) setFeatures(fresh.features);
    } catch (e) {
      setError(e?.status === 0 ? 'No connection. Please check your internet and try again.' : 'Could not check right now. Please try again.');
    } finally {
      asking.current = false; setBusy(false);
    }
  };
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: space.xxl }}>
        <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginBottom: space.lg }}>
          <CloudOff size={30} color={colors.primary} strokeWidth={1.8} />
        </View>
        <AppText variant="h3" style={{ textAlign: 'center' }} accessibilityRole="header">Service not available</AppText>
        <AppText variant="small" color="textSecondary" style={{ textAlign: 'center', marginTop: space.xs }}>
          This service is not available right now. Please check back later.
        </AppText>
        {error ? <AppText variant="small" color="danger" style={{ textAlign: 'center', marginTop: space.md }} accessibilityLiveRegion="polite">{error}</AppText> : null}
        <View style={{ marginTop: space.lg, alignSelf: 'stretch' }}>
          <Button title="Check again" loading={busy} loadingTitle="Checking..." onPress={check} variant="secondary" />
        </View>
      </View>
    </SafeAreaView>
  );
}
