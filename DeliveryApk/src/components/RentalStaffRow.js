import React, { useEffect, useState } from 'react';
import { Car } from 'lucide-react-native';
import { fetchStaffMe } from '../api/rentalStaff';
import Row from './Row';

/** "Rental store" in the profile, only for a partner whose phone number a rental store lists as staff. Shows nothing otherwise. */
export default function RentalStaffRow({ navigation, divider = true }) {
  const [me, setMe] = useState(null);
  useEffect(() => { let live = true; fetchStaffMe().then(m => { if (live) setMe(m); }); return () => { live = false; }; }, []);
  if (!me?.isStaff) return null;
  return <Row icon={Car} title="Rental store" subtitle={`Bookings, hand over and returns · ${me.stores[0]?.name || ''}`} onPress={() => navigation.navigate('RentalStore')} divider={divider} />;
}
