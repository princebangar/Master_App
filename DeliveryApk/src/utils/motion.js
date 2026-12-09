import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

/** True when the phone asks for less motion (Android "Remove animations"). Animations then jump to their end state instead. */
export function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled?.().then(v => { if (live) setReduced(Boolean(v)); }).catch(() => {});
    const sub = AccessibilityInfo.addEventListener?.('reduceMotionChanged', v => setReduced(Boolean(v)));
    return () => { live = false; sub?.remove?.(); };
  }, []);
  return reduced;
}
