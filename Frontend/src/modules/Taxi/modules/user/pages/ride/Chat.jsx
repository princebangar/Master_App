import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { ArrowLeft, Send, Phone, Loader2, Check, CheckCheck, Clock3, AlertCircle, Lock, MessageCircle } from 'lucide-react';
import SupportChatPanel from '../../../shared/components/SupportChatPanel';
import { socketService } from '../../../../shared/api/socket';
import api from '../../../../shared/api/axiosInstance';
import { getCurrentRide } from '../../services/currentRideService';

/**
 * Chat between the passenger and the driver of one ride (and, with ?admin=true, the support desk).
 * Ride chat: history, sending and "seen" go over REST (/ride-chat/:rideId/messages) so a message is never lost or doubled:
 * a message shows at once (a clock), becomes a tick when the server has it and a double tick when the other person has read it,
 * and "Tap to retry" re-sends it with the same id. New messages and read receipts arrive live over the socket, with a 6 s
 * refresh as the fallback. The quick messages come from the server and differ for a driver and a passenger. When the trip is over
 * the chat stays readable and the input goes away.
 */
const MAX = 500;

const toClock = (value) => {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
};

const newClientId = () => (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`).slice(0, 60);

const Chat = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const searchParams = new URLSearchParams(location.search);
  const isAdminChat = searchParams.get('admin') === 'true';
  const routeRole = searchParams.get('role');
  const isDriverRoute = location.pathname.startsWith('/taxi/driver');
  const chatRole = routeRole === 'driver' || routeRole === 'user' ? routeRole : isDriverRoute ? 'driver' : 'user';

  const peerFromState = location.state?.peer || location.state?.driver || {};
  const initialDraft = String(location.state?.initialDraft || '').trim();
  const rideId = location.state?.rideId || getCurrentRide()?.rideId || '';
  const token = chatRole === 'driver'
    ? localStorage.getItem('driverToken') || localStorage.getItem('token')
    : localStorage.getItem('userToken') || localStorage.getItem('token');
  const hasLiveToken = Boolean(token);
  const auth = { headers: { Authorization: `Bearer ${token}` } };

  const [messages, setMessages] = useState([]);
  const [quick, setQuick] = useState([]);
  const [open, setOpen] = useState(true);
  const [input, setInput] = useState('');
  const [chatError, setChatError] = useState('');
  const [loading, setLoading] = useState(!isAdminChat);
  const peer = {
    name: peerFromState.name || (chatRole === 'driver' ? 'Passenger' : 'Driver'),
    phone: peerFromState.phone || peerFromState.mobile || peerFromState.phoneNumber || '',
    subtitle: peerFromState.subtitle || (chatRole === 'driver' ? 'Passenger' : 'Driver'),
  };

  const bottomRef = useRef(null);
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const authOf = () => ({ headers: { Authorization: `Bearer ${tokenRef.current}` } });

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  // the same message (by id, or by the id this device gave it) is one row
  const merge = useCallback((rows) => {
    setMessages((cur) => {
      const kept = cur.filter((m) => !rows.some((r) => r.id === m.id || (r.clientId && r.clientId === m.clientId)));
      return [...kept, ...rows].sort((a, b) => a.at - b.at);
    });
  }, []);

  const fromServer = useCallback((m) => ({
    id: String(m.id),
    clientId: m.clientId || '',
    sender: String(m.senderRole).toLowerCase() === chatRole ? 'user' : 'other',
    text: m.message,
    at: new Date(m.sentAt).getTime(),
    readAt: m.readAt ? new Date(m.readAt).getTime() : 0,
  }), [chatRole]);

  const markRead = useCallback(() => {
    if (!rideId) return;
    api.patch(`/ride-chat/${rideId}/messages/read`, {}, authOf()).catch(() => {});
  }, [rideId]);

  const load = useCallback(async (quiet) => {
    try {
      const res = await api.get(`/ride-chat/${rideId}/messages`, authOf());
      const d = res?.data?.data || {};
      merge((d.messages || []).map(fromServer));
      setQuick(Array.isArray(d.quickReplies) ? d.quickReplies : []);
      setOpen(Boolean(d.open));
      setChatError('');
      if (d.unread > 0) markRead();
    } catch (err) {
      if (!quiet) setChatError(err?.response?.data?.message || 'Could not load the chat.');
    } finally {
      setLoading(false);
    }
  }, [rideId, merge, fromServer, markRead]);

  useEffect(() => {
    if (isAdminChat || !hasLiveToken) return undefined;
    if (!rideId) {
      setLoading(false);
      setChatError('Ride chat is unavailable because no active ride was found.');
      return undefined;
    }
    load(false);
    const timer = setInterval(() => load(true), 6000);
    socketService.connect({ role: chatRole });
    const onIncoming = (m) => {
      if (String(m?.rideId || '') !== String(rideId)) return;
      merge([fromServer(m)]);
      if (String(m.senderRole).toLowerCase() !== chatRole) markRead();
    };
    const onRead = (m) => {
      if (String(m?.rideId || '') !== String(rideId) || m.by === chatRole) return;
      const at = Date.now();
      setMessages((cur) => cur.map((x) => (x.sender === 'user' && !x.readAt ? { ...x, readAt: at } : x)));
    };
    socketService.on('ride:message:new', onIncoming);
    socketService.on('ride:message:read', onRead);
    return () => {
      clearInterval(timer);
      socketService.off('ride:message:new', onIncoming);
      socketService.off('ride:message:read', onRead);
    };
  }, [chatRole, hasLiveToken, isAdminChat, rideId, load, merge, fromServer, markRead]);

  const deliver = useCallback(async (row) => {
    setMessages((cur) => cur.map((m) => (m.id === row.id ? { ...m, status: 'sending' } : m)));
    try {
      const res = await api.post(`/ride-chat/${rideId}/messages`, { message: row.text, clientId: row.clientId }, authOf());
      const saved = fromServer(res.data.data.message);
      setMessages((cur) => [...cur.filter((m) => m.id !== row.id && m.id !== saved.id), saved].sort((a, b) => a.at - b.at));
    } catch (err) {
      const ended = err?.response?.status === 409;
      if (ended) setOpen(false);
      setMessages((cur) => cur.map((m) => (m.id === row.id ? { ...m, status: 'failed', error: ended ? 'The trip has ended.' : err?.response?.data?.message || 'Not sent' } : m)));
    }
  }, [rideId, fromServer]);

  const send = (text) => {
    const body = String(text ?? input).trim().slice(0, MAX);
    if (!body || !rideId || !open) return;
    const clientId = newClientId();
    const row = { id: `local:${clientId}`, clientId, sender: 'user', text: body, at: Date.now(), readAt: 0, status: 'sending' };
    setInput('');
    setMessages((cur) => [...cur, row]);
    deliver(row);
  };

  if (isAdminChat && hasLiveToken) {
    return (
      <div className="min-h-screen bg-[linear-gradient(180deg,#F8FAFC_0%,#F3F4F6_60%,#EEF2F7_100%)] max-w-lg mx-auto flex flex-col font-sans relative overflow-hidden p-4">
        <div className="flex items-center justify-between mb-4">
          <button onClick={() => navigate(-1)} className="w-10 h-10 rounded-2xl bg-white border border-slate-100 shadow-sm flex items-center justify-center">
            <ArrowLeft size={18} className="text-slate-900" strokeWidth={2.5} />
          </button>
          <div className="text-right">
            <p className="text-[10px] font-black uppercase tracking-[0.24em] text-slate-400">Support</p>
            <h1 className="text-[16px] font-black text-slate-900">{chatRole === 'driver' ? 'Driver Chat' : 'User Chat'}</h1>
          </div>
        </div>
        <SupportChatPanel
          mode="participant"
          title={chatRole === 'driver' ? 'Driver Support' : 'User Support'}
          subtitle="Connected to the support desk"
          preferredRole={chatRole}
          initialDraft={initialDraft}
        />
      </div>
    );
  }

  const canSend = open && !loading && Boolean(input.trim()) && Boolean(rideId);
  const avatarName = encodeURIComponent(peer.name);

  return (
    <div className="h-[100dvh] bg-[linear-gradient(180deg,#F8FAFC_0%,#F3F4F6_60%,#EEF2F7_100%)] max-w-lg mx-auto flex flex-col font-sans relative overflow-hidden">
      <header className="bg-white/90 backdrop-blur-md px-4 py-3.5 flex items-center gap-3 border-b border-slate-100 shrink-0">
        <button onClick={() => navigate(-1)} aria-label="Go back" className="w-10 h-10 rounded-[12px] border border-slate-100 bg-white flex items-center justify-center">
          <ArrowLeft size={18} className="text-slate-900" strokeWidth={2.5} />
        </button>
        <div className="w-10 h-10 rounded-[13px] overflow-hidden border border-slate-100 bg-slate-100 shrink-0">
          <img src={`https://ui-avatars.com/api/?name=${avatarName}&background=f1f5f9&color=0f172a`} alt={peer.name} className="w-full h-full object-cover" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-[14px] font-black text-slate-900 leading-tight truncate">{peer.name}</p>
          <p className="text-[10px] font-black text-emerald-500 uppercase tracking-wider">{open ? peer.subtitle : 'Trip ended'}</p>
        </div>
        <button
          onClick={() => {
            if (!peer.phone) { window.alert('Phone number is not available for this chat yet.'); return; }
            window.open(`tel:${String(peer.phone).replace(/[^\d+]/g, '')}`, '_self');
          }}
          aria-label={`Call ${peer.name}`}
          className="w-10 h-10 rounded-[12px] bg-emerald-500 flex items-center justify-center shrink-0"
        >
          <Phone size={16} className="text-white" strokeWidth={2.5} />
        </button>
      </header>

      <div className="flex-1 px-4 py-4 space-y-3 overflow-y-auto no-scrollbar">
        {loading ? (
          <div className="h-full flex items-center justify-center">
            <div className="flex items-center gap-3 rounded-2xl bg-white/90 border border-slate-100 px-4 py-3 shadow-sm">
              <Loader2 size={18} className="animate-spin text-slate-500" />
              <span className="text-[13px] font-bold text-slate-600">Opening chat...</span>
            </div>
          </div>
        ) : (
          <>
            {!messages.length && !chatError && (
              <div className="flex flex-col items-center text-center pt-10 px-6">
                <div className="w-16 h-16 rounded-full bg-white border border-slate-100 flex items-center justify-center shadow-sm">
                  <MessageCircle size={28} className="text-slate-400" />
                </div>
                <p className="mt-4 text-[15px] font-black text-slate-900">{open ? `Say hello to ${peer.name}` : 'No messages'}</p>
                <p className="mt-1 text-[12px] font-bold text-slate-400">{open ? 'Tap a quick message below or write your own. Your number stays private.' : 'There were no messages on this trip.'}</p>
              </div>
            )}

            {chatError && (
              <div className="rounded-2xl border border-rose-100 bg-rose-50 px-4 py-3 text-[12px] font-bold text-rose-600 shadow-sm flex items-center justify-between gap-3">
                <span>{chatError}</span>
                {rideId && <button onClick={() => { setLoading(true); load(false); }} className="shrink-0 underline">Retry</button>}
              </div>
            )}

            <AnimatePresence initial={false}>
              {messages.map((m) => {
                const mine = m.sender === 'user';
                return (
                  <motion.div key={m.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }} className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
                    <button
                      type="button"
                      disabled={m.status !== 'failed'}
                      onClick={() => deliver(m)}
                      aria-label={m.status === 'failed' ? `Not sent: ${m.text}. Tap to retry` : undefined}
                      className={`max-w-[78%] text-left px-4 py-2.5 rounded-[18px] shadow-[0_2px_8px_rgba(15,23,42,0.06)] ${
                        mine ? 'bg-slate-900 text-white rounded-br-[6px]' : 'bg-white border border-slate-100 text-slate-800 rounded-bl-[6px]'
                      } ${m.status === 'failed' ? 'opacity-70 ring-1 ring-rose-400' : ''}`}
                    >
                      <span className="text-[14px] font-bold leading-relaxed break-words">{m.text}</span>
                    </button>
                    <div className="mt-1 px-1 flex items-center gap-1 text-[10px] font-bold text-slate-400">
                      {m.status === 'failed' ? (
                        <><AlertCircle size={12} className="text-rose-500" /><span className="text-rose-500">{m.error || 'Not sent'} · Tap to retry</span></>
                      ) : (
                        <>
                          <span>{m.status === 'sending' ? 'Sending' : toClock(m.at)}</span>
                          {mine && (m.status === 'sending' ? <Clock3 size={12} /> : m.readAt ? <CheckCheck size={13} className="text-emerald-500" /> : <Check size={13} />)}
                        </>
                      )}
                    </div>
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </>
        )}
        <div ref={bottomRef} />
      </div>

      {open ? (
        <div className="bg-white/90 backdrop-blur-md border-t border-slate-100 px-4 pt-3 pb-6 space-y-2.5 shrink-0">
          {quick.length > 0 && (
            <div className="flex gap-2 overflow-x-auto no-scrollbar pb-0.5">
              {quick.map((r) => (
                <button key={r} onClick={() => send(r)} disabled={!rideId || loading} className="shrink-0 min-h-[40px] px-3.5 rounded-full border border-slate-200 bg-slate-50 text-[12px] font-bold text-slate-700 active:scale-95 transition-transform disabled:opacity-50">
                  {r}
                </button>
              ))}
            </div>
          )}
          <div className="flex items-center gap-2 bg-slate-50/80 rounded-[16px] px-3 py-2 border border-slate-100">
            <input
              type="text"
              placeholder={rideId ? 'Type a message...' : 'Ride chat unavailable'}
              value={input}
              maxLength={MAX}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && send()}
              disabled={!rideId || loading}
              aria-label="Message"
              className="flex-1 bg-transparent border-none text-[14px] font-bold text-slate-900 focus:outline-none placeholder:text-slate-300 disabled:text-slate-400"
            />
            <button onClick={() => send()} disabled={!canSend} aria-label="Send message" className={`w-10 h-10 rounded-[12px] flex items-center justify-center transition-all shrink-0 ${canSend ? 'bg-slate-900' : 'bg-slate-200'}`}>
              <Send size={15} className={canSend ? 'text-white' : 'text-slate-400'} strokeWidth={2.5} />
            </button>
          </div>
        </div>
      ) : (
        <div className="bg-white/90 border-t border-slate-100 px-4 py-5 flex items-center justify-center gap-2 text-[13px] font-bold text-slate-500 shrink-0">
          <Lock size={14} /> This chat has ended with the trip.
        </div>
      )}
    </div>
  );
};

export default Chat;
