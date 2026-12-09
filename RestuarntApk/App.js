import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { ThemeProvider } from './src/theme';
import { PaperThemeProvider } from './src/theme/PaperTheme';
import { ToastProvider } from './src/context/ToastContext';
import { RestaurantProvider } from './src/context/RestaurantContext';
import AppNavigator from './src/navigation/AppNavigator';
import AnimatedSplash from './src/components/AnimatedSplash';
import { AlertHost } from './src/components/AppAlert';
import AuthFlow from './src/screens/auth/AuthFlow';
import PartnerTypeScreen from './src/screens/auth/PartnerTypeScreen';
import ForceLight from './src/theme/ForceLight';
import { lightPalette } from './src/context/ThemeContext';
import { AppConfigProvider, useAppConfig } from './src/context/AppConfigContext';
import { AuthProvider, useAuth } from './src/context/AuthContext';
import { startAppUpdateChecks } from './src/utils/appUpdate';
import { onPushOpened } from './src/utils/push';
import WorkerHomeScreen from './src/screens/worker/WorkerHomeScreen';
import OfflineScreen from './src/components/OfflineScreen';
import ServiceUnavailable from './src/components/ServiceUnavailable';
import { orderAlert } from './src/utils/orderAlert';
import { API_URL } from './src/config';
import PermissionsScreen, { shouldAskPermissions } from './src/screens/PermissionsScreen';

// Which module (Master > Feature flags) each partner kind and each signed-in vertical belongs to.
const MODULE_OF = { restaurant: 'food', grocery: 'qc', worker: 'services', food: 'food', qc: 'qc' };

function Content() {
  const { status, vertical, retry, signOut } = useAuth();
  const config = useAppConfig();
  const insets = useSafeAreaInsets();
  // 'restaurant' | 'grocery' | 'worker', chosen on the first screen after the splash. Not saved: every time the app opens signed out (after a log out the
  // login screen of the kind that was signed in opens; "Change partner type" on it goes back to the type screen).
  const [type, setType] = useState(null);
  const choose = v => setType(v);
  // Signed in: keep the kind as the one the partner is, so a log out lands on that kind's login screen (no number or code carried over).
  useEffect(() => { if (status === 'in') { setType(vertical === 'qc' ? 'grocery' : vertical === 'worker' ? 'worker' : 'restaurant'); } }, [status, vertical]);

  // Signed out, a tap on a partner notification ("Approved as a Service Partner" ...) opens the sign-in of that partner type. Only while signed out:
  // signed in, the app's own handler (orders) owns the tap, and each tapped notification is handed to one listener only.
  useEffect(() => {
    if (status === 'in') return undefined;
    return onPushOpened(d => { if (['restaurant', 'grocery', 'worker'].includes(d?.partner)) setType(d.partner); });
  }, [status]);

  // Every permission (notifications, camera, location, over other apps, full screen) is asked once, right after the splash, not when a feature first needs it.
  const [askPerms, setAskPerms] = useState(null); // null until known
  useEffect(() => { shouldAskPermissions().then(setAskPerms).catch(() => setAskPerms(false)); }, []);

  // the floating request card works with the app closed: it needs the kind of business and the API address
  useEffect(() => { if (status === 'in') orderAlert.setCardContext(vertical, API_URL); }, [status, vertical]);

  // Draw nothing until the saved session is checked and the admin's three pictures are downloaded (the launch animation
  // in Root covers the screen meanwhile), so the first screen after it is already complete.
  if (status === 'loading' || !config.ready) return null;
  if (askPerms === null) return null;
  // A partner that is already signed in goes straight to the app; everyone else picks a partner type first.
  // Login / sign-up screens draw edge to edge at the top (hero image) but must clear the system nav bar at the bottom.
  // Signed out (type, sign-in, code, sign-up forms) is always the light theme.
  const withBottomInset = el => (
    <ForceLight>
      <View style={{ flex: 1, backgroundColor: lightPalette.bg, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }}>{el}</View>
    </ForceLight>
  );
  // Signed in on this phone, but the server could not be reached to check it: a retry screen, not the sign-up screen.
  if (askPerms) return withBottomInset(<PermissionsScreen onDone={() => setAskPerms(false)} />);
  if (status === 'offline') return <OfflineScreen onRetry={retry} onSignOut={signOut} />;
  // Master > Feature flags: every kind of partner switched off, or the signed-in partner's own kind: "service not available"
  // (the session stays, so switching the module on again opens the app where it was).
  const features = config.features || {};
  const kindOn = k => features[MODULE_OF[k]] !== false;
  if (!kindOn('restaurant') && !kindOn('grocery') && !kindOn('worker')) return <ServiceUnavailable onRetry={config.refreshFeatures} onSignOut={status === 'in' ? signOut : null} />;
  if (status === 'in' && !kindOn(vertical)) return <ServiceUnavailable onRetry={config.refreshFeatures} onSignOut={signOut} />;
  if (status !== 'in' && (!type || !kindOn(type))) return withBottomInset(<PartnerTypeScreen onPick={choose} features={features} />);
  if (status !== 'in') return withBottomInset(<AuthFlow key={type} kind={type} onChangeType={() => choose(null)} />);
  // A home-services worker has no restaurant or store: they get their own home screen, not the restaurant app.
  if (vertical === 'worker') return <WorkerHomeScreen />;
  return (
    <RestaurantProvider>
      <AppNavigator />
    </RestaurantProvider>
  );
}

/** The app, with the Aodo launch animation over it until the session is checked and the admin's pictures are in. */
function Root() {
  const { status } = useAuth();
  const config = useAppConfig();
  const [done, setDone] = useState(false);
  const [covered, setCovered] = useState(false);
  // The app (the heavy first render) mounts once the blob has filled the screen, so the animation never stutters.
  return (
    <>
      {covered ? <Content /> : null}
      <AlertHost />
      {done ? null : <AnimatedSplash ready={covered && status !== 'loading' && config.ready} onCovered={() => setCovered(true)} onDone={() => setDone(true)} />}
    </>
  );
}

export default function App() {
  useEffect(() => startAppUpdateChecks(), []);
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider>
          <PaperThemeProvider>
            <ToastProvider>
              <AppConfigProvider>
                <AuthProvider>
                  <Root />
                </AuthProvider>
              </AppConfigProvider>
            </ToastProvider>
          </PaperThemeProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
