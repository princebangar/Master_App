import { useCallback, useEffect, useRef, useState } from 'react';

const MIN_MS = 700; // shown at least this long: true and false in one render would leave the native Android spinner running for ever
const MAX_MS = 8000; // and never longer than this, whatever the network does

/**
 * Pull-to-refresh state for a list: `const { refreshing, onRefresh } = usePullRefresh(() => [a.reload(), b.reload()])`.
 * The spinner is driven only by the user's pull (not by background reloads), stays 0.7 s at least and 8 s at most, and a second pull
 * while one is running is ignored.
 */
export function usePullRefresh(getJobs) {
  const [refreshing, setRefreshing] = useState(false);
  const busy = useRef(false);
  const alive = useRef(true);
  const jobsRef = useRef(getJobs);
  jobsRef.current = getJobs;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const onRefresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setRefreshing(true);
    try {
      const jobs = [].concat(jobsRef.current() || []).filter(Boolean);
      await Promise.race([
        Promise.allSettled([...jobs, new Promise(r => setTimeout(r, MIN_MS))]),
        new Promise(r => setTimeout(r, MAX_MS)),
      ]);
    } finally {
      busy.current = false;
      if (alive.current) setRefreshing(false);
    }
  }, []);

  return { refreshing, onRefresh };
}
