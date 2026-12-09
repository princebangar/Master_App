import { io } from 'socket.io-client';
import { API_URL } from '../config';
import { getSession } from './client';
import { fetchMe } from './auth';

/**
 * The live connection to the server (Socket.IO on the same host and port as the API).
 *
 * The server puts a signed-in customer into their own room from the token, so order, payment and ride events arrive without asking.
 * A room for one order or ride (rider position) is joined with `join()`; joins are repeated by themselves after a reconnect.
 *
 * It is an addition to, not a replacement for, loading from the API: every screen still loads its data over HTTP and keeps a slow
 * poll as a fallback, so a dropped connection costs a few seconds of freshness, never correctness.
 */
const ORIGIN = API_URL.replace(/\/api\/v1\/?$/, '');

let socket = null;
let wanted = false;
let connected = false;
let retries = 0;
let retryTimer = null;
const handlers = new Map(); // event -> Set(fn)
const statusFns = new Set();
const joins = new Map(); // key -> { event, leaveEvent, arg }

const notify = () => statusFns.forEach(fn => fn(connected));
const setConnected = v => {
  if (connected === v) return;
  connected = v;
  notify();
};

export const isConnected = () => connected;
/** Called with true / false as the connection comes and goes. Returns the way to stop listening. */
export const onStatus = fn => {
  statusFns.add(fn);
  return () => statusFns.delete(fn);
};
/** Listen to a server event. Survives reconnects. Returns the way to stop listening. */
export const on = (event, fn) => {
  if (!handlers.has(event)) handlers.set(event, new Set());
  handlers.get(event).add(fn);
  return () => handlers.get(event)?.delete(fn);
};

const sendJoin = ({ event, arg }) => socket?.connected && socket.emit(event, arg);

/**
 * Join the room of one order or ride. Returns the way to leave it. `kind` is 'order' (food and grocery) or 'ride'.
 * The same room joined twice is joined once (a count keeps it open until both have left).
 */
export const join = (kind, id) => {
  if (!id) return () => {};
  const key = `${kind}:${id}`;
  const cur = joins.get(key);
  if (cur) cur.count += 1;
  else {
    const j = kind === 'ride' ? { event: 'ride:join', leaveEvent: 'ride:leave', arg: { rideId: id } } : { event: 'join-tracking', leaveEvent: 'leave-tracking', arg: id };
    joins.set(key, { ...j, count: 1 });
    sendJoin(j);
  }
  return () => {
    const j = joins.get(key);
    if (!j) return;
    j.count -= 1;
    if (j.count <= 0) {
      joins.delete(key);
      if (socket?.connected) socket.emit(j.leaveEvent, j.arg);
    }
  };
};

const scheduleRetry = () => {
  // The server refused the handshake (an expired token, say): Socket.IO does not retry that by itself. Ask the API for a fresh token
  // (a 401 there refreshes it) and connect again, a little later each time.
  if (!wanted || !socket || socket.active) return;
  clearTimeout(retryTimer);
  retries += 1;
  const delay = Math.min(30000, 1000 * 2 ** Math.min(retries, 5));
  retryTimer = setTimeout(async () => {
    try {
      await fetchMe();
    } catch (_) {
      /* offline: try again on the next round */
    }
    if (wanted && socket && !socket.connected && !socket.active) socket.connect();
  }, delay);
};

/** Open the connection for the signed-in customer (safe to call again). */
export const start = () => {
  wanted = true;
  if (socket) return;
  socket = io(ORIGIN, {
    path: '/socket.io/',
    transports: ['websocket'],
    autoConnect: false,
    reconnection: true,
    reconnectionDelay: 1500,
    reconnectionDelayMax: 20000,
    auth: cb => cb({ token: getSession()?.accessToken || '' }), // read again on every (re)connect, so a refreshed token is used
  });
  socket.onAny((event, ...args) => handlers.get(event)?.forEach(fn => fn(...args)));
  socket.on('realtime-ready', () => {
    retries = 0;
    setConnected(true);
    joins.forEach(sendJoin); // after a reconnect the rooms are empty
  });
  socket.on('disconnect', () => setConnected(false));
  socket.on('connect_error', () => {
    setConnected(false);
    scheduleRetry();
  });
  socket.connect();
};

/** Close the connection (sign-out). */
export const stop = () => {
  wanted = false;
  clearTimeout(retryTimer);
  retryTimer = null;
  retries = 0;
  joins.clear();
  if (socket) {
    socket.removeAllListeners();
    socket.offAny();
    socket.disconnect();
    socket = null;
  }
  setConnected(false);
};
