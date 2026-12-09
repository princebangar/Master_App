import React, { useEffect, useState } from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { DialogProvider, ToastProvider } from '../src/components/Kit';
import { AuthProvider } from '../src/navigation/AuthContext';
import { CartProvider, useCart } from '../src/navigation/CartContext';
import { AddressProvider } from '../src/navigation/AddressContext';
import { WalletProvider } from '../src/navigation/WalletContext';
import { OrdersProvider, useOrders } from '../src/navigation/OrdersContext';
import { mapOrder } from '../src/api/mappers';
import { mapRide } from '../src/api/rideMapper';
import { estimateBill } from '../src/hooks/useQuote';
import { CheckoutScreen, CouponsScreen, OrderSuccessScreen } from '../src/screens/CheckoutScreens';
import { OrderTrackingScreen, OrderDetailScreen } from '../src/screens/OrderScreens';
import { AddressesScreen, AddAddressScreen } from '../src/screens/AddressScreens';
import ServiceBookingScreen from '../src/screens/ServiceBookingScreen';
import {
  NotificationsScreen,
  HelpScreen,
  EditProfileScreen,
  AddMoneyScreen,
  ReferScreen,
} from '../src/screens/MoreScreens';
import { TaxiScreen, GroceryScreen } from '../src/screens/GroceryServicesTaxi';
import ServicesScreen from '../src/screens/ServicesScreen';
import ServiceDetailScreen from '../src/screens/ServiceDetailScreen';
import ServiceBookingStatusScreen from '../src/screens/ServiceBookingStatusScreen';
import ServiceBookingReviewScreen from '../src/screens/ServiceBookingReviewScreen';
import ServiceBookingsScreen from '../src/screens/ServiceBookingsScreen';
import ParcelScreen from '../src/screens/ParcelScreen';
import OutstationScreen from '../src/screens/OutstationScreen';
import { RentalScreen, RentalBookScreen, RentalTripScreen, RentalQuoteScreen } from '../src/screens/RentalScreens';
import { TaxiTicketsScreen, TaxiNewTicketScreen, TaxiTicketScreen } from '../src/screens/TaxiSupportScreens';
import { ServiceTicketsScreen, ServiceNewTicketScreen, ServiceTicketScreen } from '../src/screens/ServiceSupportScreens';
import { Store99Screen } from '../src/screens/Store99Screen';
import { FoodScreen, RestaurantScreen } from '../src/screens/FoodScreens';
import HomeScreen from '../src/screens/HomeScreen';
import { LoginScreen, SignupScreen } from '../src/screens/AuthScreens';
import { OrdersScreen, BookingsScreen, WalletScreen, ProfileScreen, CartScreen } from '../src/screens/AccountScreens';
import { setActiveService } from '../src/navigation/activeService';

const Stack = createNativeStackNavigator();

// What the server sends for one food order, one grocery order and one ride (trimmed to the fields the app reads).
const foodRaw = {
  _id: 'o1',
  order_id: 'FOD-1',
  orderStatus: 'preparing',
  restaurantId: { _id: 'r1', restaurantName: 'Spice Route Kitchen', location: { coordinates: [75.88, 22.72] } },
  items: [{ itemId: 'i1', name: 'Paneer Tikka', price: 198, quantity: 2, addons: [] }],
  pricing: { subtotal: 396, deliveryFee: 20, total: 416, discount: 0, tax: 0 },
  payment: { method: 'cash', status: 'cod_pending' },
  deliveryAddress: { label: 'Home', street: '12 Lane', city: 'Indore', location: { coordinates: [75.883, 22.724] } },
  cancellation: { allowed: true },
  createdAt: '2026-11-03T10:00:00Z',
};
const rideRaw = {
  id: 'rd1',
  request_id: 'TX000001',
  liveStatus: 'accepted',
  fare: 72,
  paymentMethod: 'cash',
  pickupAddress: 'Palasia',
  dropAddress: 'Rajwada',
  pickupLocation: { coordinates: [75.883, 22.724] },
  dropLocation: { coordinates: [75.857, 22.719] },
  otp: '4821',
  driver: { name: 'Suresh Patel', phone: '8000000103', vehicleNumber: 'MP09TX1003' },
  createdAt: '2026-11-03T10:05:00Z',
};

