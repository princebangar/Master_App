import React from 'react';
import { View } from 'react-native';
import { NavigationContainer, DefaultTheme, DarkTheme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { useTheme } from '../theme';
import { useAuth } from '../context/AuthContext';
import { useAppConfig } from '../context/AppConfigContext';
import OfflineBanner from '../components/OfflineBanner';
import ServiceUnavailable from '../components/ServiceUnavailable';
import DutyOverlays from '../components/DutyOverlays';
import JobOverlays from '../components/JobOverlays';
import ActiveJobScreen from '../screens/trip/ActiveJobScreen';
import ChatScreen from '../screens/chat/ChatScreen';
import { navigationRef } from './navRef';
import TabBar from './TabBar';

import AuthFlow from '../screens/auth/AuthFlow';
import HomeScreen from '../screens/home/HomeScreen';
import ActiveDeliveryScreen from '../screens/delivery/ActiveDeliveryScreen';
import ReturnPickupsScreen from '../screens/delivery/ReturnPickupsScreen';
import WalletScreen from '../screens/wallet/WalletScreen';
import WithdrawScreen from '../screens/wallet/WithdrawScreen';
import HistoryScreen from '../screens/history/HistoryScreen';
import TripDetailScreen from '../screens/history/TripDetailScreen';
import ProfileScreen from '../screens/profile/ProfileScreen';
import PersonalDetailsScreen from '../screens/profile/PersonalDetailsScreen';
import DocumentsScreen from '../screens/profile/DocumentsScreen';
import VehicleScreen from '../screens/profile/VehicleScreen';
import BankDetailsScreen from '../screens/profile/BankDetailsScreen';
import SupportScreen from '../screens/profile/SupportScreen';
import ReferralScreen from '../screens/profile/ReferralScreen';
import OrderSettingsScreen from '../screens/profile/OrderSettingsScreen';
import LegalScreen from '../screens/profile/LegalScreen';
import NotificationsScreen from '../screens/profile/NotificationsScreen';
import TaxiHome from '../screens/taxi/TaxiHome';
import TaxiWallet from '../screens/taxi/TaxiWallet';
import TaxiHistory from '../screens/taxi/TaxiHistory';
import TaxiProfile from '../screens/taxi/TaxiProfile';
import TaxiDocuments from '../screens/taxi/TaxiDocuments';
import IncentivesScreen from '../screens/profile/IncentivesScreen';
import TaxiNotifications from '../screens/taxi/TaxiNotifications';
import TaxiSupport from '../screens/taxi/TaxiSupport';
import { RentalStoreScreen, RentalBookingScreen } from '../screens/taxi/RentalStaffScreens';

const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();

/** The four main tabs. A taxi / parcel driver with no Food or QC account gets the same four tabs made from the taxi account. */
function Tabs() {
  const { taxiOnly } = useAuth();
  return (
    <Tab.Navigator tabBar={props => <TabBar {...props} />} backBehavior="history" screenOptions={{ headerShown: false }}>
      <Tab.Screen name="Home" component={taxiOnly ? TaxiHome : HomeScreen} />
      <Tab.Screen name="Wallet" component={taxiOnly ? TaxiWallet : WalletScreen} />
      <Tab.Screen name="History" component={taxiOnly ? TaxiHistory : HistoryScreen} />
      <Tab.Screen name="Profile" component={taxiOnly ? TaxiProfile : ProfileScreen} />
    </Tab.Navigator>
  );
}

/** While the session loads the launch animation (App.js) covers the screen; this is only the plain background under it. */
function Splash() {
  const { colors } = useTheme();
  return <View style={{ flex: 1, backgroundColor: colors.bg }} />;
}

export default function AppNavigator() {
  const { stage, features } = useAuth();
  const { ready } = useAppConfig();
  const { colors, isDark } = useTheme();
  const base = isDark ? DarkTheme : DefaultTheme;
  const theme = { ...base, colors: { ...base.colors, background: colors.bg, card: colors.surface, text: colors.text, border: colors.border, primary: colors.primary } };

  if (stage === 'loading' || !ready) return <Splash />;
  // Food, Quick Commerce and Rides all switched off (Master > Feature flags): nothing to do here. The sessions stay for when one is back.
  if (!features.food && !features.qc && !features.taxi) return <ServiceUnavailable />;
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <OfflineBanner />
      <NavigationContainer theme={theme} ref={navigationRef}>
        {stage === 'out' ? (
          <AuthFlow />
        ) : (
          <Stack.Navigator screenOptions={{ headerShown: false, animation: 'slide_from_right' }}>
            <Stack.Screen name="Tabs" component={Tabs} />
            <Stack.Screen name="ActiveDelivery" component={ActiveDeliveryScreen} options={{ animation: 'slide_from_bottom', gestureEnabled: false }} />
            <Stack.Screen name="ReturnPickups" component={ReturnPickupsScreen} />
            <Stack.Screen name="ActiveJob" component={ActiveJobScreen} options={{ animation: 'slide_from_bottom', gestureEnabled: false }} />
            <Stack.Screen name="TripDetail" component={TripDetailScreen} />
            <Stack.Screen name="Chat" component={ChatScreen} />
            <Stack.Screen name="Withdraw" component={WithdrawScreen} />
            <Stack.Screen name="Notifications" component={NotificationsScreen} />
            <Stack.Screen name="PersonalDetails" component={PersonalDetailsScreen} />
            <Stack.Screen name="Documents" component={DocumentsScreen} />
            <Stack.Screen name="Vehicle" component={VehicleScreen} />
            <Stack.Screen name="BankDetails" component={BankDetailsScreen} />
            <Stack.Screen name="Support" component={SupportScreen} />
            <Stack.Screen name="Referral" component={ReferralScreen} />
            <Stack.Screen name="Incentives" component={IncentivesScreen} />
            <Stack.Screen name="OrderSettings" component={OrderSettingsScreen} />
            <Stack.Screen name="Legal" component={LegalScreen} />
            <Stack.Screen name="TaxiDocuments" component={TaxiDocuments} />
            <Stack.Screen name="TaxiNotifications" component={TaxiNotifications} />
            <Stack.Screen name="TaxiSupport" component={TaxiSupport} />
            <Stack.Screen name="RentalStore" component={RentalStoreScreen} />
            <Stack.Screen name="RentalBooking" component={RentalBookingScreen} />
          </Stack.Navigator>
        )}
        {stage === 'in' ? <DutyOverlays /> : null}
        {stage === 'in' ? <JobOverlays /> : null}
      </NavigationContainer>
    </View>
  );
}
