import { useTheme } from './ThemeContext';

/**
 * Google's "Silver" map style. On Android the map follows the phone's night mode, so a phone in dark mode showed a dark map
 * under a light app. The light app gets this style; the dark app keeps the map's own dark look.
 * (Map data colours, not UI colours: they are not theme tokens.)
 */
/** A route on any map is always a black line with a white edge, in light and dark mode alike (the edge keeps it readable on the dark map). */
export const ROUTE_LINE = '#000000';
export const ROUTE_EDGE = '#FFFFFF';

export const LIGHT_MAP_STYLE = [
  { elementType: 'geometry', stylers: [{ color: '#f5f5f5' }] },
  { elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#616161' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#f5f5f5' }] },
  { featureType: 'administrative.land_parcel', elementType: 'labels.text.fill', stylers: [{ color: '#bdbdbd' }] },
  { featureType: 'landscape', elementType: 'geometry.fill', stylers: [{ color: '#f5f5f5' }] },
  { featureType: 'landscape.man_made', elementType: 'geometry.fill', stylers: [{ color: '#f5f5f5' }] },
  { featureType: 'landscape.natural', elementType: 'geometry.fill', stylers: [{ color: '#f5f5f5' }] },
  { featureType: 'landscape.natural.landcover', elementType: 'geometry.fill', stylers: [{ color: '#f5f5f5' }] },
  { featureType: 'landscape.natural.terrain', elementType: 'geometry.fill', stylers: [{ color: '#f5f5f5' }] },
  { featureType: 'administrative', elementType: 'geometry.fill', stylers: [{ color: '#f5f5f5' }] },
  { featureType: 'poi.business', elementType: 'geometry.fill', stylers: [{ color: '#f5f5f5' }] },
  { featureType: 'poi.attraction', elementType: 'geometry.fill', stylers: [{ color: '#f5f5f5' }] },
  { featureType: 'poi.government', elementType: 'geometry.fill', stylers: [{ color: '#f5f5f5' }] },
  { featureType: 'poi.medical', elementType: 'geometry.fill', stylers: [{ color: '#f5f5f5' }] },
  { featureType: 'poi.place_of_worship', elementType: 'geometry.fill', stylers: [{ color: '#f5f5f5' }] },
  { featureType: 'poi.school', elementType: 'geometry.fill', stylers: [{ color: '#f5f5f5' }] },
  { featureType: 'poi.sports_complex', elementType: 'geometry.fill', stylers: [{ color: '#f5f5f5' }] },
  { featureType: 'transit.station', elementType: 'geometry.fill', stylers: [{ color: '#f5f5f5' }] },
  { featureType: 'poi', elementType: 'labels.text.fill', stylers: [{ color: '#757575' }] },
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: '#e5f1e3' }] },
  { featureType: 'poi.park', elementType: 'labels.text.fill', stylers: [{ color: '#9e9e9e' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#ffffff' }] },
  { featureType: 'road.arterial', elementType: 'labels.text.fill', stylers: [{ color: '#757575' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#fbe9b7' }] },
  { featureType: 'road.highway', elementType: 'labels.text.fill', stylers: [{ color: '#616161' }] },
  { featureType: 'road.local', elementType: 'labels.text.fill', stylers: [{ color: '#9e9e9e' }] },
  { featureType: 'transit.line', elementType: 'geometry', stylers: [{ color: '#e5e5e5' }] },
  { featureType: 'transit.station', elementType: 'geometry', stylers: [{ color: '#eeeeee' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#c9e3f6' }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#9e9e9e' }] },
];

/** The style to give a MapView so it matches the app's light/dark mode. */
export const useMapStyle = () => {
  const { isDark } = useTheme();
  return isDark ? undefined : LIGHT_MAP_STYLE;
};
