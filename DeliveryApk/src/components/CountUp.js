import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing } from 'react-native';
import { useReducedMotion } from '../utils/motion';
import AppText from './AppText';

/** A number that counts from its previous value to the new one (about 0.5 s). With reduced motion it just shows the new value. */
export default function CountUp({ value, format = v => String(Math.round(v)), duration = 500, ...textProps }) {
  const reduced = useReducedMotion();
  const anim = useRef(new Animated.Value(Number(value) || 0)).current;
  const [shown, setShown] = useState(Number(value) || 0);
  useEffect(() => {
    const id = anim.addListener(({ value: v }) => setShown(v));
    return () => anim.removeListener(id);
  }, [anim]);
  useEffect(() => {
    const to = Number(value) || 0;
    if (reduced) { anim.setValue(to); setShown(to); return undefined; }
    const run = Animated.timing(anim, { toValue: to, duration, easing: Easing.out(Easing.cubic), useNativeDriver: false });
    run.start();
    return () => run.stop();
  }, [value, reduced, duration, anim]);
  return <AppText {...textProps}>{format(shown)}</AppText>;
}
