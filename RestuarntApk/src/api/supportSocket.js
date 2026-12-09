import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { API_URL } from '../config';
import { getSession } from './client';
import { getMe } from './worker';

/**
 * The live connection for the worker's support panel (Socket.IO on the same host and port as the API).
 *
 * The server puts a signed-in worker into their own room from the token, so every change to one of their tickets arrives as
 * `sv_support:ticket` = { kind: 'created' | 'message' | 'updated', ticket, message? } without asking. It is open only while the panel is
 * open. It adds to loading from the API, never replaces it: a screen keeps a slow refresh while `connected` is false.
 */
const ORIGIN = String(API_URL).replace(/\/api\/v1\/?$/, '');
const EVENT = 'sv_support:ticket';

/** `onEvent(payload)` runs for every ticket event. `enabled` false keeps the connection closed. Returns { connected }. */
export default function useSupportSocket(onEvent, enabled = true) {
  const [connected, setConnected] = useState(false);
  const handler = useRef(onEvent);
  useEffect(() => { handler.current = onEvent; }, [onEvent]);

  useEffect(() => {
    if (!enabled) { setConnected(false); return undefined; }
    let stopped = false;
    let retryTimer = null;
    let retries = 0;
    const socket = io(ORIGIN, {
      path: '/socket.io/',
      transports: ['websocket'],
      autoConnect: false,
      reconnection: true,
      reconnectionDelay: 1500,
      reconnectionDelayMax: 20000,
      auth: cb => cb({ token: getSession()?.accessToken || '' }), // read again on every (re)connect, so a refreshed token is used
    });
    socket.on(EVENT, payload => { try { handler.current?.(payload || {}); } catch (_) { /* the screen's own problem */ } });
    socket.on('realtime-ready', () => { retries = 0; if (!stopped) setConnected(true); });
    socket.on('disconnect', () => { if (!stopped) setConnected(false); });
    socket.on('connect_error', () => {
      if (stopped) return;
      setConnected(false);
      // The server refused the handshake (an expired token, say) and Socket.IO does not retry that by itself: ask the API for a
      // fresh token (a 401 there refreshes it), then connect again, a little later each time.
      if (socket.active) return;
      clearTimeout(retryTimer);
      retries += 1;
      retryTimer = setTimeout(async () => {
        try { await getMe(); } catch (_) { /* offline: the next round tries again */ }
        if (!stopped && !socket.connected && !socket.active) socket.connect();
      }, Math.min(30000, 1000 * 2 ** Math.min(retries, 5)));
    });
    socket.connect();
    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      socket.removeAllListeners();
      socket.disconnect();
      setConnected(false);
    };
  }, [enabled]);

  return { connected };
}
