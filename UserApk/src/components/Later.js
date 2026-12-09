import React, { useContext, useEffect, useRef, useState } from 'react';
import { NavigationContext } from '@react-navigation/native';
import { View } from 'react-native';
import { DeferredTheme } from '../theme';

/**
 * Draws its children a moment after the screen has appeared, so a long page paints its top at once and the rest follows in the next
 * frames (instead of mounting every card in one go and freezing the tap). `height` keeps the room so nothing jumps; `delay` staggers
 * several sections one after another. (RN 0.88 has no InteractionManager: two animation frames let the first paint go out first.)
 */
export default function Later({ children, height = 0, delay = 0 }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let t;
    let r2;
    const r1 = requestAnimationFrame(() => {
      r2 = requestAnimationFrame(() => {
        t = setTimeout(() => setReady(true), delay);
      });
    });
    return () => {
      cancelAnimationFrame(r1);
      if (r2) cancelAnimationFrame(r2);
      clearTimeout(t);
    };
  }, [delay]);
  // below the fold: a light/dark switch reaches these sections after the top of the page is drawn (see DeferredTheme)
  return ready ? <DeferredTheme active={false}>{children}</DeferredTheme> : <View style={{ height }} />;
}

/**
 * A list that adds its rows a few at a time (a row costs ~70 ms to draw), so the screen stays responsive while a long list fills in
 * below the fold. Mounts fresh with its parent, so every visit starts small again. `items` may grow (scroll paging): the new ones follow.
 */
export function ProgressiveList({ items, render, start = 1, step = 1, ms = 110, trimOnBlur = false }) {
  const [n, setN] = useState(start);
  // A tab page that is built in the background (preloaded, not yet opened) only draws its first `start` rows; the rest follow once it has
  // been in front for the first time. Otherwise the whole list is drawn when the tab is first opened (Catalog: a 342 ms frame).
  // `trimOnBlur`: half a second after the tab is left, the list goes back to its first rows (and grows again when the tab is reopened):
  // a tab left behind is detached, and re-attaching a fully drawn list was a 180-220 ms frame (Orders, Catalog).
  const nav = useContext(NavigationContext);
  const [seen, setSeen] = useState(() => (nav?.isFocused ? nav.isFocused() : true));
  const [tick, setTick] = useState(0);
  const front = useRef(seen);
  const trimmed = useRef(false);
  useEffect(() => {
    if (!nav?.addListener) return undefined;
    let timer = null;
    front.current = nav.isFocused();
    if (front.current) setSeen(true);
    const offFocus = nav.addListener('focus', () => {
      front.current = true;
      clearTimeout(timer);
      setSeen(true);
      if (trimmed.current) {
        trimmed.current = false;
        setTick(x => x + 1);
      }
    });
    const offBlur = nav.addListener('blur', () => {
      front.current = false;
      if (!trimOnBlur) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        trimmed.current = true;
        setN(start);
      }, 500);
    });
    return () => {
      clearTimeout(timer);
      offFocus();
      offBlur();
    };
  }, [nav, trimOnBlur, start]);
  useEffect(() => {
    if (!seen || !front.current || n >= items.length) return undefined;
    const t = setTimeout(() => setN(c => c + step), ms);
    return () => clearTimeout(t);
  }, [seen, tick, n, items.length, step, ms]);
  return <>{items.slice(0, n).map(render)}</>;
}
