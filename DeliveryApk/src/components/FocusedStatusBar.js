import React, { useContext, useEffect, useState } from 'react';
import { StatusBar } from 'react-native';
import { NavigationContext } from '@react-navigation/native';

/**
 * A StatusBar that only counts while its screen is the one in front. React Native keeps every mounted StatusBar in one stack and the LAST
 * mounted wins, so with tabs that stay mounted a screen opened later (Wallet) would keep its colour over Home (light icons on a light map).
 * Outside a navigator (sign-in) it simply always counts.
 */
export default function FocusedStatusBar(props) {
  const nav = useContext(NavigationContext);
  const [focused, setFocused] = useState(nav ? nav.isFocused() : true);
  useEffect(() => {
    if (!nav) return undefined;
    setFocused(nav.isFocused());
    const a = nav.addListener('focus', () => setFocused(true));
    const b = nav.addListener('blur', () => setFocused(false));
    return () => { a(); b(); };
  }, [nav]);
  return focused ? <StatusBar backgroundColor="transparent" translucent {...props} /> : null;
}
