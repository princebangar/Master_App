import { useTheme } from '../theme';

const channels = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
/** The colour half-way between two #RRGGBB colours. */
export const mixHex = (a, b) => {
  const [ca, cb] = [channels(a), channels(b)];
  return `#${ca.map((c, i) => Math.round((c + cb[i]) / 2).toString(16).padStart(2, '0')).join('')}`;
};

/**
 * The two colours of the top bar's gradient: the partner's choice in Explore > Manage, else the admin's colours from
 * Master settings, else navy. Tab bar, hero cards and the promo banner reuse them so the whole app stays one look.
 */
export const useHeaderGradient = () => useTheme().headerGradient;
