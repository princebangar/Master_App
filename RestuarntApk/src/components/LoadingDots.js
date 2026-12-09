import React, { useEffect, useState } from 'react';
import { Text } from 'react-native';

/** "Submitting" -> base text without its own trailing dots, so the moving dots below replace them. */
export const busyBase = t => String(t || '').replace(/(\.\.\.|…)\s*$/, '');

/**
 * The busy text's moving dots (". .. ..."), placed inside a Text. The dots not shown yet keep their space (transparent), so the text never shifts.
 */
export default function LoadingDots() {
  const [n, setN] = useState(1);
  useEffect(() => {
    const id = setInterval(() => setN(v => (v % 3) + 1), 400);
    return () => clearInterval(id);
  }, []);
  return (
    <>
      {'.'.repeat(n)}
      <Text style={{ color: 'transparent' }}>{'.'.repeat(3 - n)}</Text>
    </>
  );
}
