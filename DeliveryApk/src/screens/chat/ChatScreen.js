import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, ScrollView, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { AlertCircle, Check, CheckCheck, Clock, Lock, MessageCircle, Phone, Send } from 'lucide-react-native';
import { radius, space, useTheme } from '../../theme';
import { chatSource, newClientId } from '../../api/chat';
import { callNumber } from '../../utils/nav';
import { timeLabel } from '../../utils/format';
import AppText from '../../components/AppText';
import Field from '../../components/Field';
import Pressable from '../../components/Pressable';
import Screen from '../../components/Screen';
import { EmptyState, ErrorState, Skeleton } from '../../components/States';

/**
 * One-to-one chat with the customer of an order or the passenger of a ride (api/chat.js).
 * Params: { kind: 'order', orderId, vertical, name, phone } or { kind: 'ride', rideId, name, phone }.
 * This app has no live socket, so the thread is read again every 4 s while the screen is open (and a push brings the rider here).
 * A message shows at once with a clock, becomes a tick once the server has it and a double tick once it is read; one that could not be
 * sent says so and is sent again on a tap with the SAME id, so it can never arrive twice. When the order / trip is over the input goes.
 */
const MAX = 500;
const REFRESH_MS = 4000;

export default function ChatScreen({ navigation, route }) {
  const { colors } = useTheme();
  const focused = useIsFocused();
  const params = route?.params || {};
  const src = useMemo(() => chatSource(params), [params.kind, params.orderId, params.rideId, params.vertical]); // eslint-disable-line react-hooks/exhaustive-deps
  const name = params.name || src.peerLabel;

  const [msgs, setMsgs] = useState([]); // the server's messages + the ones still on their way
  const [quick, setQuick] = useState([]);
  const [open, setOpen] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [text, setText] = useState('');
  const list = useRef(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  // the same message (by its id, or by the id this phone gave it) is one row
  const merge = useCallback(rows => {
    setMsgs(cur => {
      const keep = cur.filter(m => !rows.some(r => r.id === m.id || (r.clientId && r.clientId === m.clientId)));
      return [...keep, ...rows].sort((a, b) => a.at - b.at);
    });
  }, []);

  const load = useCallback(async ({ quiet } = {}) => {
    try {
      const d = await src.list();
      if (!alive.current) return;
      merge(d.messages);
      // a message from the other side that came in while this chat is open is read now, so their tick turns double
      if (AppState.currentState === 'active' && (d.messages || []).some(m => !m.fromMe && !m.readAt)) src.read().catch(() => {});
      setQuick(d.quick);
      setOpen(d.open);
      setError(null);
    } catch (e) {
      if (!alive.current) return;
      if (e?.status === 409) setOpen(false);
      if (!quiet) setError(e);
    } finally {
      if (alive.current) setLoading(false);
    }
  }, [src, merge]);

  useEffect(() => {
    if (!focused) return undefined;
    load();
    src.read().catch(() => {});
    const t = setInterval(() => { if (AppState.currentState === 'active') load({ quiet: true }); }, REFRESH_MS);
    return () => clearInterval(t);
  }, [focused, load, src]);

  useEffect(() => {
    const t = setTimeout(() => list.current?.scrollToEnd({ animated: true }), 60);
    return () => clearTimeout(t);
  }, [msgs.length]);

  const deliver = useCallback(async row => {
    setMsgs(cur => cur.map(m => (m.id === row.id ? { ...m, status: 'sending' } : m)));
    try {
      const saved = await src.send(row.text, row.clientId);
      if (!alive.current) return;
      setMsgs(cur => [...cur.filter(m => m.id !== row.id && m.id !== saved.id), saved].sort((a, b) => a.at - b.at));
    } catch (e) {
      if (!alive.current) return;
      if (e?.status === 409) setOpen(false); // the order or trip ended while typing
      const why = e?.status === 409 ? src.endedError : e?.status === 0 ? 'No connection' : e?.message || 'Not sent';
      setMsgs(cur => cur.map(m => (m.id === row.id ? { ...m, status: 'failed', error: why } : m)));
    }
  }, [src]);

  const send = useCallback(value => {
    const body = String(value ?? '').trim().slice(0, MAX);
    if (!body || !open) return;
    const clientId = newClientId();
    const row = { id: `local:${clientId}`, clientId, fromMe: true, text: body, at: Date.now(), readAt: 0, status: 'sending' };
    setMsgs(cur => [...cur, row]);
    deliver(row);
  }, [open, deliver]);

  const onSend = () => { const v = text; setText(''); send(v); };
  const canSend = open && text.trim().length > 0;

  const callBtn = params.phone ? (
    <Pressable onPress={() => callNumber(params.phone)} accessibilityRole="button" accessibilityLabel={`Call ${name}`}
      style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' }}>
      <Phone size={20} color={colors.white} />
    </Pressable>
  ) : null;

  const footer = open ? (
    <View>
      {quick.length ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: space.sm }}>
          {quick.map(q => (
            <Pressable key={q} onPress={() => send(q)} accessibilityRole="button" accessibilityLabel={`Send: ${q}`}
              style={{ minHeight: 40, justifyContent: 'center', paddingHorizontal: space.md, marginRight: space.sm, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bg }}>
              <AppText variant="smallStrong">{q}</AppText>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end' }}>
        <View style={{ flex: 1, marginRight: space.sm }}>
          <Field value={text} onChangeText={setText} placeholder="Type a message" multiline maxLength={MAX} accessibilityLabel="Message" />
        </View>
        <Pressable onPress={onSend} disabled={!canSend} accessibilityRole="button" accessibilityLabel="Send message"
          style={{ width: 48, height: 48, borderRadius: 24, marginBottom: space.xs, backgroundColor: colors.primary, opacity: canSend ? 1 : 0.4, alignItems: 'center', justifyContent: 'center' }}>
          <Send size={20} color={colors.white} />
        </Pressable>
      </View>
    </View>
  ) : (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', minHeight: 48 }}>
      <Lock size={16} color={colors.textSecondary} />
      <AppText variant="small" color="textSecondary" style={{ marginLeft: space.sm }}>{src.closedText}</AppText>
    </View>
  );

  return (
    <Screen title={name} subtitle={params.name ? src.peerLabel : src.aboutLabel} onBack={() => navigation.goBack()} right={callBtn} scroll={false} padded={false} bottom={footer}>
      {loading ? (
        <View style={{ padding: space.lg }}>
          <Skeleton width="60%" height={44} />
          <Skeleton width="45%" height={44} style={{ alignSelf: 'flex-end', marginTop: space.md }} />
          <Skeleton width="55%" height={44} style={{ marginTop: space.md }} />
        </View>
      ) : error && !msgs.length ? (
        <ErrorState message={error?.message || 'Could not open the chat.'} offline={error?.status === 0} onRetry={() => { setLoading(true); load(); }} />
      ) : (
        <ScrollView ref={list} style={{ flex: 1 }} contentContainerStyle={{ padding: space.lg }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {!msgs.length ? (
            <EmptyState icon={MessageCircle} title={open ? `Message ${name}` : 'No messages'} message={open ? 'Tap a quick message below or write your own.' : 'There were no messages here.'} />
          ) : null}
          {msgs.map(m => (
            <View key={m.id} style={{ marginBottom: space.md, alignItems: m.fromMe ? 'flex-end' : 'flex-start' }}>
              {(() => {
                // a bubble is plain text; only one that could not be sent is a button (the kit dims a disabled button, so it is not used for the rest)
                const bubble = {
                  maxWidth: '80%', paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.lg,
                  backgroundColor: m.fromMe ? colors.primary : colors.surface, borderWidth: m.fromMe ? 0 : 1, borderColor: m.status === 'failed' ? colors.danger : colors.border,
                };
                const body = <AppText variant="body" color={m.fromMe ? colors.white : 'text'}>{m.text}</AppText>;
                return m.status === 'failed' ? (
                  <Pressable onPress={() => deliver(m)} accessibilityLabel={`Not sent: ${m.text}. Tap to retry`} style={[bubble, { borderWidth: 1 }]}>{body}</Pressable>
                ) : (
                  <View accessible accessibilityLabel={m.text} style={bubble}>{body}</View>
                );
              })()}
              <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: space.xxs }}>
                {m.status === 'failed' ? (
                  <>
                    <AlertCircle size={13} color={colors.danger} />
                    <AppText variant="small" color="danger" style={{ marginLeft: space.xs }}>{`${m.error || 'Not sent'} · Tap to retry`}</AppText>
                  </>
                ) : (
                  <>
                    <AppText variant="small" color="textMuted" style={{ marginRight: space.xs }}>{m.status === 'sending' ? 'Sending' : timeLabel(m.at)}</AppText>
                    {m.fromMe ? (m.status === 'sending' ? <Clock size={13} color={colors.textMuted} /> : m.readAt ? <CheckCheck size={14} color={colors.success} /> : <Check size={14} color={colors.textMuted} />) : null}
                  </>
                )}
              </View>
            </View>
          ))}
        </ScrollView>
      )}
    </Screen>
  );
}
