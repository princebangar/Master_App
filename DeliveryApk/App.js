import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from './src/theme';
import { PaperThemeProvider } from './src/theme/PaperTheme';
import { AppConfigProvider, useAppConfig } from './src/context/AppConfigContext';
import AnimatedSplash from './src/components/AnimatedSplash';
import { AlertHost } from './src/components/AppAlert';
import { ToastProvider } from './src/context/ToastContext';
import { AuthProvider, useAuth } from './src/context/AuthContext';
import { DutyProvider } from './src/context/DutyContext';
import { JobProvider } from './src/context/JobContext';
import LocationSharing from './src/components/LocationSharing';
import AppNavigator from './src/navigation/AppNavigator';
import { startAppUpdateChecks } from './src/utils/appUpdate';

/** The app, with the Aodo launch animation over it until the session and the admin's look are loaded. */
function Root() {
  const { stage } = useAuth();
  const { ready } = useAppConfig();
  const [done, setDone] = useState(false);
  const [covered, setCovered] = useState(false);
  // The navigator (the heavy first render) mounts once the blob has filled the screen, so the animation never stutters.
  return (
    <>
      {covered ? <AppNavigator /> : <View style={{ flex: 1, backgroundColor: '#FFFFFF' }} />}
      <AlertHost />
      {done ? null : <AnimatedSplash ready={covered && stage !== 'loading' && ready} onCovered={() => setCovered(true)} onDone={() => setDone(true)} />}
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
          <AppConfigProvider>
            <ToastProvider>
              <AuthProvider>
                <DutyProvider>
                  <JobProvider>
                    <Root />
                    <LocationSharing />
                  </JobProvider>
                </DutyProvider>
              </AuthProvider>
            </ToastProvider>
          </AppConfigProvider>
          </PaperThemeProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
