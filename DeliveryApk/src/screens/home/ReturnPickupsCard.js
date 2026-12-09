import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { ChevronRight, Undo2 } from 'lucide-react-native';
import { space, useTheme, verticalColor } from '../../theme';
import { useAuth } from '../../context/AuthContext';
import { fetchCurrentReturn, fetchReturnPickups } from '../../api/rider';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Card from '../../components/Card';
import Pressable from '../../components/Pressable';

/**
 * Quick Commerce return pickups on Home. Only a rider who is linked to QC and has QC switched on sees it, and only when there is
 * something to show: a return in hand (always shown, so it cannot be forgotten) or pickups offered to them. Opens the pickups screen.
 * A failed check shows nothing (the screen itself has the error state).
 */
export default function ReturnPickupsCard({ navigation }) {
  const { colors } = useTheme();
  const { verticals, enabledVerticals } = useAuth();
  const on = verticals.includes('qc') && enabledVerticals.includes('qc');
  const [info, setInfo] = useState({ current: false, offers: 0 });
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const check = useCallback(async () => {
    try {
      const [c, a] = await Promise.all([fetchCurrentReturn(), fetchReturnPickups()]);
      if (live.current) setInfo({ current: Boolean(c?.return), step: c?.return?.status, offers: (a?.returns || []).length });
    } catch { /* keep the last answer */ }
  }, []);

  useFocusEffect(useCallback(() => {
    if (!on) { setInfo({ current: false, offers: 0 }); return undefined; }
    check();
    const t = setInterval(check, 20000);
    return () => clearInterval(t);
  }, [on, check]));

  if (!on || (!info.current && !info.offers)) return null;
  const vc = verticalColor(colors, 'qc');
  const title = info.current ? (info.step === 'picked_up' ? 'Return: drop at the store' : 'Return: collect from customer') : `${info.offers} return pickup${info.offers > 1 ? 's' : ''} waiting`;
  return (
    <Pressable accessibilityLabel="Open return pickups" onPress={() => navigation.navigate('ReturnPickups')} style={{ marginTop: space.md }}>
      <Card style={{ borderWidth: 1, borderColor: vc.fg }}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <View style={{ flex: 1 }}>
            <Badge label={info.current ? 'Return in progress' : 'Return pickup'} tone="qc" icon={Undo2} />
            <AppText variant="bodyStrong" style={{ marginTop: space.sm }} numberOfLines={1}>{title}</AppText>
            <AppText variant="small" color="textSecondary">Tap to open</AppText>
          </View>
          <ChevronRight size={22} color={colors.textSecondary} />
        </View>
      </Card>
    </Pressable>
  );
}
