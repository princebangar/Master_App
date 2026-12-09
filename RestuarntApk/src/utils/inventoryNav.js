import { useSyncExternalStore } from 'react';

/**
 * Which category and tab are open inside Inventory. The top bar (Header) lives outside the Inventory screen,
 * so the two share this tiny store: the bar dynamically shows the category's name, 'Inventory', or 'Add-ons',
 * and its back arrow navigates between categories, items, and home.
 */
let state = { category: null, tab: 'categories' }; // category: { id, name } or null, tab: 'categories' | 'items' | 'addons'
const subs = new Set();
const set = next => { state = { ...state, ...next }; subs.forEach(fn => fn()); };

export const inventoryNav = {
  get: () => state,
  open: category => set({ category, tab: 'items' }),
  close: () => set({ category: null }),
  setTab: tab => set({ tab, ...(tab === 'categories' ? { category: null } : {}) }),
};

export const useInventoryNav = () => useSyncExternalStore(
  cb => { subs.add(cb); return () => subs.delete(cb); },
  () => state,
);
