import React, { useCallback, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Headset, Plus } from 'lucide-react-native';
import { space } from '../../theme';
import { createTaxiTicket, fetchTaxiTicket, fetchTaxiTickets, replyTaxiTicket } from '../../api/taxi';
import { useToast } from '../../context/ToastContext';
import { dateTimeLabel } from '../../utils/format';
import { errorText } from '../../utils/errorText';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import Card from '../../components/Card';
import Field from '../../components/Field';
import Pressable from '../../components/Pressable';
import Screen from '../../components/Screen';
import Sheet from '../../components/Sheet';
import { EmptyState, ErrorState } from '../../components/States';

const TONE = { pending: 'warning', assigned: 'info', closed: 'neutral' };
const codeOf = t => t?.ticketCode || t?.code || t?.ticketId || '';

/** Talk to the support team: raise a request, read the answers, reply. */
export default function TaxiSupport({ navigation }) {
  const { toast } = useToast();
  const [tickets, setTickets] = useState(null);
  const [error, setError] = useState(null);
  const [compose, setCompose] = useState(false);
  const [form, setForm] = useState({ title: '', description: '' });
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState(null);
  const [reply, setReply] = useState('');

  const load = useCallback(async () => {
    try { const d = await fetchTaxiTickets(); setTickets(d?.results || d?.tickets || []); setError(null); } catch (e) { setError(e); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const create = async () => {
    if (busy) return;
    if (form.title.trim().length < 3 || form.description.trim().length < 5) { setFormError('Add a short title and tell us what happened.'); return; }
    setBusy(true); setFormError('');
    try { await createTaxiTicket({ title: form.title.trim(), description: form.description.trim() }); setCompose(false); setForm({ title: '', description: '' }); toast({ type: 'success', title: 'Sent to support' }); load(); } catch (e) { setFormError(errorText(e)); } finally { setBusy(false); }
  };
  const open = async code => {
    try { const d = await fetchTaxiTicket(code); setDetail(d?.ticket || d); } catch (e) { toast({ type: 'error', title: 'Could not open', message: errorText(e) }); }
  };
  const send = async () => {
    if (busy || !reply.trim() || !detail) return;
    setBusy(true);
    try { const code = codeOf(detail); await replyTaxiTicket(code, reply.trim()); setReply(''); await open(code); } catch (e) { toast({ type: 'error', title: 'Could not send', message: errorText(e) }); } finally { setBusy(false); }
  };

  return (
    <Screen title="Support" subtitle="We usually reply within a day" onBack={() => navigation.goBack()} onRefresh={load} bottom={<Button title="New request" icon={Plus} onPress={() => { setFormError(''); setCompose(true); }} />}>
      {error && !tickets ? <ErrorState offline={error.status === 0} message={errorText(error)} onRetry={load} /> : null}
      {tickets && tickets.length === 0 ? <EmptyState icon={Headset} title="No requests yet" message="Tell us about a trip, a payment or your account." /> : null}
      {(tickets || []).map(t => (
        <Pressable key={codeOf(t) || t.id} accessibilityLabel={`Request ${codeOf(t)}`} onPress={() => open(codeOf(t))} style={{ marginBottom: space.sm }}>
          <Card>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <View style={{ flex: 1 }}><AppText variant="bodyStrong" numberOfLines={1}>{t.title}</AppText><AppText variant="small" color="textSecondary">{codeOf(t)} · {dateTimeLabel(t.createdAt)}</AppText></View>
              <Badge label={t.status} tone={TONE[t.status] || 'neutral'} />
            </View>
          </Card>
        </Pressable>
      ))}
      <Sheet visible={compose} onClose={() => !busy && setCompose(false)} title="New request" footer={<Button title="Send" loading={busy} loadingTitle="Sending…" onPress={create} />}>
        {formError ? <AppText variant="small" color="danger" style={{ marginBottom: space.md }}>{formError}</AppText> : null}
        <Field label="Title" value={form.title} onChangeText={t => setForm(f => ({ ...f, title: t }))} editable={!busy} />
        <Field label="What happened?" multiline value={form.description} onChangeText={t => setForm(f => ({ ...f, description: t }))} editable={!busy} />
      </Sheet>
      <Sheet visible={Boolean(detail)} onClose={() => setDetail(null)} title={detail?.title || ''} subtitle={codeOf(detail)} footer={detail && detail.status !== 'closed' ? <Button title="Send reply" loading={busy} loadingTitle="Sending…" onPress={send} disabled={!reply.trim()} /> : null}>
        {detail ? (
          <View>
            {(detail.messages || []).filter(m => !m.internal).map((m, i) => (
              <View key={m.id || i} style={{ marginBottom: space.md }}>
                <AppText variant="caption" color="textMuted">{m.senderRole === 'admin' ? 'Support' : 'You'} · {dateTimeLabel(m.createdAt)}</AppText>
                <AppText variant="body">{m.message}</AppText>
              </View>
            ))}
            {detail.status !== 'closed' ? <Field label="Your reply" multiline value={reply} onChangeText={setReply} editable={!busy} style={{ marginTop: space.md }} /> : <AppText variant="small" color="textSecondary">This request is closed.</AppText>}
          </View>
        ) : null}
      </Sheet>
    </Screen>
  );
}
