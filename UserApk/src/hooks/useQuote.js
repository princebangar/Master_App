import { useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { quote } from '../api/commerce';
import { useAuth } from '../navigation/AuthContext';
import { useCart } from '../navigation/CartContext';
import { useAddresses } from '../navigation/AddressContext';

/** What the cart shows before the server has priced it (or when the customer is a guest with no address yet). */
export const estimateBill = (total, coupon) => ({
  subtotal: total,
  delivery: 0,
  discount: 0,
  tax: 0,
  packaging: 0,
  platformFee: 0,
  tip: 0,
  total,
  coupon: coupon?.code ?? null,
  estimate: true,
});

/**
 * The bill for the cart, worked out by the server (delivery fee by distance, taxes, packaging, coupon, tip).
 * Needs a signed-in customer with a delivery address; without them it returns an estimate (item total only).
 * Re-prices a moment after the cart, address, coupon or tip changes; a slow answer for an old cart is dropped.
 */
export function useQuote({ tip = 0 } = {}) {
  const { user } = useAuth();
  const { items, total, coupon, storeId, vertical, reprice, claimFreebie, setClaimFreebie } = useCart();
  const { selected } = useAddresses();
  const [state, setState] = useState({ bill: null, loading: false, error: '', errorInfo: null, deliverable: true, reason: '', couponError: '' });
  const [nonce, setNonce] = useState(0);
  const unreached = useRef(false); // the last failure was the network (no answer at all), not the server refusing the cart
  const seq = useRef(0);
  // The price is read again each time the customer comes back to this screen: a dish the restaurant switched off (or on again) while
  // the cart sat there must not keep its old "unavailable" (or old price) until the cart is touched.
  const focused = useIsFocused();
  const wasFocused = useRef(true);
  useEffect(() => {
    if (focused && !wasFocused.current) setNonce(n => n + 1);
    wasFocused.current = focused;
  }, [focused]);

  // The same on coming back to the app: a restaurant that opened (or closed) while the phone was in the pocket must not keep its old notice.
  useEffect(() => {
    const sub = AppState.addEventListener('change', st => {
      if (st === 'active' && wasFocused.current) setNonce(n => n + 1);
    });
    return () => sub.remove();
  }, []);

  const ready = !!user && !!selected && items.length > 0 && !!storeId && selected.lat != null;
  const sig = useMemo(
    () =>
      JSON.stringify([
        items.map(i => [i.itemId, i.variantId, i.addonIds, i.qty, !!i.store99]),
        selected?.id,
        coupon?.code,
        claimFreebie,
        tip,
        vertical,
        nonce,
      ]),
    [items, selected, coupon, claimFreebie, tip, vertical, nonce],
  );

  useEffect(() => {
    if (!ready) {
      setState({ bill: null, loading: false, error: '', errorInfo: null, deliverable: true, reason: '', couponError: '' });
      return undefined;
    }
    const mine = ++seq.current;
    setState(s => ({ ...s, loading: true, error: '' }));
    const timer = setTimeout(async () => {
      const args = { storeId, items, address: selected, coupon: coupon?.code, tip, claimFreebie };
      try {
        const q = await quote(vertical, args);
        if (mine !== seq.current) return;
        setState({ bill: q, loading: false, error: '', deliverable: q.deliverable, reason: q.serviceMessage, couponError: coupon ? q.couponRejected : '' });
        reprice?.(q.raw?.items); // a price that changed while the item sat in the cart shows its new value
        // the cart fell below the free item's amount: the choice goes, so reaching it again does not add it unasked
        if (claimFreebie && !q.freebie?.earned) setClaimFreebie?.(false);
      } catch (e) {
        if (mine !== seq.current) return;
        // a coupon the server refuses is reported on its own so the customer can drop it; the price is re-read without it
        if (coupon && /coupon|offer|promo/i.test(e.message)) {
          try {
            const q = await quote(vertical, { ...args, coupon: undefined });
            if (mine !== seq.current) return;
            setState({ bill: q, loading: false, error: '', deliverable: q.deliverable, reason: q.serviceMessage, couponError: e.message });
            return;
          } catch (e2) {
            if (mine !== seq.current) return;
            unreached.current = e2.status === 0;
            setState(s => ({ ...s, loading: false, error: e2.message }));
            return;
          }
        }
        unreached.current = e.status === 0;
        setState(s => ({ ...s, loading: false, error: e.message, errorInfo: e.data && typeof e.data === 'object' ? e.data : null }));
      }
    }, 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, sig]);

  // A price that failed for want of a network must not stay stuck once it is back: try again every few seconds until the server answers.
  // An answer that refuses the cart (restaurant closed, dish gone) is not asked again and again: its reason stays on screen.
  const failed = ready && !!state.error && !state.loading && unreached.current;
  useEffect(() => {
    if (!failed) return undefined;
    const t = setTimeout(() => setNonce(n => n + 1), 5000);
    return () => clearTimeout(t);
  }, [failed, nonce]);

  const bill = state.bill || estimateBill(total, coupon);
  return {
    bill,
    priced: ready && !!state.bill && !state.error,
    loading: ready && state.loading,
    error: state.error,
    errorInfo: state.errorInfo,
    couponError: state.couponError,
    deliverable: state.deliverable,
    reason: state.reason,
    retry: () => setNonce(n => n + 1),
  };
}
