/** Decode a Google encoded polyline into [[lat, lng], ...]. Returns [] for empty or broken input. */
export function decodePolyline(str) {
  const out = [];
  if (!str || typeof str !== 'string') return out;
  let i = 0; let lat = 0; let lng = 0;
  try {
    while (i < str.length) {
      let shift = 0; let result = 0; let b;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20 && i < str.length + 1);
      lat += result & 1 ? ~(result >> 1) : result >> 1;
      shift = 0; result = 0;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20 && i < str.length + 1);
      lng += result & 1 ? ~(result >> 1) : result >> 1;
      out.push([lat / 1e5, lng / 1e5]);
    }
  } catch { return []; }
  return out;
}