/** Seeds a cart line and one order of each kind so the detail screens have data. */
function Seed({ children }) {
  const { add } = useCart();
  const { addOrder, placeOrder } = useOrders();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    add({ id: 'i1||', itemId: 'i1', name: 'Paneer Tikka', price: 198, source: 'food', vertical: 'food', shop: 'Spice Route Kitchen', storeId: 'r1' });
    addOrder(mapOrder(foodRaw, 'food'));
    addOrder(mapOrder({ ...foodRaw, _id: 'o2', orderStatus: 'delivered' }, 'qc'));
    addOrder(mapRide(rideRaw));
    placeOrder({
      type: 'service',
      title: 'Svc',
      items: [{ id: 'x', name: 'Thing', price: 100, qty: 1 }],
      bill: estimateBill(100, null),
      payment: 'cod',
      paid: false,
      address: null,
      extra: { date: '1 Jan', slot: '9' },
    });
    setReady(true);
  }, [add, addOrder, placeOrder]);
  return ready ? children : null;
}

const render = async (Screen, params) => {
  let tree;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 360, height: 800 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
        }}
      >
        <DialogProvider>
          <ToastProvider>
            <NavigationContainer>
              <AuthProvider initialUser={{ id: 'u1', name: 'Test User', phone: '9876500011', referralCode: 'ABC12345' }}>
                <CartProvider>
                  <AddressProvider>
                    <WalletProvider>
                      <OrdersProvider>
                        <Seed>
                          <Stack.Navigator screenOptions={{ headerShown: false }}>
                            <Stack.Screen name="Test" component={Screen} initialParams={params} />
                          </Stack.Navigator>
                        </Seed>
                      </OrdersProvider>
                    </WalletProvider>
                  </AddressProvider>
                </CartProvider>
              </AuthProvider>
            </NavigationContainer>
          </ToastProvider>
        </DialogProvider>
      </SafeAreaProvider>,
    );
  });
  return tree;
};

