import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { loadSessions, saveSession, clearSessions, sessionVerticals, setOnSessionLost, hasSession } from '../api/client';
import { linkSession, logoutRemote } from '../api/auth';
import { linkTaxi, goTaxiOffline, fetchDriver } from '../api/taxi';
import { fetchProfile, setAvailability } from '../api/rider';
import { mapProfile } from '../api/mappers';
import { stopPush } from '../utils/push';
import { deliveryAlert } from '../utils/deliveryAlert';
import { Alert } from '../components/AppAlert';
import { VERTICAL_KEYS } from '../config';
import { featureOn, getFeatures, onFeaturesChange } from '../utils/features';

/**
 * Who is signed in. `stage`:
 *   'loading'  reading the saved sessions
 *   'out'      no session: show the sign-in / sign-up screens (a taxi-only driver still waiting for approval counts as out)
 *   'in'       at least one business (food / QC) has an approved session
 * `profiles` holds the rider's account per business ({ food?: Profile, qc?: Profile }). `verticals` lists the businesses
 * that have a live session. `prefs.enabled` is the rider's own Order Settings (which businesses they want requests from).
 */
const Ctx = createContext(null);
const PREFS_KEY = 'delivery.prefs.v1';
const DEFAULT_PREFS = { enabled: { food: true, qc: true } };

