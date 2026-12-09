export const rupees = n => `₹${(Math.round((Number(n) || 0) * 100) / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
export const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const timeLabel = d => {
  const t = new Date(d); if (Number.isNaN(t.getTime())) return '';
  let h = t.getHours(); const m = String(t.getMinutes()).padStart(2, '0'); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
  return `${h}:${m} ${ap}`;
};
export const dateLabel = d => {
  const t = new Date(d); if (Number.isNaN(t.getTime())) return '';
  const now = new Date(); const same = (a, b) => a.toDateString() === b.toDateString();
  if (same(t, now)) return 'Today'; if (same(t, new Date(now.getTime() - 86400000))) return 'Yesterday';
  return `${t.getDate()} ${MONTHS[t.getMonth()]}${t.getFullYear() !== now.getFullYear() ? ` ${t.getFullYear()}` : ''}`;
};
export const dateTimeLabel = d => (d ? `${dateLabel(d)}, ${timeLabel(d)}` : '');
export const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
export const initials = name => String(name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]?.toUpperCase()).join('') || '?';
export const maskAccount = n => { const s = String(n || ''); return s.length > 4 ? `•••• ${s.slice(-4)}` : s; };
/** Minutes as people say them: 45 min, 2 h, 7 h 36 min. */
export const durationLabel = minutes => {
  const m = Math.max(1, Math.round(Number(minutes) || 0));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
};
