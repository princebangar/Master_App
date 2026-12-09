import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, TouchableOpacity, View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';
import qrcode from 'qrcode-generator';
import { KeyRound, QrCode, Camera, MousePointerClick, RefreshCw } from 'lucide-react-native';
import AppText from '../../components/AppText';
import { useTheme } from '../../theme';
import { useMint } from '../../components/InvKit';
import { fetchPickupCode } from '../../api/restaurant';
import { fs, fw } from '../../theme/typography';

/** The order's QR as SVG, always dark on white so any phone camera can read it. */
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
  const unit = size / (n + 8);
  return (
    <Svg width={size} height={size}>
      <Rect x={0} y={0} width={size} height={size} fill="#FFFFFF" />
      {dark.map(([r, c]) => <Rect key={r * n + c} x={(c + 4) * unit} y={(r + 4) * unit} width={unit + 0.4} height={unit + 0.4} fill="#111827" />)}
    </Svg>
  );
}

const minutesLeft = at => Math.max(0, Math.round((new Date(at).getTime() - Date.now()) / 60000));

/**
 * The pickup check for this order, as the admin set it:
 *   OTP    a 4-digit code to read out to the delivery partner
 *   QR     a QR for the delivery partner to scan
 *   image  nothing to show: the partner photographs the order
 *   direct nothing to show: the partner only confirms
 * The code comes from the server (and is replaced there when it runs out), never made up here.
 */
export default function PickupCodeCard({ ord }) {
  const { colors } = useTheme();
  const MINT = useMint();
  const s = useMemo(() => styles(colors, MINT), [colors, MINT]);
  const method = ord.pickupVerification?.method;
  const [state, setState] = useState({ status: 'idle', pickup: null, message: '' });
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const load = useCallback(async () => {
    if (method !== 'otp' && method !== 'qr') return;
    setState(p => ({ ...p, status: 'loading', message: '' }));
    try {
      const r = await fetchPickupCode(ord._id);
      if (alive.current) setState({ status: 'ready', pickup: r?.pickup || null, message: '' });
    } catch (e) {
      if (alive.current) setState({ status: 'error', pickup: null, message: e?.message || 'Could not load the pickup code.' });
    }
  }, [ord._id, method]);
  useEffect(() => { load(); }, [load, ord.backendStatus]);

  if (!method) return null;

  const Icon = method === 'otp' ? KeyRound : method === 'qr' ? QrCode : method === 'image' ? Camera : MousePointerClick;
  const title = { otp: 'Pickup OTP', qr: 'Pickup QR', image: 'Pickup photo', direct: 'Pickup' }[method];
  const p = state.pickup;

  return (
    <View style={[s.card, { backgroundColor: colors.cardBg }]}>
      <View style={s.head}>
        <View style={s.iconWrap}><Icon color={MINT.main} size={16} /></View>
        <AppText style={[s.title, { color: colors.text }]}>{title}</AppText>
        {(method === 'otp' || method === 'qr') && (
          <TouchableOpacity onPress={load} disabled={state.status === 'loading'} style={s.refresh} accessibilityRole="button" accessibilityLabel="Refresh the pickup code">
            {state.status === 'loading' ? <ActivityIndicator size="small" color={MINT.main} /> : <RefreshCw color={MINT.main} size={15} />}
          </TouchableOpacity>
        )}
      </View>

      {method === 'otp' && p?.code ? (
        <View>
          <AppText style={[s.help, { color: colors.textSecondary }]}>Read this code out to the delivery partner when they collect the order.</AppText>
          <View style={s.digits}>
            {String(p.code).split('').map((d, i) => (
              <View key={i} style={[s.digit, { backgroundColor: MINT.soft }]}><AppText style={[s.digitText, { color: MINT.deep }]}>{d}</AppText></View>
            ))}
          </View>
          {!!p.expiresAt && <AppText style={[s.meta, { color: colors.textMuted }]}>{`Valid for about ${minutesLeft(p.expiresAt)} more minutes. A new code appears if it runs out.`}</AppText>}
        </View>
      ) : null}

      {method === 'qr' && p?.qr ? (
        <View style={{ alignItems: 'center' }}>
          <AppText style={[s.help, { color: colors.textSecondary, alignSelf: 'flex-start' }]}>The delivery partner scans this QR when they collect the order.</AppText>
          <View style={s.qrBox}><Qr value={p.qr} size={200} /></View>
          {!!p.expiresAt && <AppText style={[s.meta, { color: colors.textMuted }]}>{`Valid for about ${minutesLeft(p.expiresAt)} more minutes.`}</AppText>}
        </View>
      ) : null}

      {method === 'image' && <AppText style={[s.help, { color: colors.textSecondary }]}>The delivery partner will take a photo of the order when they collect it. Nothing to enter here.</AppText>}
      {method === 'direct' && <AppText style={[s.help, { color: colors.textSecondary }]}>The delivery partner only confirms the pickup in their app. Nothing to enter here.</AppText>}

      {(method === 'otp' || method === 'qr') && state.status === 'loading' && !p ? <ActivityIndicator style={{ marginVertical: 12 }} color={MINT.main} /> : null}
      {state.status === 'error' ? (
        <View>
          <AppText style={[s.help, { color: colors.danger || '#DC2626' }]}>{state.message}</AppText>
          <TouchableOpacity onPress={load} style={s.retry} accessibilityRole="button"><AppText style={[s.retryText, { color: MINT.main }]}>Try again</AppText></TouchableOpacity>
        </View>
      ) : null}
    </View>
  );
}

const styles = (colors, MINT) =>
  StyleSheet.create({
    card: { borderRadius: 18, padding: 14, marginBottom: 12 },
    head: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
    iconWrap: { width: 28, height: 28, borderRadius: 14, backgroundColor: MINT.soft, alignItems: 'center', justifyContent: 'center' },
    title: { flex: 1, fontSize: fs.section, fontWeight: fw.semibold },
    refresh: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
    help: { fontSize: fs.label, marginBottom: 10 },
    digits: { flexDirection: 'row', justifyContent: 'center', gap: 10 },
    digit: { width: 54, height: 64, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
    digitText: { fontSize: 30, fontWeight: fw.bold },
    meta: { fontSize: fs.meta, marginTop: 10, textAlign: 'center' },
    qrBox: { padding: 8, backgroundColor: '#FFFFFF', borderRadius: 14, borderWidth: 1, borderColor: '#E5E7EB' },
    retry: { alignSelf: 'flex-start', paddingVertical: 8 },
    retryText: { fontSize: fs.secondary, fontWeight: fw.semibold },
  });
