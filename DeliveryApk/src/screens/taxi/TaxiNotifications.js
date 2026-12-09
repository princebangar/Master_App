import React, { useCallback, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Bell, BellOff, Trash2 } from 'lucide-react-native';
import { radius, space, useTheme } from '../../theme';
import { clearTaxiNotifications, deleteTaxiNotification, fetchTaxiNotifications } from '../../api/taxi';
import { dateTimeLabel } from '../../utils/format';
import { errorText } from '../../utils/errorText';
import AppText from '../../components/AppText';
import Button from '../../components/Button';
import Card from '../../components/Card';
import Pressable from '../../components/Pressable';
import Screen from '../../components/Screen';
import { EmptyState, ErrorState } from '../../components/States';

/** The inbox of a taxi / parcel driver: news about the account, payouts, missed requests. A bin on each row and "Clear all". */
export default function TaxiNotifications({ navigation }) {
  const { colors } = useTheme();
  const [items, setItems] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(async () => {
    try { const d = await fetchTaxiNotifications(); setItems(d?.items || d?.results || []); setError(null); } catch (e) { setError(e); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const remove = async id => { setItems(list => (list || []).filter(n => String(n.id || n._id) !== String(id))); try { await deleteTaxiNotification(id); } catch { load(); } };
  const clear = async () => { setItems([]); try { await clearTaxiNotifications(); } catch { load(); } };
  return (
    <Screen title="Notifications" onBack={() => navigation.goBack()} onRefresh={load} right={items?.length ? <Button title="Clear all" variant="ghost" size="sm" full={false} onPress={clear} /> : null}>
      {error && !items ? <ErrorState offline={error.status === 0} message={errorText(error)} onRetry={load} /> : null}
      {items && items.length === 0 ? <EmptyState icon={BellOff} title="Nothing new" message="News about your account and payouts shows up here." /> : null}
      {(items || []).map(n => (
        <Card key={String(n.id || n._id)} style={{ marginBottom: space.sm }}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
            <View style={{ width: 36, height: 36, borderRadius: radius.md, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}><Bell size={18} color={colors.primary} /></View>
            <View style={{ flex: 1 }}>
              <AppText variant="bodyStrong">{n.title}</AppText>
              {n.message ? <AppText variant="small" color="textSecondary">{n.message}</AppText> : null}
              <AppText variant="caption" color="textMuted" style={{ marginTop: space.xs }}>{dateTimeLabel(n.createdAt)}</AppText>
            </View>
            <Pressable accessibilityLabel="Remove" onPress={() => remove(n.id || n._id)} style={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}><Trash2 size={18} color={colors.textMuted} /></Pressable>
          </View>
        </Card>
      ))}
    </Screen>
  );
}
