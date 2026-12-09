import React, { useCallback, useMemo, useState } from 'react';
import { View, Text, ScrollView, StyleSheet } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MapPinOff, Search, Wrench } from 'lucide-react-native';
import { radius, useTheme, useThemedStyles } from '../theme';
import { useBottomSpace } from '../utils/safeArea';
import { SearchBox } from '../components/Common';
import { EmptyState, ErrorState, Skeleton } from '../components/Kit';
import VoiceSearchSheet from '../components/VoiceSearchSheet';
import { useAsync } from '../hooks/useAsync';
import { useDeliveryPoint } from '../hooks/useDeliveryPoint';
import { usePullRefresh } from '../hooks/usePullRefresh';
import AppRefreshControl from '../components/AppRefreshControl';
import { listCatalog } from '../api/services';
import { ProgressiveList } from '../components/Later';
import { ServiceCard } from './ServicesScreen';

const keyOf = point => (point ? `${point.lat.toFixed(3)},${point.lng.toFixed(3)}` : 'none');

/**
 * The Services tab of the Services bottom bar ("All Services"): a search (typed or spoken) pinned on top, and under it every
 * service as a card, one to a row.
 */
export default function ServicesCatalogScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const insets = useSafeAreaInsets();
  const { tabTop } = useBottomSpace();
  const where = useDeliveryPoint(true);
  const [q, setQ] = useState('');
  const [voiceOpen, setVoiceOpen] = useState(false);
  const ready = !!where.point || where.status !== 'detecting';
  const pkey = keyOf(where.point);
  const search = q.trim();
  const catalog = useAsync(`services:tab:${pkey}:${search}`, () => listCatalog({ at: where.point, search }), { enabled: ready });
  const pull = usePullRefresh(() => catalog.reload());
  const data = catalog.data;
  const services = useMemo(() => data?.services || [], [data]);
  const notServed = data && data.serviceable === false;

  const openService = useCallback(item => nav.navigate('ServiceDetail', { id: item.id, at: where.point || undefined }), [nav, where.point]);

  const body = () => {
    if (!ready || (catalog.loading && !data)) {
      return [0, 1, 2, 3].map(i => <Skeleton key={i} height={96} rounded={radius.md} style={{ marginTop: 12 }} />);
    }
    if (catalog.error && !data) return <ErrorState compact title="Could not load services" body={catalog.error} onAction={catalog.reload} />;
    if (notServed) return <EmptyState compact icon={MapPinOff} title="Not available here yet" body={data.message || 'We do not offer home services at this location yet.'} />;
    if (!services.length) {
      return (
        <EmptyState
          compact
          icon={search ? Search : Wrench}
          title={search ? 'No service matches' : 'No services yet'}
          body={search ? 'Try another word, like AC, cleaning or plumber.' : 'Services for your area will appear here soon.'}
        />
      );
    }
    // the first cards at once, the rest a few at a time (a tab built in the background draws only the first ones, see ProgressiveList)
    return <ProgressiveList items={services} start={5} step={1} ms={50} trimOnBlur render={item => <ServiceCard key={item.id} service={item} onPress={() => openService(item)} />} />;
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={[s.header, { paddingTop: insets.top + 10 }]}>
        <Text style={s.title} accessibilityRole="header">All Services</Text>
        <SearchBox placeholder="Search for a service" value={q} onChangeText={setQ} onMic={() => setVoiceOpen(true)} micColor={colors.verticals.services.ink} />
      </View>
      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        refreshControl={<AppRefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: tabTop + 130 }}
      >
        {body()}
      </ScrollView>
      <VoiceSearchSheet visible={voiceOpen} onClose={() => setVoiceOpen(false)} onText={setQ} />
    </View>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    header: { paddingHorizontal: 16, paddingBottom: 8, gap: 12 },
    title: { fontSize: 22, fontWeight: '800', color: colors.text, letterSpacing: -0.3 },
  });
