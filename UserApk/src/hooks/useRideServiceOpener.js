import { useCallback } from 'react';
import { useNavigation } from '@react-navigation/native';
import { useToast } from '../components/Kit';

/**
 * What tapping one of the Rides services does (the four tiles, the Popular cards, a Rides banner, the All services screen):
 * Bike Taxi opens the booking with the bike ride type chosen; Parcel, Outstation and Rental have their own screens.
 * `rideTypes` is the list of ride types from the server (to find the bike).
 */
export function useRideServiceOpener(rideTypes) {
  const nav = useNavigation();
  const toast = useToast();
  return useCallback(
    key => {
      if (key === 'parcel') return nav.navigate('Parcel');
      if (key === 'outstation') return nav.navigate('Outstation');
      if (key === 'rental') return nav.navigate('Rental');
      if (key === 'bikeTaxi') {
        // the ride type that is a bike (the admin names and prices it); without one, the booking opens with its own choice
        const bike = (rideTypes || []).find(r => String(r.icon || '').toLowerCase().includes('bike') || /bike/i.test(r.name));
        return nav.navigate('Taxi', bike ? { vehicleId: bike.id } : undefined);
      }
      return toast.show('This is coming soon. We will tell you when it is ready.');
    },
    [nav, rideTypes, toast],
  );
}