jest.setTimeout(30000);
describe('screens render without crashing (no server: every request fails or returns nothing)', () => {
  const cases = [
    ['Home', HomeScreen],
    ['Food', FoodScreen],
    ['Restaurant', RestaurantScreen, { id: 'r1' }],
    ['Grocery', GroceryScreen],
    ['Checkout', CheckoutScreen],
    ['Coupons (checkout)', CouponsScreen, { subtotal: 300 }],
    ['Coupons (browse)', CouponsScreen],
    ['Addresses', AddressesScreen, { select: true }],
    ['AddAddress', AddAddressScreen],
    ['ServiceBooking', ServiceBookingScreen, { id: '64b000000000000000000001', qty: 1 }],
    ['ServiceBookingReview', ServiceBookingReviewScreen, { service: { id: '64b000000000000000000001', name: 'AC service', categoryName: 'AC repair', image: '', price: 499, durationMinutes: 60 }, qty: 2, address: { label: 'Home', text: '12 MG Road, Indore', lat: 22.7, lng: 75.8 }, slot: { start: '2026-12-01T07:30:00.000Z', end: '2026-12-01T09:30:00.000Z' } }],
    ['ServiceBookingReview (nothing passed)', ServiceBookingReviewScreen, {}],
    ['ServiceBookingStatus', ServiceBookingStatusScreen, { id: '64b000000000000000000002' }],
    ['ServiceBookings', ServiceBookingsScreen],
    ['Notifications', NotificationsScreen],
    ['Help', HelpScreen],
    ['EditProfile', EditProfileScreen],
    ['AddMoney', AddMoneyScreen],
    ['Refer', ReferScreen],
    ['Taxi', TaxiScreen],
    ['Parcel', ParcelScreen],
    ['Outstation', OutstationScreen],
    ['Rental', RentalScreen],
    ['RentalBook (no vehicle)', RentalBookScreen],
    ['RentalBook', RentalBookScreen, { vehicle: { id: 'v1', name: 'Activa', vehicleCategory: 'scooter', capacity: 2, pricing: [{ id: 'p1', label: '4 hours', durationHours: 4, price: 400, includedKm: 40, extraHourPrice: 100, extraKmPrice: 5 }], stores: [{ id: 's1', name: 'Vijay Nagar store', address: 'Indore' }], advancePayment: { enabled: true, paymentMode: 'percentage', amount: 20 } } }],
    ['RentalTrip', RentalTripScreen, { id: 'r1' }],
    ['RentalQuote', RentalQuoteScreen],
    ['TaxiTickets', TaxiTicketsScreen],
    ['TaxiNewTicket', TaxiNewTicketScreen, { rideId: 'r1', rideTitle: 'Ride to Vijay Nagar' }],
    ['TaxiTicket', TaxiTicketScreen, { code: 'TXT-000001' }],
    ['ServiceTickets', ServiceTicketsScreen],
    ['ServiceNewTicket', ServiceNewTicketScreen, { bookingId: 'b1', bookingNumber: 'SV261125EDB455', serviceName: 'AC Repair' }],
    ['ServiceTicket', ServiceTicketScreen, { id: 't1' }],
    ['Store99 (a full screen now, not a tab)', Store99Screen],
    ['Services', ServicesScreen],
    ['ServiceDetail', ServiceDetailScreen, { id: '64b000000000000000000001' }],
    ['Cart', CartScreen],
    ['Orders tab', OrdersScreen],
    ['Wallet tab', WalletScreen],
    ['Profile tab', ProfileScreen],
    ['Login', LoginScreen],
    ['Signup', SignupScreen],
  ];
  test.each(cases.map(([n, S, p]) => [n, S, p ?? {}]))('%s', async (_n, Screen, params) => {
    const tree = await render(Screen, params);
    expect(tree.toJSON()).toBeTruthy();
    await ReactTestRenderer.act(async () => tree.unmount());
  });
  test.each(['food', 'grocery', 'ride', 'service'])('tracking + detail for %s order', async type => {
    // ids come from the seeded orders, so look the first order of this type up inside the screen
    function Pick({ route }) {
      const { orders } = useOrders();
      const o = orders.find(x => x.type === type);
      const Screen = route.params.detail ? OrderDetailScreen : OrderTrackingScreen;
      return <Screen route={{ params: { id: o.id, type } }} />;
    }
    for (const detail of [false, true]) {
      const tree = await render(Pick, { detail });
      expect(tree.toJSON()).toBeTruthy();
      await ReactTestRenderer.act(async () => tree.unmount());
    }
  });
  test('success screen', async () => {
    function Pick() {
      const { orders } = useOrders();
      return <OrderSuccessScreen route={{ params: { id: orders[0].id, type: orders[0].type } }} />;
    }
    const tree = await render(Pick);
    expect(tree.toJSON()).toBeTruthy();
    await ReactTestRenderer.act(async () => tree.unmount());
  });
  test('Bookings tab shows ride bookings for taxi and service bookings for services', async () => {
    const textsOf = tree => {
      const out = [];
      const walk = n => {
        if (n == null) return;
        if (typeof n === 'string' || typeof n === 'number') { out.push(String(n)); return; }
        if (Array.isArray(n)) { n.forEach(walk); return; }
        if (n.children) n.children.forEach(walk);
      };
      walk(tree.toJSON());
      return out.join(' ');
    };

    setActiveService('taxi');
    const rideTree = await render(BookingsScreen);
    const rideText = textsOf(rideTree);
    expect(rideText).toContain('Palasia');
    expect(rideText).toContain('Driver assigned');
    await ReactTestRenderer.act(async () => rideTree.unmount());

    setActiveService('services');
    const svcTree = await render(BookingsScreen);
    const svcText = textsOf(svcTree);
    expect(svcText).toContain('Bookings');
    expect(svcText).toContain('Active');
    expect(svcText).toContain('Past');
    await ReactTestRenderer.act(async () => svcTree.unmount());

    setActiveService('food');
  });
});

