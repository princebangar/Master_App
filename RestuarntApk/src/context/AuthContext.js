import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { fetchMe, logoutRemote, verifyOtp as verifyOtpApi } from '../api/auth';
import { getSession, getVertical, loadSession, saveSession, setOnSessionLost } from '../api/client';
import { stopPush } from '../utils/push';
import { orderAlert } from '../utils/orderAlert';
import { Alert } from '../components/AppAlert';
import * as workerApi from '../api/worker';
import { useTheme } from './ThemeContext';

const AuthCtx = createContext(null);

/**
 * status: 'loading' (reading the saved session) | 'out' | 'in' | 'offline' (a saved session, but the server could not be reached to check it).
 * The session (access + refresh token) is kept on the device so the partner stays signed in after the app closes.
 */
export function AuthProvider({ children }) {
  const [status, setStatus] = useState('loading');
  const [partner, setPartner] = useState(null);
  const [vertical, setVertical] = useState('food'); // 'food' (a restaurant) | 'qc' (a Quick Commerce seller) | 'worker' (a home-services worker)
  const busy = useRef(false);
  // Every fresh sign-in (restaurant, grocery, worker) opens in the light theme; a restaurant / store owner's own saved choice on the server comes in after.
  const { setThemeMode } = useTheme();

  /**
   * Reads who is signed in with the saved session. No answer at all (no internet, server down: status 0) is not "signed out":
   * the status is 'offline' (a retry screen) and the session stays. A 401 already cleared the session in the client; any other
   * error falls back to the login screen but keeps the saved session for the next launch.
   */
  const checkSession = useCallback(async () => {
    const v = getVertical();
    try {
      const me = v === 'worker' ? { user: await workerApi.getMe() } : await fetchMe();
      setPartner(me.restaurant || me.user);
      setStatus('in');
    } catch (e) {
      setStatus(e?.status === 0 && getSession() ? 'offline' : 'out');
    }
  }, []);

  useEffect(() => {
    setOnSessionLost(() => {
      setPartner(null);
      setStatus('out');
    });
    (async () => {
      const s = await loadSession();
      if (!s) return setStatus('out');
      setVertical(getVertical());
      await checkSession();
    })();
  }, [checkSession]);

  /** "Try again" on the offline screen (and when the connection comes back). One check at a time: a double tap sends one. */
  const retrying = useRef(false);
  const retry = useCallback(async () => {
    if (retrying.current) return;
    retrying.current = true;
    try { await checkSession(); } finally { retrying.current = false; }
  }, [checkSession]);

  /** Returns { kind: 'session' } | { kind: 'register', phone } | { kind: 'pending' | 'rejected', ... }. */
  const verifyOtp = useCallback(async (phone, otp) => {
    const d = await verifyOtpApi(phone, otp);
    if (d?.accessToken) {
      await saveSession(d, 'food');
      setThemeMode('light');
      setVertical('food');
      setPartner(d.restaurant || d.user);
      setStatus('in');
      return { kind: 'session' };
    }
    if (d?.needsRegistration) return { kind: 'register', phone: d.phone, draftToken: d.draftToken };
    if (d?.pendingApproval) {
      return d.isRejected
        ? { kind: 'rejected', phone: d.phone, reason: d.rejectionReason, restaurant: d.restaurant, onboardingToken: d.onboardingToken }
        : { kind: 'pending', phone: d.phone, restaurant: d.restaurant };
    }
    throw new Error('Unexpected response from the server.');
  }, [setThemeMode]);

  /** An approved Quick Commerce seller signs in with the session the store sign-up endpoint hands back (the same code check as the restaurant's). */
  const signInQc = useCallback(async session => {
    await saveSession(session, 'qc');
    setThemeMode('light');
    setVertical('qc');
    setPartner(session.restaurant || session.user || null);
    setStatus('in');
  }, [setThemeMode]);

  /** An approved worker signs in with the session the worker code check hands back. */
  const signInWorker = useCallback(async session => {
    await saveSession(session, 'worker');
    setThemeMode('light');
    setVertical('worker');
    setPartner(session.user || null);
    setStatus('in');
  }, [setThemeMode]);

  /** The worker's own profile changed (name, services ...): keep the copy the screens read. */
  const setWorkerProfile = useCallback(p => setPartner(p), []);

  const signOut = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    const token = getSession()?.refreshToken;
    const business = getVertical();
    const wasWorker = business === 'worker';
    orderAlert.setSignedIn(false); // from now on a request push for this account does not ring here; any ring and card goes
    orderAlert.stopRinging();
    orderAlert.stopSharing(); // and its location is no longer sent
    // While the session is still valid: this phone stops getting this owner's pushes.
    let fcmToken = '';
    try { fcmToken = await stopPush(wasWorker ? workerApi.removePushToken : undefined); } catch { /* signing out must always work */ }
    // Sign out on this device even if the server cannot be reached; the token then stays unrevoked there.
    await saveSession(null);
    setVertical('food');
    setPartner(null);
    setStatus('out');
    Alert.dismissAll(); // a dialog opened meanwhile (a second tap on "Log out") belonged to the screens that are gone
    busy.current = false;
    if (token) (wasWorker ? workerApi.logoutRemote(token, fcmToken) : logoutRemote(token, fcmToken, business)).catch(() => {});
  }, []);

  // The phone's own push service rings only while someone is signed in here (kept in step on every start and sign-in).
  useEffect(() => {
    if (status === 'in') orderAlert.setSignedIn(true);
    else if (status === 'out' && !getSession()) orderAlert.setSignedIn(false); // offline at start keeps the session: keep ringing for it
  }, [status]);

  const value = useMemo(() => ({ status, partner, vertical, verifyOtp, signInQc, signInWorker, setWorkerProfile, signOut, retry }), [status, partner, vertical, verifyOtp, signInQc, signInWorker, setWorkerProfile, signOut, retry]);
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export const useAuth = () => useContext(AuthCtx);
