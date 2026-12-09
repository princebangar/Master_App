import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, TextInput, ScrollView, StyleSheet, KeyboardAvoidingView, Platform, Linking } from 'react-native';
import { useNavigation, useRoute, useIsFocused } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Phone, Send, Check, CheckCheck, Clock, AlertCircle, MessageCircle, Lock } from 'lucide-react-native';
import { radius, useTheme, useThemedStyles } from '../theme';
import Press from '../components/Pressable';
import { Skeleton, ErrorState } from '../components/Kit';
import { newIdempotencyKey } from '../api/client';
import { chatSource } from '../api/chatSource';
import { haptic } from '../utils/haptics';
import { useKeyboardInset } from '../hooks/useKeyboardInset';

/**
 * One-to-one chat with the driver of a ride or the delivery partner of an order, in the Rapido / Uber way: bubbles, ready-made quick
 * messages, and "sent / seen" ticks. Params: { rideId, name, phone, plate } for a ride, { kind: 'order', orderId, vertical, open, name, phone }
 * for an order (api/chatSource.js). Messages come live over the socket; a 6 s refresh is the fallback. A message you send
 * shows at once (a clock), turns into a tick when the server has it, and into "Tap to retry" if it could not be sent: retrying
 * reuses the same id, so it can never arrive twice. When the trip is over the chat stays readable and the input goes away.
 */
