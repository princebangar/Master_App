/**
 * Food discovery through the app's own API layer, against the running backend and the dev data:
 * delivery places (zones), search, Veg / Non-Veg, dishes that can be ordered now, and the admin's wallet switch.
 */
import { listStoresNear, listPopularDishes, searchFood } from '../../src/api/commerce';
import { publicApi } from '../../src/api/client';

jest.setTimeout(60000);

const INDORE = { lat: 22.72, lng: 75.86 };
const DELHI = { lat: 28.6139, lng: 77.209 }; // a zone with no restaurants in the dev data
const NOWHERE = { lat: 15, lng: 70 }; // inside no zone

describe('delivery places', () => {
  test('Indore sees its restaurants, open ones first and nearest first', async () => {
    const r = await listStoresNear('food', { point: INDORE });
    expect(r.serviceable).toBe(true);
    expect(r.stores.length).toBeGreaterThan(3);
    const open = r.stores.filter(s => s.open);
    const firstClosed = r.stores.findIndex(s => !s.open);
    if (firstClosed >= 0) expect(r.stores.slice(firstClosed).every(s => !s.open)).toBe(true); // no open one after a closed one
    for (let i = 1; i < open.length; i += 1) expect(open[i].distanceKm).toBeGreaterThanOrEqual(open[i - 1].distanceKm);
    r.stores.forEach(s => expect(typeof s.distanceKm).toBe('number'));
  });

  test('changing the address to another zone gives that zone\'s restaurants (none are in Delhi here)', async () => {
    const indore = await listStoresNear('food', { point: INDORE });
    const delhi = await listStoresNear('food', { point: DELHI });
    expect(delhi.serviceable).toBe(true);
    expect(delhi.stores.length).toBe(0);
    expect(delhi.stores.length).toBeLessThan(indore.stores.length);
  });

  test('a place outside every zone is "we do not deliver here", for the list, the dish feed and search', async () => {
    const l = await listStoresNear('food', { point: NOWHERE });
    expect(l.serviceable).toBe(false);
    expect(l.stores).toEqual([]);
    expect(l.message).toMatch(/don't deliver/i);
    expect((await searchFood({ q: 'biryani', point: NOWHERE })).serviceable).toBe(false);
    expect(await listPopularDishes('food', { point: NOWHERE })).toEqual([]);
  });
});

describe('dishes and diet', () => {
  test('the live dish rail only holds dishes that can be ordered now, from open restaurants', async () => {
    const stores = (await listStoresNear('food', { point: INDORE })).stores;
    const openIds = new Set(stores.filter(s => s.open).map(s => s.id));
    const dishes = await listPopularDishes('food', { point: INDORE, limit: 60 });
    expect(dishes.length).toBeGreaterThan(0);
    dishes.forEach(d => {
      expect(d.available).toBe(true);
      expect(openIds.has(d.storeId)).toBe(true);
    });
  });

  test('Veg gives only veg dishes, Non-Veg only non-veg, and the two together are All', async () => {
    const [all, veg, non] = await Promise.all(['all', 'veg', 'nonveg'].map(diet => listPopularDishes('food', { point: INDORE, diet, limit: 200 })));
    expect(veg.length).toBeGreaterThan(0);
    expect(non.length).toBeGreaterThan(0);
    expect(veg.every(d => d.veg)).toBe(true);
    expect(non.every(d => !d.veg)).toBe(true);
    expect(new Set([...veg, ...non].map(d => d.id))).toEqual(new Set(all.map(d => d.id)));
  });
});

describe('search', () => {
  test('partial words, any case: "CHIC dum" finds Chicken Dum Biryani, with distance and a dish you can add', async () => {
    const r = await searchFood({ q: 'CHIC dum', point: INDORE });
    const hit = r.rows.find(x => x.kind === 'dish' && /Chicken Dum Biryani/i.test(x.dish.name));
    expect(hit).toBeTruthy();
    expect(hit.store.distanceKm).toBeGreaterThanOrEqual(0);
    expect(hit.dish.variants.length).toBeGreaterThan(0); // sizes come with the row, so the choice sheet can open
  });

  test('the diet filter applies to search', async () => {
    const veg = await searchFood({ q: 'biryani', point: INDORE, diet: 'veg' });
    veg.rows.filter(r => r.kind === 'dish').forEach(r => expect(r.dish.veg).toBe(true));
    const non = await searchFood({ q: 'biryani', point: INDORE, diet: 'nonveg' });
    non.rows.filter(r => r.kind === 'dish').forEach(r => expect(r.dish.veg).toBe(false));
  });

  test('nothing found is an empty list, never everything; a blank search is empty too', async () => {
    expect((await searchFood({ q: 'zzzzqqqq', point: INDORE })).rows).toEqual([]);
    expect((await searchFood({ q: '  ', point: INDORE })).rows).toEqual([]);
  });

  test('pages: hasMore is honest and a later page does not repeat the first', async () => {
    const p1 = await searchFood({ q: 'i', point: INDORE, limit: 3, page: 1 });
    expect(p1.rows.length).toBe(3);
    if (p1.hasMore) {
      const p2 = await searchFood({ q: 'i', point: INDORE, limit: 3, page: 2 });
      const keys = new Set(p1.rows.map(r => r.key));
      expect(p2.rows.every(r => !keys.has(r.key))).toBe(true);
    }
  });
});

describe('what the admin switches', () => {
  test('GET /app-config says whether the wallet exists, without signing in', async () => {
    const c = await publicApi('/app-config');
    expect(typeof c.walletEnabled).toBe('boolean');
  });
});
