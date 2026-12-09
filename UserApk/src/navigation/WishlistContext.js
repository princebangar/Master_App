import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { loadPref, savePref } from '../utils/storage';
import { listFavorites, setFavorite } from '../api/commerce';
import { useAuth } from './AuthContext';
import { useToast } from '../components/Kit';

const WishlistContext = createContext(null);

const KEY = 'user.wishlist.v2';

/**
 * Saved restaurants, dishes and products.
 *
 * Signed in: the server holds the list (so it follows the customer to another phone). Each heart updates the screen at once, then
 * tells the server; if the server refuses (or cannot be reached) the heart goes back and a message says so. The device keeps a copy
 * so the list shows instantly at launch and works for a guest.
 * Guest: hearts are kept on the device only; at sign-in whatever was saved is sent to the account, and the account's own list is
 * merged in. Signing out clears the list from the device, so the next person does not see it.
 */
export function WishlistProvider({ children }) {
  const { user } = useAuth();
  const toast = useToast();
  const uid = user ? String(user.id ?? user._id ?? 'u') : '';
  const uidRef = useRef(uid);
  uidRef.current = uid;

  const [items, setItems] = useState([]);
  const itemsRef = useRef(items);
  const ready = useRef(null); // resolves once the copy on the device has been read
  const hadUser = useRef(false);
  const touched = useRef(new Set()); // ids the customer changed since the last sync started
  const chain = useRef(new Map()); // id -> the last server call for it (calls for one id run in order)

  const apply = useCallback(update => {
    itemsRef.current = update(itemsRef.current);
    setItems(itemsRef.current);
    savePref(KEY, itemsRef.current);
  }, []);

  if (!ready.current) {
    ready.current = loadPref(KEY, []).then(saved => {
      if (!itemsRef.current.length && Array.isArray(saved) && saved.length) {
        itemsRef.current = saved;
        setItems(saved);
      }
    });
  }

  // Sign-in (or app launch with a saved session): send what was saved as a guest, then take the account's list.
  useEffect(() => {
    if (!uid) {
      if (hadUser.current) {
        hadUser.current = false;
        touched.current.clear();
        chain.current.clear();
        apply(() => []);
      }
      return undefined;
    }
    hadUser.current = true;
    let alive = true;
    (async () => {
      await ready.current;
      touched.current.clear();
      try {
        const server = await listFavorites();
        if (!alive) return;
        const local = itemsRef.current;
        const onServer = server.ids;
        // saved on this device but not on the account yet: send them up (a dish that no longer exists is dropped)
        const unsent = local.filter(i => !onServer.has(i.id));
        const results = await Promise.all(
          unsent.map(i =>
            setFavorite(i.type, i.id, true).then(
              () => true,
              e => (e?.status === 404 || e?.status === 400 ? false : null), // null: could not tell, keep it and try again next time
            ),
          ),
        );
        if (!alive) return;
        const retry = new Set(unsent.filter((_, n) => results[n] !== false).map(i => i.id));
        const have = new Map(itemsRef.current.map(i => [i.id, i]));
        const fromServer = server.items
          .filter(i => !(touched.current.has(i.id) && !have.has(i.id))) // removed while the list was loading: stays removed
          .map(i => {
            const mine = have.get(i.id);
            return { ...mine, ...i, shop: i.shop || mine?.shop || '', addedAt: mine?.addedAt || 0 };
          });
        const listed = new Set(fromServer.map(i => i.id));
        // newest first: what is only on this device (just saved, or not sent yet), then the account's list
        const onlyHere = itemsRef.current.filter(i => !listed.has(i.id) && (touched.current.has(i.id) || retry.has(i.id)));
        apply(() => [...onlyHere, ...fromServer]);
      } catch (_) {
        /* offline: the copy on the device stays and is synced the next time the app opens */
      }
    })();
    return () => {
      alive = false;
    };
  }, [uid, apply]);

  const isWishlisted = useCallback(id => items.some(item => item.id === id), [items]);

  // Runs the server call for one heart after the previous call for the same id; undoes the heart if the server says no.
  const push = useCallback(
    (item, on) => {
      if (!uidRef.current) return;
      const prev = chain.current.get(item.id) || Promise.resolve();
      const next = prev
        .then(() => setFavorite(item.type, item.id, on))
        .catch(e => {
          const nowOn = itemsRef.current.some(i => i.id === item.id);
          if (nowOn !== on) return; // the customer has already changed it again: that later tap decides
          apply(cur => (on ? cur.filter(i => i.id !== item.id) : [{ ...item, addedAt: Date.now() }, ...cur]));
          toast?.show?.(e?.message || 'Could not update your wishlist. Please try again.');
        });
      chain.current.set(item.id, next);
      next.finally(() => {
        if (chain.current.get(item.id) === next) chain.current.delete(item.id);
      });
    },
    [apply, toast],
  );

  const toggleWishlist = useCallback(
    item => {
      const on = !itemsRef.current.some(i => i.id === item.id);
      touched.current.add(item.id);
      apply(cur => (on ? [{ ...item, addedAt: Date.now() }, ...cur.filter(i => i.id !== item.id)] : cur.filter(i => i.id !== item.id)));
      push(item, on);
    },
    [apply, push],
  );

  const removeWishlist = useCallback(
    id => {
      const item = itemsRef.current.find(i => i.id === id);
      if (!item) return;
      touched.current.add(id);
      apply(cur => cur.filter(i => i.id !== id));
      push(item, false);
    },
    [apply, push],
  );

  // Undo of a removal: adds the item back only if it is not on the list now (safe to call twice).
  const restoreWishlist = useCallback(
    item => {
      if (!item || itemsRef.current.some(i => i.id === item.id)) return;
      touched.current.add(item.id);
      apply(cur => [{ ...item, addedAt: Date.now() }, ...cur.filter(i => i.id !== item.id)]);
      push(item, true);
    },
    [apply, push],
  );

  const value = useMemo(
    () => ({ items, count: items.length, isWishlisted, toggleWishlist, removeWishlist, restoreWishlist }),
    [items, isWishlisted, toggleWishlist, removeWishlist, restoreWishlist],
  );
  return <WishlistContext.Provider value={value}>{children}</WishlistContext.Provider>;
}

export function useWishlist() {
  const ctx = useContext(WishlistContext);
  if (!ctx) {
    throw new Error('useWishlist must be used within WishlistProvider');
  }
  return ctx;
}
