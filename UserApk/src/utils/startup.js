/**
 * "The first screen has its data (or knows it has none to wait for)": the splash leaves as soon as this fires instead of after a fixed
 * pause. Home calls markHomeReady(); the splash listens with onHomeReady(). Fires once per app launch.
 */
let ready = false;
const listeners = new Set();

export const markHomeReady = () => {
  if (ready) return;
  ready = true;
  listeners.forEach(fn => fn());
  listeners.clear();
};

export const onHomeReady = fn => {
  if (ready) {
    fn();
    return () => {};
  }
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/**
 * The location permission question that is open right now (if any). A system permission dialog pauses the app (its timers too),
 * so other questions wait for this one instead of stacking a second dialog on top of it.
 */
let locationAsk = null;
export const trackLocationAsk = p => {
  locationAsk = p;
  const clear = () => {
    if (locationAsk === p) locationAsk = null;
  };
  p.then(clear, clear);
  return p;
};
export const locationAskSettled = () => (locationAsk ? locationAsk.then(() => {}, () => {}) : Promise.resolve());