describe('order mapping', () => {
  test('a food order in the kitchen is at "Preparing" and can be cancelled', () => {
    const o = mapOrder(foodRaw, 'food');
    expect(o.type).toBe('food');
    expect(o.stage).toBe(2);
    expect(o.status).toBe('active');
    expect(o.title).toBe('Spice Route Kitchen');
    expect(o.code).toBe('FOD-1');
    expect(o.bill.total).toBe(416);
    expect(o.payment).toBe('cod');
    expect(o.items[0]).toMatchObject({ itemId: 'i1', qty: 2 });
  });
  test('delivered and cancelled orders are finished', () => {
    expect(mapOrder({ ...foodRaw, orderStatus: 'delivered' }, 'qc')).toMatchObject({ type: 'grocery', status: 'completed', stage: 3 });
    expect(mapOrder({ ...foodRaw, orderStatus: 'cancelled_by_user' }, 'food').status).toBe('cancelled');
  });
  test('a ride shows the driver and the trip OTP once a driver accepted', () => {
    const r = mapRide(rideRaw);
    expect(r).toMatchObject({ type: 'ride', stage: 1, status: 'active', otp: '4821', bill: { total: 72 } });
    expect(r.partner.name).toBe('Suresh Patel');
    expect(mapRide({ ...rideRaw, liveStatus: 'completed' }).status).toBe('completed');
    expect(mapRide({ ...rideRaw, liveStatus: 'cancelled' }).cancellation.allowed).toBe(false);
  });
  test('a parcel is a ride with the parcel, its two codes and its title', () => {
    const r = mapRide({
      ...rideRaw,
      serviceType: 'parcel',
      deliveryOtp: '7351',
      parcel: { senderName: 'Asha', senderMobile: '9811111111', receiverName: 'Ravi', receiverMobile: '9822222222', category: 'Documents', weight: 'Up to 2 kg', payer: 'receiver' },
    });
    expect(r).toMatchObject({ type: 'ride', isParcel: true, otp: '4821', deliveryOtp: '7351', title: 'Parcel to Rajwada' });
    expect(r.parcel.receiverName).toBe('Ravi');
    // a plain ride is not a parcel
    expect(mapRide(rideRaw)).toMatchObject({ isParcel: false, parcel: null, deliveryOtp: '' });
  });
  test('an outstation trip is a ride with its trip type, days, passengers and its title', () => {
    const r = mapRide({
      ...rideRaw,
      serviceType: 'outstation',
      dropAddress: 'Bhopal, Madhya Pradesh',
      outstation: { tripType: 'round_trip', days: 2, passengers: 3, returnAt: '2026-01-07T10:00:00Z', fromAddress: 'Indore', toAddress: 'Bhopal' }
    });
    expect(r).toMatchObject({ type: 'ride', isOutstation: true, isParcel: false, title: 'Outstation to Bhopal' });
    expect(r.outstation).toMatchObject({ tripType: 'round_trip', days: 2, passengers: 3 });
    expect(r.outstation.returnAt).toBe(Date.parse('2026-01-07T10:00:00Z'));
    // a plain ride is not an outstation trip
    expect(mapRide(rideRaw)).toMatchObject({ isOutstation: false, outstation: null });
  });
  test('the cart estimate is just the item total until the server prices it', () => {
    expect(estimateBill(250, { code: 'X' })).toMatchObject({ subtotal: 250, total: 250, estimate: true, coupon: 'X' });
  });
});
