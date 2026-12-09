import { useEffect, useState } from 'react';

/**
 * Whether the server can be reached right now. It is learned from the app's own requests (no extra package): a request that never gets an
 * answer marks the app offline, any answer (even an error page from the server) marks it online again. api/client.js drives it.
 */
let online = true;
const listeners = new Set();

// Why the app is offline: 'internet' (the phone has no internet) or 'server' (the internet works but our server does not answer).
let reason = null;

export const isOnline = () => online;
export const getReason = () => reason;

export function setOnline(next, why = null) {
  const nextReason = next ? null : why || reason || 'server';
  if (next === online && nextReason === reason) return;
  online = next;
  reason = nextReason;
  listeners.forEach(fn => fn(next));
}

/** Can the phone reach the internet at all (not our server)? A tiny request to a public endpoint; any answer means yes. */
export async function checkInternet() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    await fetch('https://clients3.google.com/generate_204', { method: 'GET', signal: controller.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export const subscribeNetwork = fn => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};

/** { online, reason } — the banner uses it to say "No internet" or "Server not connected". */
export const useNetworkState = () => {
  const [, tick] = useState(0);
  useEffect(() => subscribeNetwork(() => tick(n => n + 1)), []);
  return { online, reason };
};

export const useOnline = () => {
  const [value, setValue] = useState(online);
  useEffect(() => {
    setValue(online);
    return subscribeNetwork(setValue);
  }, []);
  return value;
};
