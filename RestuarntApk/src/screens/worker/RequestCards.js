import React from 'react';
import { ActivityIndicator, View } from 'react-native';
import AppText from '../../components/AppText';
import { CalendarClock, MapPin, Zap } from 'lucide-react-native';
import { radius, useTheme } from '../../theme';
import { fs, fw } from '../../theme/typography';
import { orderAlert } from '../../utils/orderAlert';
import { Button, GhostButton } from '../auth/ui';
import MaterialSwitch from '../../components/MaterialSwitch';
import { rupees, when } from './useWorkerJobs';

/** The online switch (`OnlineSwitch`) and the jobs asked of the worker (`RequestCards`), drawn from the shared state `J` of useWorkerJobs. */
export function OnlineSwitch({ J }) {
  const { colors } = useTheme();
  const card = { backgroundColor: colors.cardBg, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, padding: 16, marginTop: 14 };
  const h = { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold };
  const meta = { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 3 };
  return (
    <View style={[card, { flexDirection: 'row', alignItems: 'center' }]}>
      <View style={{ flex: 1 }}>
        <AppText style={h}>{J.online ? 'You are online' : 'You are offline'}</AppText>
        <AppText style={meta}>{J.online ? 'Jobs near you will reach you, even with the app in the background.' : 'Go online to get jobs near you.'}</AppText>
      </View>
      {J.busy === 'online' ? <ActivityIndicator color={colors.primary} /> : <MaterialSwitch value={J.online} onValueChange={J.toggleOnline} accessibilityLabel="Go online" />}
    </View>
  );
}

// `hideEmpty`: leave out the "no job right now" line (Home does while a job is in hand: it would read as if there were none).
export default function RequestCards({ J, emptyText = 'No job right now. New ones show up here by themselves.', hideEmpty = false }) {
  const { colors } = useTheme();
  const { requests, busy, error, poll, take, pass, online } = J;
  const card = { backgroundColor: colors.cardBg, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, padding: 16, marginTop: 14 };
  const h = { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold };
  const meta = { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 3 };
  return (
    <View>
      {!!error && (
        <View style={card}>
          <AppText style={{ color: colors.danger, fontSize: fs.secondary }}>{error}</AppText>
          <GhostButton title="Try again" onPress={poll} />
        </View>
      )}

      {requests.some(j => j.ring) && <GhostButton title="Stop ringing" onPress={() => orderAlert.stopRinging()} />}

      {requests.map(j => (
        <View key={j.id} style={[card, { borderColor: j.ring ? colors.primary : colors.cardBorder, borderWidth: j.ring ? 1.5 : 1 }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              {j.instant ? <Zap color={colors.primary} size={16} /> : <CalendarClock color={colors.textSecondary} size={16} />}
              <AppText style={{ color: j.instant ? colors.primary : colors.textSecondary, fontSize: fs.label, fontWeight: fw.semibold }}>{j.instant ? 'Instant job' : 'Scheduled job'}</AppText>
            </View>
            <AppText style={h}>{rupees(j.total)}</AppText>
          </View>
          <AppText style={[h, { marginTop: 8 }]}>{`${j.service.name}${j.quantity > 1 ? ` x${j.quantity}` : ''}`}</AppText>
          <AppText style={meta}>{`${when(j)}${j.distanceKm != null ? ` · ${j.distanceKm} km away` : ''}`}</AppText>
          <View style={{ flexDirection: 'row', gap: 6, marginTop: 6 }}>
            <MapPin color={colors.textSecondary} size={14} style={{ marginTop: 1 }} />
            <AppText style={[meta, { flex: 1, marginTop: 0 }]}>{j.address.text}</AppText>
          </View>
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
            <View style={{ flex: 1 }}><Button title="Accept" loadingTitle="Accepting..." onPress={() => take(j)} loading={busy === `a-${j.id}`} disabled={!!busy} /></View>
            <View style={{ flex: 1 }}><Button mode="outlined" title="Pass" onPress={() => pass(j)} loading={busy === `d-${j.id}`} disabled={!!busy} /></View>
          </View>
        </View>
      ))}
      {!error && requests.length === 0 && !(hideEmpty && online) && (
        <View style={card}><AppText style={meta}>{online ? emptyText : 'You are offline. Go online on the Home tab to get new jobs.'}</AppText></View>
      )}
    </View>
  );
}
