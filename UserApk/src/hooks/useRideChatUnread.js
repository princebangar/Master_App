import { useCallback, useEffect, useState } from 'react';
import { useIsFocused } from '@react-navigation/native';
import { listMessages } from '../api/rideChat';
import { on as onRealtime } from '../api/realtime';

/**
 * How many messages from the driver of this ride are still unread (for the badge on the Message button). Loaded when the screen
 * is shown, kept up to date by the server's events, with a slow refresh as the safety net. `enabled` is false while there is no
 * driver or the trip is over.
 */
export function useRideChatUnread(rideId, enabled) {
  const [unread, setUnread] = useState(0);
  const focused = useIsFocused();
  const refresh = useCallback(async () => {
    if (!rideId) return;
    try {
      const d = await listMessages(rideId, { limit: 1 });
      setUnread(d.unread);
    } catch (e) {
      // the badge just stays as it was
    }
  }, [rideId]);
  useEffect(() => {
    if (!enabled || !rideId || !focused) return undefined;
    refresh();
    const offNew = onRealtime('ride:message:new', m => {
      if (m?.rideId === rideId && m.senderRole === 'driver') setUnread(n => n + 1);
    });
    const offRead = onRealtime('ride:message:read', m => {
      if (m?.rideId === rideId && m.by === 'user') setUnread(0);
    });
    const t = setInterval(refresh, 20000);
    return () => {
      offNew();
      offRead();
      clearInterval(t);
    };
  }, [enabled, rideId, focused, refresh]);
  return unread;
}
