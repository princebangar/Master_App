import React, { useCallback, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Camera, FileCheck, ImageIcon } from 'lucide-react-native';
import { radius, space, useTheme } from '../../theme';
import { fetchDriver, taxiDocumentTemplates, uploadTaxiDocument } from '../../api/taxi';
import { useToast } from '../../context/ToastContext';
import { errorText } from '../../utils/errorText';
import { pickPhotoDataUrl } from '../../utils/pickPhoto';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Card from '../../components/Card';
import Pressable from '../../components/Pressable';
import Screen from '../../components/Screen';
import { EmptyState, ErrorState } from '../../components/States';

const TONE = { approved: 'success', pending: 'warning', rejected: 'danger', declined: 'danger', expired: 'danger', missing: 'neutral' };
const pretty = key => String(key).replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase());

/**
 * Every document the admin asks for, with what is on file: its status, the reason when one was sent back, and a way to send a photo.
 * A document the driver skipped at registration is listed as "missing" so it can still be added here.
 */
export default function TaxiDocuments({ navigation }) {
  const { colors } = useTheme();
  const { toast } = useToast();
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [busyKey, setBusyKey] = useState('');

  const load = useCallback(async () => {
    try {
      const [me, tpl] = await Promise.all([fetchDriver(), taxiDocumentTemplates().catch(() => ({ results: [] }))]);
      const onFile = me?.documents || {};
      const list = [];
      const seen = new Set();
      for (const t of tpl?.results || []) {
        for (const f of t.fields || []) {
          seen.add(f.key);
          list.push({ key: f.key, label: f.label || pretty(f.key), required: Boolean(t.is_required), ...(onFile[f.key] || { status: 'missing' }) });
        }
      }
      for (const [key, d] of Object.entries(onFile)) if (!seen.has(key)) list.push({ key, label: pretty(key), ...d });
      setRows(list); setError(null);
    } catch (e) { setError(e); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const send = async (key, source) => {
    if (busyKey) return;
    const p = await pickPhotoDataUrl(source); if (!p) return;
    setBusyKey(key);
    try { await uploadTaxiDocument(key, { document: { dataUrl: p.dataUrl } }); toast({ type: 'success', title: 'Sent for review' }); await load(); } catch (e) { toast({ type: 'error', title: 'Could not send', message: errorText(e) }); } finally { setBusyKey(''); }
  };

  return (
    <Screen title="Documents" subtitle="What we have on file" onBack={() => navigation.goBack()} onRefresh={load}>
      {error && !rows ? <ErrorState offline={error.status === 0} message={errorText(error)} onRetry={load} /> : null}
      {rows && rows.length === 0 ? <EmptyState icon={FileCheck} title="No documents are needed" message="If we ask for one later, it will show here." /> : null}
      {(rows || []).map(d => (
        <Card key={d.key} style={{ marginBottom: space.md }}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <View style={{ flex: 1 }}>
              <AppText variant="bodyStrong">{d.label}{d.required ? ' *' : ''}</AppText>
              {d.expiryDate ? <AppText variant="small" color="textSecondary">Expires {d.expiryDate}</AppText> : null}
            </View>
            <Badge label={d.status || 'pending'} tone={TONE[d.status] || 'warning'} />
          </View>
          {(d.reviewNote || d.comment || d.reason) && d.status === 'rejected' ? <AppText variant="small" color="danger" style={{ marginTop: space.sm }}>{d.reviewNote || d.comment || d.reason}</AppText> : null}
          <View style={{ flexDirection: 'row', marginTop: space.md }}>
            {[['camera', Camera, 'Take photo'], ['gallery', ImageIcon, 'Choose photo']].map(([src, Icon, label]) => (
              <Pressable key={src} accessibilityLabel={`${label} for ${d.label}`} disabled={Boolean(busyKey)} onPress={() => send(d.key, src)} style={{ flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: space.md, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, marginRight: space.sm, opacity: busyKey ? 0.5 : 1 }}>
                <Icon size={18} color={colors.primary} />
                <AppText variant="smallStrong" color="primary" style={{ marginLeft: space.xs }}>{busyKey === d.key ? 'Sending…' : label}</AppText>
              </Pressable>
            ))}
          </View>
        </Card>
      ))}
    </Screen>
  );
}
