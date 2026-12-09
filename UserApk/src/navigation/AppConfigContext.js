import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AppState, Image } from 'react-native';
import { publicApi } from '../api/client';
import { loadPref, savePref } from '../utils/storage';

/**
 * What the admin switches on or off for the customer apps (GET /v1/app-config, no sign-in needed).
 *   walletEnabled  false: the app has no wallet at all (no screen, balance, add money, pay-from-wallet, cashback)
 *   auth           { loginImage, signupImage, verifyImage, primaryColor, buttonFrom, buttonTo }: the log in / sign up look ('' = the app's built-in look)
 *   legal          { terms, privacy }: which policy pages the admin has written (the checkbox on log in / sign up opens them)
 *   footer         { enabled, brand, food, dailyneeds }: the closing line at the end of the Food and Dailyneeds home pages
 *   rideServices   { bikeTaxi, parcel, outstation, rental }: which of the four tiles at the top of the Rides tab are shown
 *   heroImages     { food, rides, dailyneeds }: the picture behind the top of each home tab ('' = none set: the home shows a colour gradient)
 *   features       { food, taxi, qc, services }: which whole modules this platform offers (Master > Feature flags). A module that is off is
 *                  gone: no tab, no orders, no saved items from it; its API answers 404. All off: the app shows "service not available".
 * The last answer is kept on the phone so a start without internet shows the same app as before. Until the very first answer ever
 * arrives the wallet stays hidden: showing a wallet the admin may have switched off is the worse mistake.
 */
const KEY = 'pref.appConfig';
// the home backdrops are asked for 800 px wide (the screen is 720): decoding the 2000 px original froze the tab switch for about a second
const sized = u => (typeof u === 'string' && u.includes('/api/v1/files/public/') && !u.includes('?') ? `${u}?w=800` : u || '');
const EMPTY_AUTH = { loginImage: '', signupImage: '', verifyImage: '', primaryColor: '', buttonFrom: '', buttonTo: '' };
const EMPTY_FOOTER = { enabled: true, brand: 'aodo', food: 'Great food, delivered to your door.', dailyneeds: 'Fresh essentials, delivered to your doorstep.', rides: 'Safe rides, wherever you are going.' };
const EMPTY_GROCERY = { searchHint: 'Search for products...', listHeading: 'Popular Products' };
const EMPTY_RIDE_SERVICES = { bikeTaxi: true, parcel: true, outstation: true, rental: true };
const EMPTY_ENABLED = { food: true, rides: true, dailyneeds: true, services: true };
const ALL_FEATURES = { food: true, taxi: true, qc: true, services: true };
const toFeatures = f => ({ food: f?.food !== false, taxi: f?.taxi !== false, qc: f?.qc !== false, services: f?.services !== false });
// The last known flags, for code outside React (the order and saved-item loaders): a module that is off is not asked for.
let liveFeatures = ALL_FEATURES;
/** Is this module on? key: food | taxi | qc | services */
export const featureOn = key => liveFeatures[key] !== false;
const DEFAULTS = { features: ALL_FEATURES, enabledServices: EMPTY_ENABLED, rideServices: EMPTY_RIDE_SERVICES, grocery: EMPTY_GROCERY, walletEnabled: false, heroImages: { food: '', rides: '', dailyneeds: '' }, auth: EMPTY_AUTH, legal: { terms: false, privacy: false }, footer: EMPTY_FOOTER };

const Ctx = createContext({ ...DEFAULTS, loaded: false, refresh: async () => {} });

export function AppConfigProvider({ children, initial }) {
  const [config, setConfig] = useState({ ...DEFAULTS, ...(initial || {}) });
  const [loaded, setLoaded] = useState(!!initial);

  const refresh = useCallback(async () => {
    try {
      const d = await publicApi('/app-config');
      const h = d?.heroImages || {};
      const next = {
        walletEnabled: d?.walletEnabled !== false,
        features: toFeatures(d?.features),
        enabledServices: { ...EMPTY_ENABLED, ...(d?.enabledServices || {}) },
        rideServices: { ...EMPTY_RIDE_SERVICES, ...(d?.rideServices || {}) },
        heroImages: { food: sized(h.food), rides: sized(h.rides), dailyneeds: sized(h.dailyneeds) },
        auth: (() => {
          const a = { ...EMPTY_AUTH, ...(d?.auth || {}) };
          // the log in pictures are asked for at screen size (not the 2000 px original) and fetched now, so they are ready when the screen opens
          ['loginImage', 'signupImage', 'verifyImage'].forEach(k => { a[k] = sized(a[k]); });
          return a;
        })(),
        legal: { terms: !!d?.legal?.terms, privacy: !!d?.legal?.privacy },
        footer: { ...EMPTY_FOOTER, ...(d?.footer || {}), enabled: d?.footer?.enabled !== false },
        grocery: { ...EMPTY_GROCERY, ...(d?.grocery || {}) },
      };
      [next.auth.loginImage, next.auth.signupImage, next.auth.verifyImage, next.heroImages.food, next.heroImages.rides, next.heroImages.dailyneeds].forEach(u => { if (u) Image.prefetch(u).catch(() => {}); });
      setConfig(cur => {
        const same = JSON.stringify({ ...cur, loaded: undefined }) === JSON.stringify({ ...next, loaded: undefined });
        if (!same) savePref(KEY, next);
        return same ? cur : next;
      });
    } catch (_) {
      /* keep what we have: the last answer, or the defaults */
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (initial) return undefined;
    loadPref(KEY, null).then(saved => {
      // the saved picture is fetched at once, before the first screen asks for it
      if (saved?.auth) ['loginImage', 'signupImage', 'verifyImage'].forEach(k => { if (saved.auth[k]) Image.prefetch(saved.auth[k]).catch(() => {}); });
      if (saved?.heroImages) Object.values(saved.heroImages).forEach(u => { if (u) Image.prefetch(u).catch(() => {}); });
      if (saved) setConfig(c => ({ ...c, ...saved, heroImages: { ...c.heroImages, ...(saved.heroImages || {}) }, auth: { ...c.auth, ...(saved.auth || {}) }, legal: { ...c.legal, ...(saved.legal || {}) }, footer: { ...c.footer, ...(saved.footer || {}) }, grocery: { ...c.grocery, ...(saved.grocery || {}) }, rideServices: { ...c.rideServices, ...(saved.rideServices || {}) }, enabledServices: { ...c.enabledServices, ...(saved.enabledServices || {}) }, features: toFeatures(saved.features) }));
    });
    refresh();
    // an admin change shows up when the app comes back to the front
    const sub = AppState.addEventListener('change', st => {
      if (st === 'active') refresh();
    });
    return () => sub.remove();
  }, [refresh, initial]);

  liveFeatures = config.features || ALL_FEATURES;
  const value = useMemo(() => ({ ...config, loaded, refresh }), [config, loaded, refresh]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useAppConfig = () => useContext(Ctx);
/** Does this app have a wallet right now? */
export const useWalletEnabled = () => useContext(Ctx).walletEnabled === true;
/** Is every module switched off (Master > Feature flags)? Then the app has nothing to offer. */
export const useAllModulesOff = () => {
  const f = useContext(Ctx).features || ALL_FEATURES;
  return !f.food && !f.taxi && !f.qc && !f.services;
};
