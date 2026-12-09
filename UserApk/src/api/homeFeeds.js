import { prefetch } from '../hooks/useAsync';
import { get99Store, listBanners, listItemBrands, listPopularDishes, listStoresNear } from './commerce';

/** The place part of a Home cache key (about 100 m): the same place gives the same key, so a list loaded ahead is found by the screen. */
export const homePointKey = point => (point ? `${point.lat.toFixed(3)},${point.lng.toFixed(3)}` : 'none');

/**
 * The lists the Food tab on Home shows for a place, as [cache key, fetch] pairs. One definition for the screen and for the splash, which
 * starts them early (startBootLoad): a different key or request here would make Home fetch everything again.
 */
export const foodHomeFeeds = point => {
  const pkey = homePointKey(point);
  return {
    stores: [`stores:food:${pkey}`, () => listStoresNear('food', { point, page: 1, limit: 15 })],
    // One list for every diet: Veg / Non-veg is filtered on the phone, so the switch is instant and needs no new request.
    dishes: [`dishes:food:${pkey}`, () => listPopularDishes('food', { point, limit: 40 })],
    brands: [`brands:food:${pkey}`, () => listItemBrands('food', { point })],
    banners: [`banners:food:${pkey}`, () => listBanners({ point })],
    shelf99: [`store99:home:${pkey}`, () => get99Store(12, { point })],
  };
};

/** Start loading the Food tab's lists for a place, before Home is drawn. */
export const prefetchFoodHome = point => {
  if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return;
  Object.values(foodHomeFeeds(point)).forEach(([key, fn]) => prefetch(key, fn));
};
