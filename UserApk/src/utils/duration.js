/** Minutes as people say them: 45 min, 2 h, 7 h 36 min (a 190 km outstation trip is not "456 min"). */
export const durationLabel = minutes => {
  const m = Math.max(1, Math.round(Number(minutes) || 0));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
};
