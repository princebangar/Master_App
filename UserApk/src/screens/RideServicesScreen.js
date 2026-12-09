import React from 'react';
import { View, Text, ScrollView, StyleSheet, Image } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import LinearGradient from 'react-native-linear-gradient';
import { Car } from 'lucide-react-native';
import { radius, useTheme, useThemedStyles } from '../theme';
import { ScreenHeader } from '../components/Common';
import Press from '../components/Pressable';
import { EmptyState } from '../components/Kit';
import { useAsync } from '../hooks/useAsync';
import { useRideServiceOpener } from '../hooks/useRideServiceOpener';
import { useAddresses } from '../navigation/AddressContext';
import { useAppConfig } from '../navigation/AppConfigContext';
import { listVehicleTypes } from '../api/taxi';
import RIDE_ART from '../assets/rides';

const DEFAULT_POINT = { lat: 22.7196, lng: 75.8577 };
const INK = '#14213D';

// The pictures and colours belong to each service, so they stay the same in light and dark mode (the words on the cards use INK).
const SERVICES = [
  { key: 'bikeTaxi', title: 'Bike Taxi', desc: 'Quick, affordable rides for one.', art: 'bikeBig', colors: ['#FFF4E5', '#FFE1BC'], edge: '#FFD6A0', accent: '#E8590C' },
  { key: 'parcel', title: 'Parcel', desc: 'Send documents and gifts across the city.', art: 'parcelBig', colors: ['#EEF4FF', '#D9E6FF'], edge: '#C6D8FF', accent: '#1D4ED8' },
  { key: 'outstation', title: 'Outstation', desc: 'Trips to other cities, one way or round trip.', art: 'carBanner', colors: ['#E9F8EC', '#D2F0DA'], edge: '#BCE6C8', accent: '#168C5A' },
  { key: 'rental', title: 'Rental', desc: 'Rent a self-drive vehicle for as long as you need.', art: 'carBanner', colors: ['#F1EDFF', '#DFD8FB'], edge: '#D0C7F6', accent: '#5B3FD0' },
];

/** All the ride services as a grid, two to a row. Which ones show is the admin's choice (Platform settings > Customer app > Rides services). */
export function RideServicesScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { selected } = useAddresses();
  const { rideServices } = useAppConfig();
  // the same cached request the Rides tab makes: it tells which ride type is the bike
  const vehicles = useAsync('taxi:vehicles:home', () => listVehicleTypes(selected?.lat ?? DEFAULT_POINT.lat, selected?.lng ?? DEFAULT_POINT.lng));
  const open = useRideServiceOpener(vehicles.data);
  const on = SERVICES.filter(c => rideServices?.[c.key] !== false);
  const rows = [];
  for (let i = 0; i < on.length; i += 2) rows.push(on.slice(i, i + 2));
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title="All services" />
      {on.length === 0 ? (
        <EmptyState icon={Car} title="No services right now" body="Please check again in a little while." />
      ) : (
        <ScrollView contentContainerStyle={[s.body, { paddingBottom: insets.bottom + 24 }]} showsVerticalScrollIndicator={false}>
          <Text style={s.lead}>Choose how you want to travel</Text>
          {rows.map((row, i) => (
            <View key={i} style={s.row}>
              {row.map(c => (
                <Press key={c.key} feel onPress={() => open(c.key)} accessibilityRole="button" accessibilityLabel={c.soon ? `${c.title}. Coming soon` : `${c.title}. Book now`} style={s.cell}>
                  <LinearGradient colors={c.colors} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[s.card, { borderColor: c.edge }]}>
                    <View style={s.art}>
                      <View style={s.disc} />
                      <Image source={RIDE_ART[c.art]} resizeMode="contain" style={s.img} />
                    </View>
                    <Text style={s.title}>{c.title}</Text>
                    <Text style={s.desc} numberOfLines={3}>{c.desc}</Text>
                    {c.soon ? (
                      <View style={[s.btn, s.btnSoon]}>
                        <Text style={s.btnSoonText}>Coming soon</Text>
                      </View>
                    ) : (
                      <View style={[s.btn, { backgroundColor: c.accent }]}>
                        <Text style={s.btnText}>Book now</Text>
                      </View>
                    )}
                  </LinearGradient>
                </Press>
              ))}
              {row.length === 1 ? <View style={s.cell} /> : null}
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    body: { paddingHorizontal: 16, paddingTop: 4, gap: 12 },
    lead: { fontSize: 14, color: colors.textSecondary, marginBottom: 4 },
    row: { flexDirection: 'row', gap: 12 },
    cell: { flex: 1 },
    card: { flex: 1, borderRadius: radius.lg, borderWidth: 1, padding: 14, minHeight: 226, shadowColor: INK, shadowOpacity: 0.08, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 2 },
    art: { height: 96, alignItems: 'center', justifyContent: 'center', marginBottom: 10 },
    disc: { position: 'absolute', width: 92, height: 92, borderRadius: 46, backgroundColor: 'rgba(255,255,255,0.55)' },
    img: { width: '100%', height: 88 },
    title: { fontSize: 17, fontWeight: '800', color: INK },
    desc: { fontSize: 12, color: INK, opacity: 0.72, lineHeight: 17, marginTop: 4, flex: 1 },
    btn: { alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center', height: 38, borderRadius: radius.pill, marginTop: 12 },
    btnText: { fontSize: 13, fontWeight: '700', color: '#FFFFFF' },
    btnSoon: { backgroundColor: 'rgba(20,33,61,0.08)' },
    btnSoonText: { fontSize: 13, fontWeight: '700', color: INK, opacity: 0.6 },
  });

export default RideServicesScreen;
