import { useEffect, useState } from 'react';
import { useIsFocused } from '@react-navigation/native';
import { nearbyDrivers, rideRoute } from '../api/taxi';

const same = (a, b) => !!a && !!b && Math.abs(a.lat - b.lat) < 1e-5 && Math.abs(a.lng - b.lng) < 1e-5;

/**
 * What the map of a live ride draws besides the pins: the road, and the cars around.
 *   road   pickup to drop through the stops; once a driver has accepted, the driver's road to the pickup instead
 *   cars   while the ride is still being offered (searching), the cars of its type near the pickup, refreshed every 5 s
 * `driver` is the driver's latest position ({ lat, lng }) when known. Nothing is drawn if the server has no road or no car.
 */
export function useRideMap(o, driver) {
  const live = !!o && o.type === 'ride' && o.status === 'active' && !o.scheduled && !o.isParcel;
  const focused = useIsFocused();
  const [road, setRoad] = useState({ key: '', polyline: '' });
  const [cars, setCars] = useState([]);

  const toPickup = live && o.stage >= 1 && o.stage <= 2 && driver && o.pickupLocation;
  const from = toPickup ? driver : live ? o.pickupLocation : null;
  const to = toPickup ? o.pickupLocation : live ? o.dropLocation : null;
  // the stops belong to the trip itself, not to the driver's way to the pickup
  const stops = toPickup ? [] : (o?.extra?.stops || []).filter(p => Number.isFinite(p?.lat) && Number.isFinite(p?.lng));
  const key = from && to ? [from, ...stops, to].map(p => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join('>') : '';

  useEffect(() => {
    // a round trip through a stop starts and ends at one place and still has a road
    if (!key || !focused || (same(from, to) && !stops.length)) return undefined;
    let alive = true;
    const pull = () =>
      rideRoute({ pickup: from, drop: to, stops })
        .then(r => alive && setRoad({ key, polyline: r?.polyline || '' }))
        .catch(() => {});
    pull();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, focused]);

  const searching = live && o.stage === 0;
  const pickupKey = o?.pickupLocation ? `${o.pickupLocation.lat},${o.pickupLocation.lng}` : '';
  useEffect(() => {
    if (!searching || !focused || !pickupKey) {
      setCars([]);
      return undefined;
    }
    let alive = true;
    const pull = () =>
      nearbyDrivers(o.pickupLocation, o.vehicleTypeId || undefined)
        .then(d => alive && setCars(d.drivers || []))
        .catch(() => {});
    pull();
    const t = setInterval(pull, 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searching, focused, pickupKey, o?.vehicleTypeId]);

  return { polyline: road.key === key ? road.polyline : '', cars };
}
