import { useCallback, useEffect, useRef, useState } from 'react';
import { searchFood } from '../api/commerce';

const DEBOUNCE_MS = 350;
const MIN_CHARS = 2;
const EMPTY = { rows: [], hasMore: false, page: 1, loading: false, loadingMore: false, error: '', serviceable: true, message: '', forKey: '' };

/**
 * Search dishes and restaurants for a delivery point, as the customer types.
 *  - waits 350 ms after the last key before asking the server (no request per letter), and not at all under 2 letters
 *  - an answer for an older text, place or filter is dropped: the screen never shows results for something no longer typed
 *  - `loadMore` fetches the next page and appends it without repeats
 * Returns { active, rows, loading, loadingMore, error, hasMore, serviceable, message, searched, loadMore, retry }.
 * `searched` is true once the answer for the CURRENT text has arrived, so "no results" is never shown while still waiting.
 */
export function useFoodSearch({ query, point, diet = 'all', enabled = true }) {
  const term = String(query || '').trim();
  const active = enabled && term.length >= MIN_CHARS && !!point;
  const key = `${term.toLowerCase()}|${point?.lat?.toFixed?.(4)},${point?.lng?.toFixed?.(4)}|${diet}`;
  const [state, setState] = useState(EMPTY);
  const [nonce, setNonce] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    if (!active) {
      seq.current += 1;
      setState(EMPTY);
      return undefined;
    }
    const mine = ++seq.current;
    setState(s => ({ ...s, loading: true, error: '', loadingMore: false }));
    const timer = setTimeout(async () => {
      try {
        const r = await searchFood({ q: term, point, diet, page: 1 });
        if (mine !== seq.current) return; // a newer search has started
        setState({ rows: r.rows, hasMore: r.hasMore, page: 1, loading: false, loadingMore: false, error: '', serviceable: r.serviceable, message: r.message, forKey: key });
      } catch (e) {
        if (mine !== seq.current) return;
        setState(s => ({ ...s, loading: false, error: e.message || 'Search failed. Please try again.' }));
      }
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, active, nonce]);

  const loadMore = useCallback(async () => {
    if (!active || state.loading || state.loadingMore || !state.hasMore || state.forKey !== key) return;
    const mine = seq.current;
    const next = state.page + 1;
    setState(s => ({ ...s, loadingMore: true }));
    try {
      const r = await searchFood({ q: term, point, diet, page: next });
      if (mine !== seq.current) return;
      setState(s => {
        const seen = new Set(s.rows.map(x => x.key));
        return { ...s, rows: [...s.rows, ...r.rows.filter(x => !seen.has(x.key))], hasMore: r.hasMore, page: next, loadingMore: false };
      });
    } catch (e) {
      if (mine !== seq.current) return;
      setState(s => ({ ...s, loadingMore: false, error: e.message || 'Could not load more.' }));
    }
  }, [active, state.loading, state.loadingMore, state.hasMore, state.forKey, state.page, key, term, point, diet]);

  return {
    active,
    rows: active ? state.rows : [],
    loading: active && (state.loading || (state.forKey !== key && !state.error)),
    loadingMore: state.loadingMore,
    error: active ? state.error : '',
    hasMore: state.hasMore,
    serviceable: state.serviceable,
    message: state.message,
    searched: active && state.forKey === key && !state.loading,
    loadMore,
    retry: () => setNonce(n => n + 1),
  };
}
