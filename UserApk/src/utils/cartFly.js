/**
 * Tiny event hub for the "add to cart" animation.
 * - Add buttons call `playAdd(pressEvent, { color, image })` once an item really went into the cart.
 * - <CartFlyLayer/> (mounted once in App.js) listens, draws the burst and the flying orb.
 * - The visible <FloatingCartBar/> registers where it sits (`setCartTarget`) and listens for `onCartLand` to pulse.
 */
const flyListeners = new Set();
const landListeners = new Set();
let target = null; // { bottomOffset }

export function setCartTarget(t) {
  target = t;
  return () => {
    if (target === t) target = null;
  };
}
export const getCartTarget = () => target;

export function onFly(fn) {
  flyListeners.add(fn);
  return () => flyListeners.delete(fn);
}
export function onCartLand(fn) {
  landListeners.add(fn);
  return () => landListeners.delete(fn);
}
export const notifyLand = () => landListeners.forEach(fn => fn());

/** Starts the animation from where the finger pressed. Silently does nothing without a touch position. */
export function playAdd(e, opts = {}) {
  const ne = e && e.nativeEvent;
  if (!ne || typeof ne.pageX !== 'number' || typeof ne.pageY !== 'number') return;
  flyListeners.forEach(fn => fn({ x: ne.pageX, y: ne.pageY, ...opts }));
}