const MAX = 500;
const timeOf = ms => {
  const d = new Date(ms);
  const h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h >= 12 ? 'pm' : 'am'}`;
};

export default function RideChatScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const { params } = useRoute();
  const insets = useSafeAreaInsets();
  // Android draws edge to edge: the keyboard would cover the message box, so the footer is lifted above it
  const keyboard = useKeyboardInset();
  const focused = useIsFocused();
  const src = useMemo(() => chatSource(params), [params?.kind, params?.rideId, params?.orderId, params?.vertical, params?.open]); // eslint-disable-line react-hooks/exhaustive-deps
  const chatId = src.id;
  const name = params?.name || src.peerLabel;

  const [msgs, setMsgs] = useState([]); // server messages + the ones still being sent
  const [quick, setQuick] = useState([]);
  const [open, setOpen] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const list = useRef(null);
  // the newest message stays in view when the keyboard opens
  useEffect(() => {
    if (keyboard) list.current?.scrollToEnd({ animated: true });
  }, [keyboard]);
  const focusedRef = useRef(focused);
  focusedRef.current = focused;

  // merge server rows into what we have: the same message (by id, or by the id this phone gave it) is one row
  const merge = useCallback(rows => {
    setMsgs(cur => {
      const out = cur.filter(m => !rows.some(r => r.id === m.id || (r.clientId && r.clientId === m.clientId)));
      return [...out, ...rows].sort((a, b) => a.at - b.at);
    });
  }, []);

  const read = useCallback(() => {
    Promise.resolve().then(src.read).catch(() => {});
  }, [src]);

  const load = useCallback(
    async ({ quiet } = {}) => {
      try {
        const d = await src.list();
        merge(d.messages);
        setQuick(d.quick);
        setOpen(d.open);
        setError('');
        if (d.unread > 0 && focusedRef.current) read();
      } catch (e) {
        if (!quiet) setError(e?.message || 'Could not load the chat.');
      } finally {
        setLoading(false);
      }
    },
    [src, merge, read],
  );

  useEffect(() => {
    load();
    const t = setInterval(() => load({ quiet: true }), 6000);
    const offNew = src.onMessage((row, fromThem) => {
      merge([row]);
      if (fromThem) {
        haptic?.('light');
        if (focusedRef.current) read();
      }
    });
    const offRead = src.onRead(() => {
      const at = Date.now();
      setMsgs(cur => cur.map(x => (x.fromMe && !x.readAt ? { ...x, readAt: at } : x)));
    });
    return () => {
      clearInterval(t);
      offNew();
      offRead();
    };
  }, [chatId, src, load, merge, read]);

  useEffect(() => {
    if (focused) read();
  }, [focused, read]);

  useEffect(() => {
    const t = setTimeout(() => list.current?.scrollToEnd({ animated: true }), 60);
    return () => clearTimeout(t);
  }, [msgs.length]);

  const deliver = useCallback(
    async row => {
      setMsgs(cur => cur.map(m => (m.id === row.id ? { ...m, status: 'sending' } : m)));
      try {
        const saved = await src.send(row.text, row.clientId);
        setMsgs(cur => [...cur.filter(m => m.id !== row.id && m.id !== saved.id), saved].sort((a, b) => a.at - b.at));
      } catch (e) {
        if (e?.status === 409) setOpen(false); // the trip or order ended while typing
        setMsgs(cur => cur.map(m => (m.id === row.id ? { ...m, status: 'failed', error: e?.status === 409 ? src.endedError : e?.message || 'Not sent' } : m)));
      }
    },
    [src],
  );

  const send = useCallback(
    value => {
      const body = String(value ?? '').trim().slice(0, MAX);
      if (!body || !open) return;
      const clientId = newIdempotencyKey();
      const row = { id: `local:${clientId}`, clientId, fromMe: true, text: body, at: Date.now(), readAt: 0, status: 'sending' };
      setMsgs(cur => [...cur, row]);
      haptic?.('light');
      deliver(row);
    },
    [open, deliver],
  );

  const onSend = () => {
    const v = text;
    setText('');
    send(v);
  };

  const rows = useMemo(() => msgs, [msgs]);
  const canSend = open && text.trim().length > 0;

  return (
    <KeyboardAvoidingView style={s.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[s.header, { paddingTop: insets.top + 8 }]}>
        <Press onPress={() => nav.goBack()} accessibilityRole="button" accessibilityLabel="Go back" style={s.back}>
          <ArrowLeft size={22} color={colors.text} />
        </Press>
        <View style={s.avatar}>
          <Text style={s.avatarText}>{name.slice(0, 1).toUpperCase()}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.title} numberOfLines={1}>{name}</Text>
          <Text style={s.sub} numberOfLines={1}>{open ? params?.plate || (params?.name ? src.peerLabel : src.aboutLabel) : src.endedLabel}</Text>
        </View>
        {params?.phone ? (
          <Press feel onPress={() => Linking.openURL(`tel:${params.phone}`)} accessibilityRole="button" accessibilityLabel={`Call ${name}`} style={s.call}>
            <Phone size={20} color={colors.onPrimary} />
          </Press>
        ) : null}
      </View>

      {loading ? (
        <View style={{ padding: 16, gap: 12 }}>
          <Skeleton height={44} width="60%" />
          <Skeleton height={44} width="45%" style={{ alignSelf: 'flex-end' }} />
          <Skeleton height={44} width="55%" />
        </View>
      ) : error && !rows.length ? (
        <ErrorState title="Could not open the chat" body={error} onAction={() => { setLoading(true); load(); }} />
      ) : (
        <ScrollView ref={list} style={{ flex: 1 }} contentContainerStyle={s.list} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {!rows.length ? (
            <View style={s.empty}>
              <View style={s.emptyIcon}>
                <MessageCircle size={28} color={colors.primary} />
              </View>
              <Text style={s.emptyTitle}>{open ? `Say hello to ${name}` : 'No messages'}</Text>
              <Text style={s.emptyBody}>{open ? 'Tap a quick message below or write your own. Your number stays private.' : src.emptyEnded}</Text>
            </View>
          ) : null}
          {rows.map(m => (
            <View key={m.id} style={[s.rowWrap, m.fromMe ? s.rowMine : s.rowTheirs]}>
              <Press
                disabled={m.status !== 'failed'}
                onPress={() => deliver(m)}
                accessibilityRole={m.status === 'failed' ? 'button' : 'text'}
                accessibilityLabel={m.status === 'failed' ? `Not sent: ${m.text}. Tap to retry` : m.text}
                style={[s.bubble, m.fromMe ? s.bubbleMine : s.bubbleTheirs, m.status === 'failed' && s.bubbleFailed]}
              >
                <Text style={[s.bubbleText, m.fromMe && { color: colors.onPrimary }]}>{m.text}</Text>
              </Press>
              <View style={s.meta}>
                {m.status === 'failed' ? (
                  <>
                    <AlertCircle size={13} color={colors.danger} />
                    <Text style={[s.metaText, { color: colors.danger }]}>{m.error || 'Not sent'} · Tap to retry</Text>
                  </>
                ) : (
                  <>
                    <Text style={s.metaText}>{m.status === 'sending' ? 'Sending' : timeOf(m.at)}</Text>
                    {m.fromMe ? (
                      m.status === 'sending' ? (
                        <Clock size={13} color={colors.textSecondary} />
                      ) : m.readAt ? (
                        <CheckCheck size={14} color={colors.success} />
                      ) : (
                        <Check size={14} color={colors.textSecondary} />
                      )
                    ) : null}
                  </>
                )}
              </View>
            </View>
          ))}
        </ScrollView>
      )}

      {open ? (
        <View style={[s.footer, { paddingBottom: (keyboard || insets.bottom) + 8 }]}>
          {quick.length ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={s.quickRow}>
              {quick.map(q => (
                <Press key={q} feel onPress={() => send(q)} accessibilityRole="button" accessibilityLabel={`Send: ${q}`} style={s.quick}>
                  <Text style={s.quickText}>{q}</Text>
                </Press>
              ))}
            </ScrollView>
          ) : null}
          <View style={s.inputRow}>
            <TextInput
              value={text}
              onChangeText={setText}
              placeholder="Type a message"
              placeholderTextColor={colors.textSecondary}
              style={s.input}
              multiline
              maxLength={MAX}
              accessibilityLabel="Message"
            />
            <Press feel disabled={!canSend} onPress={onSend} accessibilityRole="button" accessibilityLabel="Send message" style={[s.sendBtn, !canSend && { opacity: 0.4 }]}>
              <Send size={20} color={colors.onPrimary} />
            </Press>
          </View>
        </View>
      ) : (
        <View style={[s.closed, { paddingBottom: insets.bottom + 12 }]}>
          <Lock size={16} color={colors.textSecondary} />
          <Text style={s.closedText}>{src.closedText}</Text>
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingBottom: 12, backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.borderLight },
    back: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
    avatar: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
    avatarText: { color: colors.onPrimary, fontSize: 18, fontWeight: '700' },
    title: { fontSize: 17, fontWeight: '700', color: colors.text },
    sub: { fontSize: 13, color: colors.textSecondary, marginTop: 1 },
    call: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.success, alignItems: 'center', justifyContent: 'center' },
    list: { padding: 16, gap: 10, flexGrow: 1 },
    empty: { alignItems: 'center', paddingVertical: 48, paddingHorizontal: 24 },
    emptyIcon: { width: 64, height: 64, borderRadius: 32, backgroundColor: colors.chipBg, alignItems: 'center', justifyContent: 'center' },
    emptyTitle: { fontSize: 17, fontWeight: '700', color: colors.text, marginTop: 16 },
    emptyBody: { fontSize: 14, color: colors.textSecondary, textAlign: 'center', marginTop: 6 },
    rowWrap: { maxWidth: '82%' },
    rowMine: { alignSelf: 'flex-end', alignItems: 'flex-end' },
    rowTheirs: { alignSelf: 'flex-start', alignItems: 'flex-start' },
    bubble: { paddingHorizontal: 14, paddingVertical: 10, borderRadius: radius.lg },
    bubbleMine: { backgroundColor: colors.primary, borderBottomRightRadius: radius.xs },
    bubbleTheirs: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderLight, borderBottomLeftRadius: radius.xs },
    bubbleFailed: { opacity: 0.7, borderWidth: 1, borderColor: colors.danger },
    bubbleText: { fontSize: 15, lineHeight: 21, color: colors.text },
    meta: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 3, paddingHorizontal: 4 },
    metaText: { fontSize: 11, color: colors.textSecondary },
    footer: { backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.borderLight, paddingTop: 10 },
    quickRow: { paddingHorizontal: 12, gap: 8, paddingBottom: 10 },
    quick: { minHeight: 40, paddingHorizontal: 14, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.chipBg, alignItems: 'center', justifyContent: 'center' },
    quickText: { fontSize: 14, fontWeight: '600', color: colors.text },
    inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 10, paddingHorizontal: 12 },
    input: { flex: 1, minHeight: 48, maxHeight: 120, paddingHorizontal: 16, paddingVertical: 12, borderRadius: radius.lg, backgroundColor: colors.chipBg, color: colors.text, fontSize: 15 },
    sendBtn: { width: 48, height: 48, borderRadius: 24, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
    closed: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingTop: 14, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.borderLight },
    closedText: { fontSize: 14, color: colors.textSecondary },
  });
