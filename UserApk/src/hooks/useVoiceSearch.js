import { useCallback, useEffect, useRef, useState } from 'react';
import { ensureMicPermission, micAlreadyGranted, listen, speechErrorFor, speechSupported } from '../utils/speech';

/**
 * Drives one voice search: asks for the microphone, listens, and reports what is happening.
 * status: 'idle' | 'starting' | 'listening' | 'processing' | 'error'
 * `onText(text)` gets the final words. Listening is dropped when the screen goes away.
 */
export function useVoiceSearch({ onText } = {}) {
  const [status, setStatus] = useState('idle');
  const [partial, setPartial] = useState('');
  const [level, setLevel] = useState(0);
  const [error, setError] = useState(null); // { kind, message }
  const [locale, setLocale] = useState('en-IN');
  const session = useRef(null);
  const alive = useRef(true);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  const drop = useCallback(() => {
    session.current?.cancel?.();
    session.current = null;
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      drop();
    };
  }, [drop]);

  const fail = useCallback(
    err => {
      if (!alive.current || err.kind === 'cancelled') return;
      drop();
      setError(err);
      setStatus('error');
    },
    [drop],
  );

  const start = useCallback(
    async (forLocale = locale, askNow = false) => {
      if (!speechSupported()) {
        setError({ kind: 'unsupported', message: 'Voice search is not available on this phone. You can type your search instead.' });
        setStatus('error');
        return;
      }
      drop();
      setError(null);
      setPartial('');
      setLevel(0);
      if (!askNow && !(await micAlreadyGranted())) {
        if (!alive.current) return;
        setError({ kind: 'primer', message: 'Speak a dish or restaurant instead of typing. The microphone is used only while you speak, and nothing is recorded or saved.' });
        setStatus('error');
        return;
      }
      setStatus('starting');
      const perm = await ensureMicPermission();
      if (!alive.current) return;
      if (perm !== 'granted') {
        setError(
          perm === 'blocked'
            ? { kind: 'blocked', message: 'Microphone permission is turned off. Open Settings > Apps > Aodo > Permissions and allow the microphone.' }
            : { kind: 'permission', message: 'Voice search needs the microphone. You can allow it, or type your search instead.' },
        );
        setStatus('error');
        return;
      }
      try {
        session.current = await listen({
          locale: forLocale,
          onStart: () => alive.current && setStatus('listening'),
          onLevel: l => alive.current && setLevel(l),
          onPartial: t => alive.current && setPartial(t),
          onResult: t => {
            if (!alive.current) return;
            drop();
            if (!t) return fail(speechErrorFor(7));
            setPartial(t);
            setStatus('idle');
            onTextRef.current?.(t);
          },
          onError: fail,
          onEnd: () => alive.current && setStatus(s => (s === 'listening' ? 'processing' : s)),
        });
      } catch (e) {
        fail({ kind: 'failed', message: e?.message || 'Voice search did not start. You can try again or type instead.' });
      }
    },
    [locale, drop, fail],
  );

  const stop = useCallback(() => session.current?.stop?.(), []);
  const cancel = useCallback(() => {
    drop();
    setStatus('idle');
    setPartial('');
    setError(null);
  }, [drop]);
  const changeLocale = useCallback(
    id => {
      setLocale(id);
      if (status === 'listening' || status === 'processing') start(id);
    },
    [status, start],
  );

  return { status, partial, level, error, locale, supported: speechSupported(), start, stop, cancel, setLocale: changeLocale };
}
