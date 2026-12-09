import { useEffect, useReducer, useRef, useSyncExternalStore } from 'react';
import { useIsFocused, useNavigation } from '@react-navigation/native';

/**
 * The service ('food' | 'taxi' | 'grocery' | 'services') the customer is browsing on Home. Home writes it when the module tab changes;
 * the bottom tab bar reads it so the bar wears the same colour as the page. It keeps its value on the other tabs
 * (Orders, Wishlist, Profile), so the bar does not flip colour while moving between them.
 */
let current = 'food';
const listeners = new Set();

export const setActiveService = key => {
  if (!key || key === current) return;
  current = key;
  listeners.forEach(l => l());
};

/** Ask Home to show this service (a screen elsewhere sends the customer back to the one they were in). Home follows it. */
export const requestService = setActiveService;

const subscribe = l => {
  listeners.add(l);
  return () => listeners.delete(l);
};

const read = () => current;

/** Listen without re-rendering: Home follows a requested service from an effect, so a plain switch does not re-run the whole screen. */
export const getActiveService = read;
export const subscribeActiveService = subscribe;
const noSubscribe = () => () => {};

export const useActiveService = () => useSyncExternalStore(subscribe, read, read);

/**
 * The same service, but a tab screen that is not the open one keeps the value it had. Orders / Wishlist stay mounted behind Home, so
 * every Food <-> Rides <-> Dailyneeds switch used to rebuild their whole lists (about 1,200 native views for 47 orders) while nobody was
 * looking, which froze the Home switcher for up to 0.3 s. Now they catch up when their tab is opened.
 * A screen that is not in front does not even listen: holding the old value was not enough, the change still re-ran the whole screen.
 */
export const useFocusedService = () => {
  const nav = useNavigation();
  const [, force] = useReducer(n => n + 1, 0);
  const held = useRef(current);
  const inFront = useRef(nav.isFocused());
  useEffect(() => {
    const catchUp = () => {
      if (held.current !== current) {
        held.current = current;
        force();
      }
    };
    // no state of its own for focus: leaving the screen must not re-render it (that rebuilt the whole Orders list on every tab switch);
    // it only re-renders when the service really changed while it was away, or changes while it is in front
    const offFocus = nav.addListener('focus', () => {
      inFront.current = true;
      catchUp();
    });
    const offBlur = nav.addListener('blur', () => {
      inFront.current = false;
    });
    const offStore = subscribe(() => {
      if (inFront.current) catchUp();
    });
    return () => {
      offFocus();
      offBlur();
      offStore();
    };
  }, [nav]);
  return held.current;
};
