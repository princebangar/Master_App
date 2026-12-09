import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';
import qrcode from 'qrcode-generator';
import { Banknote, CircleCheck, QrCode as QrIcon } from 'lucide-react-native';
import { radius, space, useTheme } from '../theme';
import { rupees } from '../utils/format';
import { collectCash, collectQr, paymentStatus } from '../api/rider';
import { errorText } from '../utils/errorText';
import AppText from './AppText';
import Button from './Button';
import Pressable from './Pressable';
import Sheet from './Sheet';

const POLL_MS = 3000;

/** A QR code drawn with SVG. Always dark on white, whatever the app theme, so every phone camera can read it. */
function Qr({ value, size }) {
  const { n, dark } = useMemo(() => {
    const q = qrcode(0, 'M');
    q.addData(value);
    q.make();
    const count = q.getModuleCount();
    const cells = [];
    for (let r = 0; r < count; r += 1) for (let c = 0; c < count; c += 1) if (q.isDark(r, c)) cells.push([r, c]);
    return { n: count, dark: cells };
  }, [value]);
  const unit = size / (n + 8); // 4 modules of quiet zone on each side
  return (
    <Svg width={size} height={size}>
      <Rect x={0} y={0} width={size} height={size} fill="#FFFFFF" />
      {dark.map(([r, c]) => <Rect key={r * n + c} x={(c + 4) * unit} y={(r + 4) * unit} width={unit + 0.4} height={unit + 0.4} fill="#111827" />)}
    </Svg>
  );
}

const mmss = ms => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/**
 * Asked before a cash-on-delivery order is handed over and not yet paid: how is the customer paying?
 *   Cash          the rider collects it and finishes the delivery as before (`onCash`).
 *   Online (QR)   a Razorpay payment link for the order's EXACT total is shown as a QR the customer scans; this screen waits for the
 *                 gateway (not the customer's word) to say it was paid, then the order counts as paid online (`onPaid`).
 * The customer may change their mind: "Pay cash instead" cancels the link first, and is refused if it was already paid (no double payment).
 */
