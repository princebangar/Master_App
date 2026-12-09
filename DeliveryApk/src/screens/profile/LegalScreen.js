import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { ScrollText } from 'lucide-react-native';
import { radius, space } from '../../theme';
import { fetchAppConfig, fetchLegal, fetchLegalFlags } from '../../api/rider';
import AppText from '../../components/AppText';
import Card from '../../components/Card';
import Row from '../../components/Row';
import Screen from '../../components/Screen';
import { EmptyState, ErrorState, Skeleton } from '../../components/States';
import { errMsg, isOffline } from './profileKit';

const TITLES = { terms: 'Terms & Conditions', privacy: 'Privacy Policy', refund: 'Refund Policy', cancellation: 'Cancellation Policy', shipping: 'Shipping Policy' };

/** `Legal { kind }` shows one policy (GET /partner-app/legal/:kind). With no kind, lists the policies the admin has written (GET /partner-app/config > legal). */
export default function LegalScreen({ navigation, route }) {
  const initial = route && route.params && route.params.kind ? String(route.params.kind) : null;
  const [kind, setKind] = useState(initial);
  const [state, setState] = useState('loading'); // loading | ready | error
  const [error, setError] = useState(null);
  const [doc, setDoc] = useState(null); // { title, text }
  const [list, setList] = useState([]);
  const [refreshing, setRefreshing] = useState(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const load = useCallback(async () => {
    try {
      if (kind) {
        const d = await fetchLegal(kind);
        if (live.current) { setDoc({ title: (d && d.title) || TITLES[kind] || 'Policy', text: String((d && d.text) || '').trim() }); setState('ready'); }
      } else {
        const c = await fetchLegalFlags();
        const legal = (c && c.legal) || {};
        if (live.current) { setList(Object.keys(TITLES).filter(k => legal[k] === true)); setState('ready'); }
      }
    } catch (e) {
      if (live.current) { setError(e); setState('error'); }
    }
  }, [kind]);

  useEffect(() => { setState('loading'); setDoc(null); load(); }, [load]);
  const onRefresh = async () => { setRefreshing(true); await load(); if (live.current) setRefreshing(false); };
  const back = () => { if (kind && !initial) setKind(null); else navigation.goBack(); };

  const title = kind ? (doc && doc.title) || TITLES[kind] || 'Policy' : 'Policies';

  return (
    <Screen title={title} onBack={back} refreshing={refreshing} onRefresh={onRefresh}>
      {state === 'loading' ? (
        <View>{[0, 1, 2, 3, 4].map(i => <Skeleton key={i} height={16} style={{ marginBottom: space.md, width: i % 2 ? '92%' : '100%' }} />)}</View>
      ) : state === 'error' ? (
        <ErrorState offline={isOffline(error)} message={errMsg(error)} onRetry={() => { setState('loading'); load(); }} />
      ) : kind ? (
        doc && doc.text ? (
          <Card><AppText selectable style={{ lineHeight: 24 }}>{doc.text}</AppText></Card>
        ) : (
          <EmptyState icon={ScrollText} title="Not published yet" message="This page has not been written yet. Please check back later." />
        )
      ) : list.length ? (
        <Card padded={false} style={{ paddingHorizontal: space.lg, borderRadius: radius.lg }}>
          {list.map((k, i) => <Row key={k} icon={ScrollText} title={TITLES[k]} onPress={() => setKind(k)} divider={i < list.length - 1} />)}
        </Card>
      ) : (
        <EmptyState icon={ScrollText} title="Nothing published yet" message="No policy pages are available right now." />
      )}
    </Screen>
  );
}
