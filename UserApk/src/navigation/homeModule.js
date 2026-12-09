import { useSyncExternalStore } from 'react';

/**
 * Which module tab (Food / Rides / Dailyneeds / Services) is open on Home, kept OUTSIDE React state.
 * It used to be useState in HomeScreen, so every top-bar tap re-rendered the whole ~1900 line screen (about 60-110 ms on the test phone).
 * Now only the small parts that read it re-render: the two tab slots that change, the header and the cart bar.
 *   key    the open module
 *   hero   the hero header is on screen (not scrolled away)
 *   warm   modules that are drawn (open once, or warmed up in the background)
 *   ready  modules whose data has arrived (they may be frozen while hidden)
 */
const initial = () => ({ key: 'Food', hero: true, warm: { Food: true }, ready: {} });
let state = initial();
const listeners = new Set();

const set = next => {
  state = next;
  listeners.forEach(l => l());
};
const subscribe = l => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Open a module in ONE update: the key, whether the hero shows and that the page is drawn. */
export const getHomeModuleKey = () => state.key;
export const selectModule = (key, hero) => {
  if (state.key === key && state.hero === hero && state.warm[key]) return;
  set({ ...state, key, hero, warm: state.warm[key] ? state.warm : { ...state.warm, [key]: true } });
};
export const setHeroVisible = hero => {
  if (state.hero !== !!hero) set({ ...state, hero: !!hero });
};
export const warmModule = key => {
  if (!state.warm[key]) set({ ...state, warm: { ...state.warm, [key]: true } });
};
export const setModuleReady = (key, ready) => {
  if (!!state.ready[key] !== !!ready) set({ ...state, ready: { ...state.ready, [key]: !!ready } });
};
/** `fn` once the module's data has arrived (at once if it already has). Returns the way to stop waiting. */
export const whenModuleReady = (key, fn) => {
  if (state.ready[key]) {
    fn();
    return () => {};
  }
  const l = () => {
    if (!state.ready[key]) return;
    listeners.delete(l);
    fn();
  };
  listeners.add(l);
  return () => listeners.delete(l);
};
export const resetHomeModule = () => {
  state = initial();
};

/** Read one value (a primitive) from the store; the component re-renders only when THAT value changes. */
export const useHomeModule = select => useSyncExternalStore(subscribe, () => select(state), () => select(state));