export function AuthProvider({ children }) {
  const [stage, setStage] = useState('loading');
  const [profiles, setProfiles] = useState({});
  const [prefs, setPrefsState] = useState(DEFAULT_PREFS);
  const [linkNote, setLinkNote] = useState({}); // why the other business is missing, e.g. { qc: 'pending' }
  // Rides & Parcels: 'linked', or why it is not ('not_registered', 'pending' ...), or '' before anyone asked
  const [taxi, setTaxi] = useState('');
  const askTaxi = useCallback(async () => {
    if (!featureOn('taxi')) return; // rides switched off (Master > Feature flags): not asked for
    const from = sessionVerticals()[0];
    if (hasSession('taxi')) { setTaxi('linked'); return; }
    if (!from) return;
    try { const r = await linkTaxi(from); setTaxi(r?.linked ? 'linked' : r?.reason || 'not_registered'); } catch { /* it can be asked again from Profile */ }
  }, []);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const loadProfiles = useCallback(async () => {
    const out = {};
    await Promise.all(sessionVerticals().map(async v => {
      try {
        out[v] = mapProfile((await fetchProfile(v)).profile, v);
        setLinkNote(n => (n[v] ? { ...n, [v]: undefined } : n)); // approved again: drop an old "rejected" / "pending" note
      } catch (e) {
        if (e.status === 401 || e.status === 403) out[v] = null;
        // A session kept from before the admin's decision: say why (Profile used to show "not registered" for a rejected rider).
        if (e.status === 403) {
          const why = /rejected/i.test(e.message || '') ? 'rejected' : /not approved/i.test(e.message || '') ? 'pending' : '';
          if (why) setLinkNote(n => ({ ...n, [v]: why }));
        }
      }
    }));
    // Keep the old profile for a business whose call failed only because of the network.
    setProfiles(prev => { const next = { ...prev }; for (const v of VERTICAL_KEYS) { if (v in out) { if (out[v]) next[v] = out[v]; else delete next[v]; } } return next; });
    return out;
  }, []);

  const signingOut = useRef(false);
  const signOut = useCallback(async () => {
    if (signingOut.current) return; // a second tap while the first sign-out runs
    signingOut.current = true;
    try { await signOutNow(); } finally { signingOut.current = false; }
  }, []);
  const signOutNow = async () => {
    deliveryAlert.setSignedIn(false); // from now on a request push for this rider does not ring here; any ring and card goes
    deliveryAlert.stopRinging();
    deliveryAlert.stopSharing(); // the background service stops sending the position
    // While the sessions are still valid: offline everywhere (no more requests are sent to this rider), then this phone's push token goes.
    await Promise.all([
      ...sessionVerticals().map(v => setAvailability(v, { status: 'offline' }).catch(() => {})),
      ...(hasSession('taxi') ? [goTaxiOffline().catch(() => {})] : []),
    ]);
    try { const fcmToken = await stopPush(); await logoutRemote(fcmToken); } catch { /* signing out must always work */ }
    await clearSessions();
    setProfiles({}); setLinkNote({}); setTaxi(''); setStage('out');
    Alert.dismissAll(); // a dialog opened meanwhile (a second tap on "Log out") belonged to the screens that are gone
  };

  // The phone's own push service rings only while a rider is signed in here (kept in step on every start and sign-in).
  useEffect(() => {
    if (stage === 'in') deliveryAlert.setSignedIn(true);
    else if (stage === 'out' && !sessionVerticals().length && !hasSession('taxi')) deliveryAlert.setSignedIn(false);
  }, [stage]);

  useEffect(() => {
    setOnSessionLost(v => {
      if (v === 'taxi') { // only the rides account ended: the delivery sessions stay; a taxi-only driver is signed out of the app
        setTaxi('');
        if (!sessionVerticals().length) { setProfiles({}); setStage('out'); }
        return;
      }
      if (!sessionVerticals().length) { setProfiles({}); if (hasSession('taxi')) setTaxi('linked'); else setStage('out'); } else setProfiles(p => { const n = { ...p }; delete n[v]; return n; });
    });
    (async () => {
      try { const raw = await AsyncStorage.getItem(PREFS_KEY); if (raw) setPrefsState({ ...DEFAULT_PREFS, ...JSON.parse(raw) }); } catch { /* defaults */ }
      await loadSessions();
      setFeaturesState(getFeatures()); // the flags saved on the phone, read by loadSessions
      if (!sessionVerticals().length) { // no delivery account: a taxi / parcel driver may still be signed in on its own
        if (hasSession('taxi')) {
          // A session saved while the account waits for approval is dropped. No answer (offline): stay signed in.
          let status = '';
          try { status = String((await fetchDriver())?.status || '').toLowerCase(); } catch { /* unknown */ }
          if (status === 'pending') await clearSessions();
        }
        if (hasSession('taxi')) { setTaxi('linked'); setStage('in'); } else setStage('out');
        return;
      }
      await loadProfiles();
      if (live.current) setStage(sessionVerticals().length ? 'in' : 'out');
      askTaxi(); // a rider who signed in before rides existed gets the account now, with no second code
      // The reason a business has no session ("pending approval", "rejected") is not stored: ask again after a restart so Profile does not say "not registered" for a pending one.
      const have = sessionVerticals();
      if (have.length) {
        for (const t of VERTICAL_KEYS.filter(v => featureOn(v) && !hasSession(v))) {
          try { const r = await linkSession(have[0], t); if (live.current) setLinkNote(n => ({ ...n, [t]: r?.linked ? undefined : r?.reason || 'not_registered' })); } catch { /* the note stays empty */ }
        }
        if (live.current && !sessionVerticals().every(v => have.includes(v))) loadProfiles();
      }
    })();
  }, [loadProfiles, askTaxi]);

  /** A first business signed the rider in. Store its session, then quietly ask the other business for its session too. */
  const signIn = useCallback(async (vertical, tokens) => {
    await saveSession(vertical, tokens);
    const other = vertical === 'food' ? 'qc' : 'food';
    if (featureOn(other)) try {
      const r = await linkSession(vertical, other);
      setLinkNote(n => ({ ...n, [other]: r?.linked ? undefined : r?.reason || 'not_registered' }));
    } catch { /* the other business can be linked later from Profile */ }
    await askTaxi();
    await loadProfiles();
    setStage('in');
  }, [loadProfiles, askTaxi]);

  /** A taxi / parcel driver signed in with no Food or QC account: store the session and open the app in taxi-only mode. */
  const signInTaxi = useCallback(async tokens => {
    await saveSession('taxi', tokens);
    setTaxi('linked');
    setStage('in');
  }, []);

  /** Profile > Order settings: try again to attach a business that was pending. */
  const relink = useCallback(async () => {
    const have = sessionVerticals(); if (!have.length) return;
    const miss = VERTICAL_KEYS.filter(v => !hasSession(v));
    for (const t of miss) {
      try { const r = await linkSession(have[0], t); setLinkNote(n => ({ ...n, [t]: r?.linked ? undefined : r?.reason || 'not_registered' })); } catch { /* keep the note */ }
    }
    await askTaxi();
    await loadProfiles();
  }, [loadProfiles, askTaxi]);

  const setEnabled = useCallback(async (vertical, on) => {
    setPrefsState(p => {
      const next = { ...p, enabled: { ...p.enabled, [vertical]: on } };
      AsyncStorage.setItem(PREFS_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

  // Master > Feature flags: a module switched on or off while the app runs. Its session counts again (or stops counting) at once,
  // so the profiles, the rides half and the stage are worked out again.
  const [features, setFeaturesState] = useState(getFeatures);
  useEffect(() => onFeaturesChange(async f => {
    if (!live.current) return;
    setFeaturesState(f);
    setProfiles({});
    setTaxi(hasSession('taxi') ? 'linked' : '');
    const have = sessionVerticals().length > 0;
    if (have) await loadProfiles();
    if (have) askTaxi();
    if (live.current) setStage(st => (st === 'loading' ? st : have || hasSession('taxi') ? 'in' : 'out'));
  }), [loadProfiles, askTaxi]);

  const verticals = VERTICAL_KEYS.filter(v => features[v] !== false && (profiles[v] || hasSession(v)));
  const enabledVerticals = verticals.filter(v => prefs.enabled[v] !== false);
  const primary = profiles[verticals[0]] || null;

  const value = useMemo(() => ({
    stage, profiles, profile: primary, verticals, enabledVerticals, prefs, linkNote, taxi: features.taxi === false ? '' : taxi, taxiOnly: features.taxi !== false && taxi === 'linked' && !verticals.length, features,
    signIn, signInTaxi, signOut, reloadProfiles: loadProfiles, relink, setEnabled,
  }), [stage, profiles, primary, verticals.join(), enabledVerticals.join(), prefs, linkNote, taxi, features, signIn, signInTaxi, signOut, loadProfiles, relink, setEnabled]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useAuth = () => useContext(Ctx);
