import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { Bell } from 'lucide-react-native';
import { useTheme } from '../theme';
import { useAuth } from '../context/AuthContext';
import { fetchInbox } from '../api/rider';
import { eachVertical } from '../screens/profile/profileKit';
import AppText from './AppText';
import Pressable from './Pressable';

const REFRESH_MS = 60000;

/**
 * The bell in the top bar: opens Notifications and shows how many are unread (Food and Quick Commerce together). The count is
 * fetched when the screen comes to the front, every minute while it is, and when the app returns from the background.
 * `onBrand` = on the coloured gradient (white icon on a translucent disc).
 */
export default function NotificationBell({ onBrand = true, style }) {
  const { colors } = useTheme();
  const navigation = useNavigation();
  const { verticals, taxiOnly } = useAuth();
  const [count, setCount] = useState(0);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const load = useCallback(async () => {
    if (!verticals.length) { setCount(0); return; }
    const rs = await eachVertical(verticals, v => fetchInbox(v, { page: 1, limit: 1 }));
    if (!live.current) return;
    if (rs.every(r => !r.ok)) return; // offline: keep the last number
    setCount(rs.reduce((n, r) => n + (r.ok ? Number(r.value?.unreadCount) || 0 : 0), 0));
  }, [verticals.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  useFocusEffect(useCallback(() => {
    load();
    const t = setInterval(load, REFRESH_MS);
    const sub = AppState.addEventListener('change', s => { if (s === 'active') load(); });
    return () => { clearInterval(t); sub.remove(); };
  }, [load]));

  return (
    <Pressable
      accessibilityLabel={count ? `Notifications, ${count} unread` : 'Notifications'}
      onPress={() => navigation.navigate(taxiOnly ? 'TaxiNotifications' : 'Notifications')} // a taxi-only driver has no Food / QC inbox
      style={[{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: onBrand ? 'rgba(255,255,255,0.18)' : colors.borderLight }, style]}
    >
      <Bell size={20} color={onBrand ? '#FFFFFF' : colors.text} />
      {count > 0 ? (
        <View style={{ position: 'absolute', top: 1, right: 0, minWidth: 17, height: 17, borderRadius: 9, paddingHorizontal: 4, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: onBrand ? 'rgba(0,0,0,0.25)' : colors.surface }}>
          <AppText variant="caption" color="#FFFFFF" style={{ fontSize: 9, lineHeight: 12 }}>{count > 9 ? '9+' : String(count)}</AppText>
        </View>
      ) : null}
    </Pressable>
  );
}
