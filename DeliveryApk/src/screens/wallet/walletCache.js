// Tiny shared flag so a successful withdrawal makes the Wallet tab reload on its next focus (even inside the 30 second window).
let staleAt = 0;
export const markWalletStale = () => { staleAt = Date.now(); };
export const walletStaleSince = () => staleAt;
export const FRESH_MS = 30000;
export const VLABEL = { food: 'Food', qc: 'QC' };
export const isOffline = e => e && e.status === 0;
export const newKey = () => `wd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
