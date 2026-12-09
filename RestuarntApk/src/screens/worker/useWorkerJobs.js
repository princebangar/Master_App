import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useToast } from '../../context/ToastContext';
import { getCurrentCoords } from '../../utils/location';
import * as worker from '../../api/worker';
import { orderAlert } from '../../utils/orderAlert';
import { useShareLocation } from '../../utils/shareLocation';

const REQUESTS_MS = 6000; // how often the open requests are asked for while online and the app is open
const PLACE_MS = 60_000; // how often the worker's place is refreshed while online
const TRAVEL_MS = 8000; // while on the way to a job (or at the door) the place is sent this often, so the customer's map moves
const JOBS_MS = 8000; // how often the held jobs are read again (the customer's answer on extra work shows up by itself)

export const when = j => (j.instant ? 'Now' : `${new Date(j.scheduledFor).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}${j.scheduledUntil ? ` - ${new Date(j.scheduledUntil).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}` : ''}`); // the customer's arrival window
export // a whole amount stays whole (₹599); any other keeps both paise digits (₹119.80, never ₹119.8)
const rupees = n => { const v = Math.round((Number(n) || 0) * 100) / 100; return `₹${v.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 })}`; };

/**
 * The worker's live job state, kept in ONE place for every tab: going online, the jobs asked of the worker (accept or pass), and the jobs
 * they hold. (This is the logic that used to live inside JobsSection, moved as it was; the screens only draw from it now.)
 * While online and the app is open, the requests are asked for every few seconds and the worker's place every minute; the server
 * only asks workers it has heard from recently, so going to the background quietly stops new requests.
 * A tap while a request is running is ignored (a double tap must not accept or pass twice).
 */