export default function PayOnlineSheet({ visible, order, onClose, onCash, onPaid }) {
  const { colors } = useTheme();
  const [mode, setMode] = useState('choose'); // 'choose' | 'qr'
  const [phase, setPhase] = useState('idle'); // 'idle' | 'creating' | 'waiting' | 'paid' | 'switching'
  const [link, setLink] = useState(null); // { shortUrl, expiresAt }
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now());
  const alive = useRef(true);
  const lock = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const vertical = order?.vertical;
  const id = order?.id;
  const amount = order?.payment?.collect || order?.total || 0;

  // Every time the sheet opens it starts from the choice again.
  useEffect(() => { if (visible) { setMode('choose'); setPhase('idle'); setLink(null); setError(''); } }, [visible]);

  const startQr = useCallback(async () => {
    if (lock.current || !vertical || !id) return;
    lock.current = true; setMode('qr'); setPhase('creating'); setError('');
    try {
      const r = await collectQr(vertical, id);
      if (!alive.current) return;
      if (r?.alreadyPaid) { setPhase('paid'); onPaid?.(); return; }
      if (!r?.shortUrl) throw new Error('The payment link could not be made. Try again.');
      setLink({ shortUrl: r.shortUrl, expiresAt: r.expiresAt ? new Date(r.expiresAt).getTime() : 0 });
      setPhase('waiting');
    } catch (e) {
      if (!alive.current) return;
      setError(errorText(e, 'Could not make the QR code. Check the connection and try again.'));
      setPhase('idle'); setMode('choose');
    } finally { lock.current = false; }
  }, [vertical, id, onPaid]);

  // While the QR is on screen: ask the server every few seconds whether the gateway has the money.
  useEffect(() => {
    if (!visible || mode !== 'qr' || phase !== 'waiting') return undefined;
    let stop = false;
    const tick = setInterval(async () => {
      setNow(Date.now());
      try {
        const r = await paymentStatus(vertical, id);
        if (stop || !alive.current) return;
        if (r?.paid || r?.payment?.status === 'paid') { setPhase('paid'); onPaid?.(); }
      } catch { /* a dropped poll is fine; the next one asks again */ }
    }, POLL_MS);
    return () => { stop = true; clearInterval(tick); };
  }, [visible, mode, phase, vertical, id, onPaid]);

  const expired = phase === 'waiting' && link?.expiresAt && now > link.expiresAt;

  const payCash = async () => {
    if (lock.current) return;
    lock.current = true; setError('');
    // Always take back any QR link first, even from the choice screen: a QR made earlier and left by closing the sheet is
    // still open on the server, and the delivery is refused (PAYMENT_PENDING) until it is cancelled. With no QR open this
    // is a no-op. If the customer has just paid, it is refused and the order counts as paid.
    const fromQr = mode === 'qr';
    setPhase('switching');
    try { await collectCash(vertical, id); } catch (e) {
      lock.current = false;
      if (!alive.current) return;
      if (e?.code === 'ALREADY_PAID' || e?.data?.code === 'ALREADY_PAID') { setMode('qr'); setPhase('paid'); onPaid?.(); return; }
      setPhase(fromQr ? 'waiting' : 'idle');
      setError(errorText(e, 'Could not switch to cash. If the customer already paid, wait a moment and this will show as paid.'));
      return;
    }
    lock.current = false;
    onClose?.();
    onCash?.();
  };

  const locked = phase === 'creating' || phase === 'switching';

  return (
    <Sheet visible={visible} onClose={onClose} locked={locked} title={mode === 'qr' ? 'Customer pays online' : `Collect ${rupees(amount)}`} subtitle={mode === 'qr' ? 'Ask the customer to scan this QR with any UPI app' : 'How is the customer paying?'}>
      {error ? (
        <View style={{ backgroundColor: colors.dangerLight, borderRadius: radius.md, padding: space.md, marginBottom: space.md }}>
          <AppText variant="small" color="danger">{error}</AppText>
        </View>
      ) : null}

      {mode === 'choose' ? (
        <View>
          <Pressable onPress={payCash} accessibilityLabel="Customer pays cash" style={{ flexDirection: 'row', alignItems: 'center', padding: space.lg, borderRadius: radius.lg, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.cardBg, marginBottom: space.md, minHeight: 72 }}>
            <View style={{ width: 48, height: 48, borderRadius: radius.md, backgroundColor: colors.warningLight, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}><Banknote size={24} color={colors.warning} /></View>
            <View style={{ flex: 1 }}>
              <AppText variant="h3">Cash</AppText>
              <AppText variant="small" color="textSecondary">I have collected {rupees(amount)} in cash</AppText>
            </View>
          </Pressable>
          <Pressable onPress={startQr} accessibilityLabel="Customer pays online by QR" style={{ flexDirection: 'row', alignItems: 'center', padding: space.lg, borderRadius: radius.lg, borderWidth: 1.5, borderColor: colors.primary, backgroundColor: colors.primaryLight, minHeight: 72 }}>
            <View style={{ width: 48, height: 48, borderRadius: radius.md, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}><QrIcon size={24} color={colors.white} /></View>
            <View style={{ flex: 1 }}>
              <AppText variant="h3">Online (QR)</AppText>
              <AppText variant="small" color="textSecondary">The customer scans a QR and pays {rupees(amount)} now</AppText>
            </View>
          </Pressable>
          <AppText variant="small" color="textMuted" style={{ marginTop: space.md }}>The order stays cash on delivery. If the customer pays by QR, no cash is taken.</AppText>
        </View>
      ) : null}

      {mode === 'qr' && phase === 'creating' ? (
        <View style={{ alignItems: 'center', paddingVertical: space.x3 }}>
          <ActivityIndicator color={colors.primary} />
          <AppText variant="small" color="textSecondary" style={{ marginTop: space.md }}>Making the QR code…</AppText>
        </View>
      ) : null}

      {mode === 'qr' && (phase === 'waiting' || phase === 'switching') && link ? (
        <View style={{ alignItems: 'center' }}>
          <View style={{ padding: space.sm, backgroundColor: '#FFFFFF', borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, opacity: expired ? 0.25 : 1 }}>
            <Qr value={link.shortUrl} size={240} />
          </View>
          <AppText variant="h2" style={{ marginTop: space.md }}>{rupees(amount)}</AppText>
          {expired ? (
            <AppText variant="small" color="danger" style={{ marginTop: space.xs }}>This QR has expired. Make a new one.</AppText>
          ) : (
            <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: space.xs }}>
              <ActivityIndicator size="small" color={colors.primary} />
              <AppText variant="small" color="textSecondary" style={{ marginLeft: space.sm }}>Waiting for the payment{link.expiresAt ? ` · valid ${mmss(link.expiresAt - now)}` : ''}</AppText>
            </View>
          )}
          {expired ? <Button title="Make a new QR" onPress={startQr} style={{ marginTop: space.lg }} /> : null}
          <Button title="Customer pays cash instead" variant="outline" onPress={payCash} loading={phase === 'switching'} loadingTitle="Switching…" style={{ marginTop: space.lg }} />
        </View>
      ) : null}

      {mode === 'qr' && phase === 'paid' ? (
        <View style={{ alignItems: 'center', paddingVertical: space.xl }}>
          <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: colors.successLight, alignItems: 'center', justifyContent: 'center' }}><CircleCheck size={40} color={colors.success} /></View>
          <AppText variant="h2" style={{ marginTop: space.md }}>Paid {rupees(amount)}</AppText>
          <AppText variant="small" color="textSecondary" style={{ marginTop: space.xs, textAlign: 'center' }}>The customer paid online. Do not take any cash. You can complete the delivery now.</AppText>
          <Button title="Done" onPress={onClose} style={{ marginTop: space.lg }} />
        </View>
      ) : null}
    </Sheet>
  );
}
