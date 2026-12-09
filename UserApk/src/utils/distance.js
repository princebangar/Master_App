/**
 * A distance for people: "40 m" under a kilometre, "1.4 km" above. The server sends kilometres (to the nearest 10 m);
 * something we cannot measure (null, NaN, negative) is shown as nothing, never as "0 km".
 */
export function formatDistance(km) {
  const n = Number(km);
  if (km === null || km === undefined || !Number.isFinite(n) || n < 0) return '';
  if (n < 0.05) return 'Under 50 m';
  if (n < 1) return `${Math.max(50, Math.round(n * 100) * 10)} m`;
  return `${Math.round(n * 10) / 10} km`;
}
