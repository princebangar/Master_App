/**
 * A rider holds ONE job at a time, across everything the app can offer: a food / QC order ('order') or a ride / parcel ('trip').
 * Each side claims the lock while it has an active job and releases it when done; the other side refuses new work while it is held.
 */
let holder = null;
export const jobLock = {
  holder: () => holder,
  claim: kind => { holder = kind; },
  release: kind => { if (holder === kind) holder = null; },
};
