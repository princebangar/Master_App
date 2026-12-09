import React, { useEffect } from 'react';
import { StatusBar } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { NavigationContainer, DefaultTheme, DarkTheme } from '@react-navigation/native';
import { ThemeProvider, useTheme } from './src/theme';
import { PaperThemeProvider } from './src/theme/PaperTheme';
import RootNavigator from './src/navigation/RootNavigator';
import { AuthProvider } from './src/navigation/AuthContext';
import { CartProvider } from './src/navigation/CartContext';
import { AddressProvider } from './src/navigation/AddressContext';
import { WalletProvider } from './src/navigation/WalletContext';
import { AppConfigProvider } from './src/navigation/AppConfigContext';
import { OrdersProvider } from './src/navigation/OrdersContext';
import { WishlistProvider } from './src/navigation/WishlistContext';
import { GuideProvider } from './src/navigation/GuideContext';
import { DialogProvider, ToastProvider, useToast } from './src/components/Kit';
import UserGuideOverlay from './src/components/UserGuideOverlay';
import ModulesGate from './src/components/ServiceUnavailable';
import { navigationRef } from './src/navigation/ref';
import { setForegroundPushHandler, startPush, onPushOpened } from './src/utils/push';
import { startAppUpdateChecks } from './src/utils/appUpdate';

/** Shows a push that arrives while the app is open as a toast. */
function PushToasts() {
  const { show } = useToast();
  useEffect(() => {
    setForegroundPushHandler(msg => show(msg, { tone: 'info', duration: 5000 }));
    return () => setForegroundPushHandler(null);
  }, [show]);
  return null;
}

/** The status bar and the navigation backgrounds follow the light/dark choice (no white flash between screens in dark mode). */
function ThemedShell({ children }) {
  const { isDark, colors } = useTheme();
  const base = isDark ? DarkTheme : DefaultTheme;
  const theme = {
    ...base,
    colors: { ...base.colors, primary: colors.primary, background: colors.bg, card: colors.surface, text: colors.text, border: colors.border },
  };
  return (
    <>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />
      <NavigationContainer ref={navigationRef} theme={theme}>
        {children}
      </NavigationContainer>
    </>
  );
}

export default function App() {
  useEffect(() => startPush(), []);
  // a tapped chat message opens that order's chat (the navigator may still be starting: wait for it a few seconds)
  useEffect(
    () =>
      onPushOpened(d => {
        const chat = d?.type === 'chat_message' && d.orderId;
        // an order status push ("Order cancelled", "Out for delivery" ...) opens that order (the push carries its database id and its code: QCO- is grocery)
        const status = d?.type === 'order_status' && d.orderMongoId;
        if (!chat && !status) return;
        let tries = 0;
        const go = () => {
          if (!navigationRef.isReady()) {
            if ((tries += 1) < 40) setTimeout(go, 250);
            return;
          }
          if (chat) navigationRef.navigate('RideChat', { kind: 'order', orderId: String(d.orderId), vertical: d.vertical === 'qc' ? 'qc' : 'food' });
          else navigationRef.navigate('OrderDetail', { id: String(d.orderMongoId), type: String(d.orderId || '').startsWith('QCO') ? 'grocery' : 'food' });
        };
        go();
      }),
    [],
  );
  useEffect(() => startAppUpdateChecks(), []);
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider>
          <PaperThemeProvider>
          <DialogProvider>
            <ToastProvider>
              <AppConfigProvider>
              <AuthProvider>
                <CartProvider>
                  <AddressProvider>
                    <WalletProvider>
                      <OrdersProvider>
                        <WishlistProvider>
                          <GuideProvider>
                            {/* every module switched off (Master > Feature flags): "service not available" instead of the app */}
                            <ModulesGate>
                              <ThemedShell>
                                <RootNavigator />
                              </ThemedShell>
                            </ModulesGate>
                            <UserGuideOverlay />
                            <PushToasts />
                          </GuideProvider>
                        </WishlistProvider>
                      </OrdersProvider>
                    </WalletProvider>
                  </AddressProvider>
                </CartProvider>
              </AuthProvider>
              </AppConfigProvider>
            </ToastProvider>
          </DialogProvider>
          </PaperThemeProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
