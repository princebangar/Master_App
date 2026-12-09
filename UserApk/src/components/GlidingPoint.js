import React, { useEffect, useRef, useState } from 'react';

const SNAP_METRES = 1000; // a jump this big is a new place (the first fix after a gap), not movement to animate
const MIN_MS = 600;
const MAX_MS = 5000;

const metres = (a, b) => {
  const x = (b.longitude - a.longitude) * Math.cos((a.latitude * Math.PI) / 180);
  const y = b.latitude - a.latitude;
  return Math.sqrt(x * x + y * y) * 111_320;
};

/**
 * Moves a map marker smoothly from where it is to the new position, over about the time since the last one, instead of jumping.
 * `children(coordinate)` draws the marker; only this component re-draws while it glides.
 */
export default function GlidingPoint({ to, children }) {
  const [at, setAt] = useState(to);
  const shown = useRef(to);
  const last = useRef(Date.now());
  const frame = useRef(null);

  useEffect(() => {
    const from = shown.current;
    const target = { latitude: to.latitude, longitude: to.longitude };
    const now = Date.now();
    const ms = Math.min(MAX_MS, Math.max(MIN_MS, now - last.current));
    last.current = now;
    const move = c => { shown.current = c; setAt(c); };
    if (metres(from, target) > SNAP_METRES || metres(from, target) < 1) { move(target); return undefined; }
    const step = () => {
      const k = Math.min(1, (Date.now() - now) / ms);
      move({ latitude: from.latitude + (target.latitude - from.latitude) * k, longitude: from.longitude + (target.longitude - from.longitude) * k });
      if (k < 1) frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame.current);
  }, [to.latitude, to.longitude]);

  return <>{children(at)}</>;
}
