import { loadSession } from '../api/client';
import { prefetchFoodHome } from '../api/homeFeeds';
import { startEarlyLocation } from '../hooks/useDeliveryPoint';

/**
 * Started once when the splash appears: find where the customer is and fetch the Food tab's lists for it while the splash plays, so Home
 * paints with data (Home was the first to ask, about 2.2 s into the splash, and only then did the location and the lists start).
 *
 * A guest (no saved session) is asked for location here, as Home would ask anyway. A signed-in customer is not shown the permission
 * question from the splash, because a saved address may make it unnecessary; if the permission is already given, the phone is still looked at.
 */
let started = false;
export function startBootLoad() {
  if (started) return;
  started = true;
  (async () => {
    const signedIn = !!(await loadSession());
    await startEarlyLocation(prefetchFoodHome, { askIfNotAllowed: !signedIn });
  })().catch(() => {});
}
