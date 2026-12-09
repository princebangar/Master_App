/**
 * The picture of each ride type, for a ride type the admin has not uploaded a picture for. Bike, auto, car and premium are the side-view
 * illustrations the server seeds; the rest are drawn from above (`top: true`, turned sideways in a list). Keyed by the server's `icon_types`;
 * `vehicleArt(icon)` returns { src, top } or null.
 */
const ART = {
  car: { src: require('./car.png') },
  bike: { src: require('./bike.png') },
  auto: { src: require('./auto.png') },
  premium: { src: require('./premium.png') },
  truck: { src: require('./truck.png'), top: true },
  ehcb: { src: require('./ehcb.png'), top: true },
  hcv: { src: require('./hcv.png'), top: true },
  lcv: { src: require('./lcv.png'), top: true },
  mcv: { src: require('./mcv.png'), top: true },
  luxary: { src: require('./luxary.png'), top: true },
  suv: { src: require('./suv.png'), top: true },
};
const ALIAS = { motor_bike: 'bike', motorbike: 'bike', 'mini truck': 'truck', mini_truck: 'truck', pooling_truck: 'truck', loader: 'truck', luxury: 'luxary' };

export const vehicleArt = icon => {
  const k = String(icon || '').trim().toLowerCase();
  return ART[ALIAS[k] || k] || null;
};
