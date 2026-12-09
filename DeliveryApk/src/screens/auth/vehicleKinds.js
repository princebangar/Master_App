import { serviceOn } from '../../utils/features';

/**
 * The first question of signing in: which vehicle? The answer decides the work offered and which sign-up follows.
 * `services` are the work choices (keys of SERVICE_OPTIONS; `labels` renames one for this vehicle), `start` is ticked at first.
 * Food / QC exist only for two-wheelers; every other vehicle goes to the taxi / parcel sign-up.
 * `taxiIcon` picks this vehicle's entries from the city's taxi vehicle types (their `icon_types`).
 */
const iconOf = v => String(v?.icon_types || v?.icon_type || '').toLowerCase();
const isBike = v => /bike|scooter/.test(iconOf(v));
const isAuto = v => /auto|rickshaw/.test(iconOf(v));
const isTruck = v => /truck|tempo|lcv|mcv|hcv/.test(iconOf(v));

export const VEHICLE_KINDS = [
  { key: 'bike', label: 'Bike / Scooter', hint: 'Food, grocery, bike taxi and parcel', services: ['food', 'qc', 'rides', 'parcel'], start: ['food', 'qc'], labels: { rides: 'Bike Taxi' }, taxiIcon: isBike },
  { key: 'auto', label: 'Auto / E-rickshaw', hint: 'Rides and parcel', services: ['rides', 'parcel'], start: ['rides'], labels: {}, taxiIcon: isAuto },
  { key: 'cab', label: 'Cab / Car', hint: 'City rides and outstation trips', services: ['rides', 'outstation'], start: ['rides'], labels: {}, taxiIcon: v => !isBike(v) && !isAuto(v) && !isTruck(v) },
  { key: 'truck', label: 'Tempo / Mini Truck', hint: 'Parcel and goods', services: ['parcel'], start: ['parcel'], labels: {}, taxiIcon: isTruck },
];

/**
 * The vehicles on offer with only the work whose module is on (Master > Feature flags); a vehicle left with no work is not offered.
 * Read fresh each time: the flags can change while the app is open.
 */
export const availableKinds = () =>
  VEHICLE_KINDS.map(k => {
    const services = k.services.filter(serviceOn);
    const start = k.start.filter(serviceOn);
    return { ...k, services, start: start.length ? start : services.slice(0, 1) };
  }).filter(k => k.services.length);

export const kindByKey = key => {
  const kinds = availableKinds();
  return kinds.find(k => k.key === key) || kinds[0] || VEHICLE_KINDS[0];
};
