import React, { useRef, useState } from 'react';
import { Linking, TouchableOpacity, View } from 'react-native';
import AppText from '../../components/AppText';
import { Navigation, Phone } from 'lucide-react-native';
import { useTheme } from '../../theme';
import { fs, fw } from '../../theme/typography';
import { useToast } from '../../context/ToastContext';
import * as worker from '../../api/worker';
import { Button, Field, GhostButton } from '../auth/ui';

// a whole amount stays whole (₹599); any other keeps both paise digits (₹119.80, never ₹119.8)
const rupees = n => { const v = Math.round((Number(n) || 0) * 100) / 100; return `₹${v.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 })}`; };
const when = j => (j.instant ? 'Now' : `${new Date(j.scheduledFor).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}${j.scheduledUntil ? ` - ${new Date(j.scheduledUntil).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}` : ''}`); // the customer's arrival window
const STEP = {
  cancelled: 'Cancelled by the customer',
  completed: 'Job done, waiting for payment',
  accepted: 'Accepted', on_the_way: 'On the way', arrived: 'At the address', in_progress: 'Work in progress', work_done: 'Waiting for the completion code',
};

/**
 * One job the worker holds, with the one thing to do next:
 *   accepted -> "I am on the way" -> "I have arrived" -> the customer's START code -> (extra work, optional) -> "Work finished"
 *   -> the customer's COMPLETION code -> done.
 * Every button locks while its request runs (a double tap sends once). The server answers with the job as it is, and that is what is shown,
 * so a step another device already did, or the customer's answer on an extra, never leaves this card out of date.
 * `onJob(job)` hands the new state up (the list drops a completed job).
 */