export default function useWorkerJobs() {
  const { showToast } = useToast();
  const [online, setOnlineState] = useState(false);
  const [requests, setRequests] = useState([]);
  const [jobs, setJobs] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [known, setKnown] = useState(false); // the server has said whether this worker is online
  const inFlight = useRef(false);
  const alive = useRef(true);
  const onlineRef = useRef(false);
  useEffect(() => () => { alive.current = false; }, []);
  onlineRef.current = online;

  const loadJobs = useCallback(async () => {
    try {
      const d = await worker.myJobs('upcoming');
      if (alive.current) setJobs(d.jobs || []);
    } catch { /* the list stays as it was; the next refresh tries again */ }
  }, []);

  const poll = useCallback(async () => {
    try {
      const d = await worker.jobRequests();
      if (!alive.current) return;
      setRequests(d.requests || []);
      setOnlineState(!!d.online);
      setKnown(true);
      setError('');
      if (!(d.requests || []).some(r => r.ring)) orderAlert.stopRinging(); // nothing left to ring for (answered, taken or cancelled)
    } catch (e) {
      if (alive.current) setError(e?.message || 'Could not check for jobs.');
    }
  }, []);

  useEffect(() => { poll(); loadJobs(); }, [poll, loadJobs]);

  // requests, while online and the app is in front
  useEffect(() => {
    if (!online) return undefined;
    const t = setInterval(() => { if (AppState.currentState === 'active') poll(); }, REQUESTS_MS);
    return () => clearInterval(t);
  }, [online, poll]);

  // the jobs the worker holds, while there are any and the app is in front
  const holding = !!jobs?.length;
  useEffect(() => {
    if (!holding) return undefined;
    const t = setInterval(() => { if (AppState.currentState === 'active') loadJobs(); }, JOBS_MS);
    return () => clearInterval(t);
  }, [holding, loadJobs]);

  // while on the way to a job or at the door: send the place every few seconds, and once at once. Only while the app is open in front
  // (a phone that has gone to the background stops sharing, and the customer's map then says the place is old).
  const travelling = !!jobs?.some(j => j.status === 'on_the_way' || j.status === 'arrived');
  const sharing = useRef(false);
  useEffect(() => {
    if (!travelling) return undefined;
    const send = async () => {
      if (sharing.current || AppState.currentState !== 'active') return;
      sharing.current = true;
      try { const c = await getCurrentCoords('show the customer where you are'); await worker.sendLocation({ lat: c.latitude, lng: c.longitude, accuracy: c.accuracy }); } catch { /* the next try is a few seconds away */ } finally { sharing.current = false; }
    };
    send();
    const t = setInterval(send, TRAVEL_MS);
    return () => clearInterval(t);
  }, [travelling]);

  // a step was taken on a job: show it at once; a finished job leaves the list once it is paid
  const onJob = useCallback(next => setJobs(list => (list || []).flatMap(x => (x.id !== next.id ? [x] : (next.status === 'completed' && next.payment?.status === 'paid') || (next.status === 'cancelled' && (next.payment?.status === 'paid' || !next.cancelFee)) ? [] : [next]))), []);

  // Online, or on the way to a job: the phone's own service sends the place, also with the app in the background or the screen off
  // (the timers here stop then). Left as it is until the server has said whether the worker is online.
  useShareLocation(known ? online || travelling : null);

  // the place, while online
  useEffect(() => {
    if (!online) return undefined;
    const t = setInterval(async () => {
      if (AppState.currentState !== 'active') return;
      try { const c = await getCurrentCoords('keep your location fresh'); await worker.sendLocation({ lat: c.latitude, lng: c.longitude, accuracy: c.accuracy }); } catch { /* try again next minute */ }
    }, PLACE_MS);
    return () => clearInterval(t);
  }, [online]);

  const guarded = async (name, fn) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(name);
    try { await fn(); } catch (e) { showToast({ type: 'error', title: 'Could not do that', message: e?.message || 'Please try again.', duration: 4000 }); } finally { inFlight.current = false; if (alive.current) setBusy(''); }
  };

  const toggleOnline = next => guarded('online', async () => {
    if (next) {
      const c = await getCurrentCoords('show you the jobs near you');
      const d = await worker.setOnline(true, { lat: c.latitude, lng: c.longitude, accuracy: c.accuracy });
      setOnlineState(!!d.online);
      poll();
    } else {
      const d = await worker.setOnline(false);
      setOnlineState(!!d.online);
      setRequests([]);
    }
  });

  const take = j => guarded(`a-${j.id}`, async () => {
    try {
      await worker.acceptJob(j.id);
      showToast({ type: 'success', title: 'Job accepted', message: `${j.service.name} is yours.`, duration: 3000 });
    } catch (e) {
      // someone else got it, the customer cancelled, or the time clashes: the card goes, the reason is shown
      setRequests(list => list.filter(x => x.id !== j.id));
      throw e;
    }
    setRequests(list => list.filter(x => x.id !== j.id));
    loadJobs();
  });
  const pass = j => guarded(`d-${j.id}`, async () => {
    await worker.declineJob(j.id);
    setRequests(list => list.filter(x => x.id !== j.id));
  });

  // A job that rang the phone, and what was answered on the floating card or in the notification. Accept and Pass are each done once.
  const answered = useRef(new Set());
  const alertRef = useRef(null);
  alertRef.current = a => {
    if (a?.kind !== 'job' || !a.bookingId) return;
    if (!a.action) { poll(); return; }
    const key = `${a.bookingId}:${a.action}`;
    if (answered.current.has(key)) return;
    if (inFlight.current) { setTimeout(() => alertRef.current?.(a), 800); return; } // another request is running: right after it
    answered.current.add(key);
    orderAlert.stopRinging();
    if (a.action === 'accept') take({ id: a.bookingId, service: { name: a.service || 'The job' } });
    else if (a.action === 'reject') { setRequests(list => list.filter(x => x.id !== a.bookingId)); worker.declineJob(a.bookingId).catch(() => {}); } // the card may have told the server already
    else poll();
  };
  useEffect(() => {
    const handle = a => alertRef.current?.(a);
    const read = () => orderAlert.consume().then(list => list.forEach(handle));
    read();
    const off = orderAlert.subscribe(handle);
    const sub = AppState.addEventListener('change', s => { if (s === 'active') read(); });
    return () => { off(); sub.remove(); };
  }, []);

  return { online, requests, jobs, busy, error, poll, loadJobs, onJob, toggleOnline, take, pass };
}