export default function JobCard({ job, onJob, onHelp, plain = false }) {
  const { colors } = useTheme();
  const { showToast } = useToast();
  const [busy, setBusy] = useState('');
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');
  const [adding, setAdding] = useState(false);
  const [giving, setGiving] = useState(false); // the "I cannot do this job" form is open
  const [why, setWhy] = useState('');
  const [whyError, setWhyError] = useState('');
  const [extra, setExtra] = useState({ title: '', amount: '' });
  const [extraError, setExtraError] = useState('');
  const [extraField, setExtraField] = useState('title'); // which of the two extra-work fields the message is about
  const inFlight = useRef(false);

  const run = async (name, fn, { after } = {}) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(name);
    try {
      const next = await fn();
      onJob(next);
      after?.(next);
    } catch (e) {
      const m = e?.message || 'Please try again.';
      if (/code/i.test(m) && (job.status === 'arrived' || job.status === 'work_done')) setCodeError(m);
      else showToast({ type: 'error', title: 'Could not do that', message: m, duration: 4500 });
    } finally {
      inFlight.current = false;
      setBusy('');
    }
  };

  const submitCode = (name, fn) => {
    if (!/^\d{4}$/.test(code)) { setCodeError('The code is 4 digits.'); return; }
    setCodeError('');
    run(name, () => fn(job.id, code), { after: () => setCode('') });
  };
  const submitExtra = () => {
    const title = extra.title.trim();
    if (title.length < 3) { setExtraField('title'); return setExtraError('Say what the extra work is.'); }
    if (!/^\d{1,6}(\.\d{1,2})?$/.test(extra.amount.trim()) || Number(extra.amount) <= 0) { setExtraField('amount'); return setExtraError('Enter the amount in rupees.'); }
    setExtraError('');
    run('extra', () => worker.addExtra(job.id, title, extra.amount.trim()), { after: () => { setExtra({ title: '', amount: '' }); setAdding(false); } });
  };

  const text = { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 3 };
  const pending = (job.extras || []).some(e => e.status === 'pending');
  const approvedTotal = job.extrasTotal;

  return (
    // `plain`: the card sits in a box of its own (the Bookings lists), so no divider line above it
    <View style={plain ? null : { marginTop: 14, paddingTop: 14, borderTopWidth: 1, borderTopColor: colors.cardBorder }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <AppText style={{ color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold, flex: 1 }}>{`${job.service.name}${job.quantity > 1 ? ` x${job.quantity}` : ''}`}</AppText>
        <AppText style={{ color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold }}>{rupees(job.finalTotal)}</AppText>
      </View>
      <AppText style={text}>{`${when(job)} · ${job.number}`}</AppText>
      <AppText style={[text, { color: colors.primary, fontWeight: fw.semibold }]}>{STEP[job.status] || job.status}</AppText>
      <AppText style={text}>{job.address.text}</AppText>
      {!!job.customer && (
        <TouchableOpacity onPress={() => Linking.openURL(`tel:${job.customer.phone}`)} accessibilityRole="button" accessibilityLabel={`Call ${job.customer.name}`} hitSlop={8}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6, minHeight: 44 }}>
          <Phone color={colors.primary} size={16} />
          <AppText style={{ color: colors.primary, fontSize: fs.secondary, fontWeight: fw.semibold }}>{`${job.customer.name || 'Customer'} · ${job.customer.phone}`}</AppText>
        </TouchableOpacity>
      )}

      {['accepted', 'on_the_way', 'arrived'].includes(job.status) && (
        <TouchableOpacity
          onPress={() => Linking.openURL(`geo:${job.address.lat},${job.address.lng}?q=${job.address.lat},${job.address.lng}`).catch(() => showToast({ type: 'error', title: 'No maps app', message: 'Install a maps app to get directions.', duration: 3500 }))}
          accessibilityRole="button" accessibilityLabel="Open the address in a maps app" hitSlop={8}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 }}>
          <Navigation color={colors.primary} size={16} />
          <AppText style={{ color: colors.primary, fontSize: fs.secondary, fontWeight: fw.semibold }}>Get directions</AppText>
        </TouchableOpacity>
      )}

      {(job.extras || []).length > 0 && (
        <View style={{ marginTop: 6 }}>
          {job.extras.map(e => (
            <View key={e.id} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 4 }}>
              <AppText style={{ color: colors.text, fontSize: fs.secondary, flex: 1 }}>{`${e.title} · ${rupees(e.amount)}`}</AppText>
              <AppText style={{ color: e.status === 'approved' ? colors.success : e.status === 'pending' ? colors.warning : colors.textMuted, fontSize: fs.meta, fontWeight: fw.semibold, marginHorizontal: 8 }}>
                {e.status === 'pending' ? 'Waiting for customer' : e.status === 'rejected' ? 'Declined' : e.status === 'withdrawn' ? 'Taken back' : 'Approved'}
              </AppText>
              {e.status === 'pending' && job.status === 'in_progress' ? (
                <TouchableOpacity onPress={() => run(`w-${e.id}`, () => worker.withdrawExtra(job.id, e.id))} disabled={!!busy} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Take back ${e.title}`}>
                  <AppText style={{ color: colors.danger, fontSize: fs.meta, fontWeight: fw.semibold }}>Take back</AppText>
                </TouchableOpacity>
              ) : null}
            </View>
          ))}
          {approvedTotal > 0 && <AppText style={[text, { color: colors.text, fontWeight: fw.semibold }]}>{`Extras approved: ${rupees(approvedTotal)}`}</AppText>}
        </View>
      )}

      {job.status === 'cancelled' && job.cancelFee && job.payment?.status === 'pending' && (
        <View>
          <AppText style={[text, { marginTop: 8 }]}>{`The customer cancelled after you had set off. Their cancellation fee is ${rupees(job.finalTotal)}. They can pay it in the app, or give you cash.`}</AppText>
          <Button title={`I collected ${rupees(job.finalTotal)} in cash`} loadingTitle="Please wait..." onPress={() => run('cash', () => worker.cashCollected(job.id))} loading={busy === 'cash'} disabled={!!busy} />
        </View>
      )}
      {['accepted', 'on_the_way', 'arrived'].includes(job.status) && (
        giving ? (
          <View>
            <AppText style={[text, { marginTop: 10 }]}>The job goes to another professional. The customer is not charged. It counts against you if you do this often.</AppText>
            <Field label="Why can you not do it?" value={why} onChangeText={t => { setWhy(t); setWhyError(''); }} maxLength={200} error={whyError} />
            <Button title="Give the job back" loadingTitle="Please wait..." onPress={() => { if (why.trim().length < 3) return setWhyError('Say why, in a few words.'); run('giveback', async () => { await worker.cancelJob(job.id, why.trim()); return { ...job, status: 'cancelled', cancelFee: null, finalTotal: 0, payment: { status: 'paid' } }; }); }} loading={busy === 'giveback'} disabled={!!busy} />
            <GhostButton title="Keep the job" onPress={() => { setGiving(false); setWhyError(''); }} disabled={!!busy} />
          </View>
        ) : (
          <GhostButton title="I cannot do this job" onPress={() => setGiving(true)} disabled={!!busy} />
        )
      )}

      {job.status === 'completed' && job.payment?.status === 'pending' && (
        <View>
          <AppText style={[text, { marginTop: 8 }]}>{`Total ${rupees(job.finalTotal)}. The customer can pay in the app, or give you cash.`}</AppText>
          <Button title={`I collected ${rupees(job.finalTotal)} in cash`} loadingTitle="Please wait..." onPress={() => run('cash', () => worker.cashCollected(job.id))} loading={busy === 'cash'} disabled={!!busy} />
        </View>
      )}
      {job.status === 'accepted' && <Button title="I am on the way" loadingTitle="Please wait..." onPress={() => run('otw', () => worker.onTheWay(job.id))} loading={busy === 'otw'} disabled={!!busy} />}
      {job.status === 'on_the_way' && <Button title="I have arrived" loadingTitle="Please wait..." onPress={() => run('arr', () => worker.arrived(job.id))} loading={busy === 'arr'} disabled={!!busy} />}

      {(job.status === 'arrived' || job.status === 'work_done') && (
        <View>
          <AppText style={[text, { marginTop: 10 }]}>{job.status === 'arrived' ? 'Ask the customer for the START code shown in their app.' : 'Ask the customer for the COMPLETION code shown in their app.'}</AppText>
          <Field label="4-digit code" value={code} onChangeText={t => { setCode(t.replace(/\D/g, '').slice(0, 4)); setCodeError(''); }} kind="int" maxLength={4} error={codeError} />
          <Button
            title={job.status === 'arrived' ? 'Start work' : 'Complete job'} loadingTitle="Checking..."
            onPress={() => (job.status === 'arrived' ? submitCode('start', worker.startWork) : submitCode('complete', worker.completeJob))}
            loading={busy === 'start' || busy === 'complete'} disabled={!!busy || code.length !== 4}
          />
        </View>
      )}

      {job.status === 'in_progress' && (
        <View>
          {adding ? (
            <View>
              <Field label="Extra work" value={extra.title} onChangeText={t => { setExtra(x => ({ ...x, title: t })); setExtraError(''); }} maxLength={100} error={extraField === 'title' ? extraError : ''} />
              <Field label="Amount (₹)" value={extra.amount} onChangeText={t => { setExtra(x => ({ ...x, amount: t })); setExtraError(''); }} kind="decimal" error={extraField === 'amount' ? extraError : ''} />
              <Button title="Ask the customer to approve" loadingTitle="Sending..." onPress={submitExtra} loading={busy === 'extra'} disabled={!!busy} />
              <GhostButton title="Cancel" onPress={() => { setAdding(false); setExtraError(''); }} disabled={!!busy} />
            </View>
          ) : (
            <Button mode="outlined" title="Add extra work" onPress={() => setAdding(true)} disabled={!!busy} />
          )}
          {!adding && (
            <>
              {pending && <AppText style={[text, { marginTop: 8 }]}>Waiting for the customer to answer the extra work.</AppText>}
              <Button title="Work finished" loadingTitle="Please wait..." onPress={() => run('done', () => worker.workDone(job.id))} loading={busy === 'done'} disabled={!!busy || pending} />
            </>
          )}
        </View>
      )}
      {onHelp ? <GhostButton title="Need help with this job?" onPress={() => onHelp(job)} disabled={!!busy} /> : null}
    </View>
  );
}
