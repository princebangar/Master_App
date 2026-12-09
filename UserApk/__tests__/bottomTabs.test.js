import fs from 'fs';
import path from 'path';

/**
 * The bottom bar has four tabs (Home, Orders, Wishlist, Profile). The 99 Store is a section of the Food tab, opened full screen from
 * its "View All"; it must not come back as a tab, and nothing may still ask the tab bar for it.
 */
const read = f => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');

describe('bottom tabs and the 99 Store', () => {
  const nav = read('navigation/RootNavigator.js');

  test('the tab screens are Home, Orders, Category, Catalog, Wishlist, Bookings and Profile; the bar shows a different set per service', () => {
    const tabs = [...nav.matchAll(/<Tab\.Screen name="(\w+)"/g)].map(m => m[1]);
    expect(tabs).toEqual(['Home', 'Orders', 'Category', 'Catalog', 'Wishlist', 'Bookings', 'Profile']);
    expect(nav).toMatch(/food: \['Home', 'Orders', 'Wishlist', 'Profile'\]/);
    expect(nav).toMatch(/services: \['Home', 'Catalog', 'Bookings', 'Profile'\]/);
    expect(nav).toMatch(/grocery: \['Home', 'Category', 'Orders', 'Wishlist', 'Profile'\]/);
    expect(nav).toMatch(/taxi: \['Home', 'Bookings', 'Profile'\]/);
  });

  test('the 99 Store is a stack screen above the tabs, which the Food tab section opens', () => {
    expect(nav).toMatch(/<Stack\.Screen name="Store99" component=\{Store99Screen\}/);
    expect(read('screens/HomeScreen.js')).toMatch(/heading\([^)]*'Store99'[^)]*\)/);
  });

  test('nothing sends the customer to a Store99 tab any more', () => {
    for (const f of ['screens/HomeScreen.js', 'navigation/RootNavigator.js', 'screens/Store99Screen.js', 'screens/AccountScreens.js']) {
      expect(read(f)).not.toMatch(/screen:\s*'Store99'|goToTab\('Store99'\)/);
    }
  });
});

describe('Food tab order', () => {
  test('popular dishes, then the 99 Store, then Shop by brand, then the restaurants', () => {
    const home = read('screens/HomeScreen.js');
    const at = t => home.indexOf(t);
    const dishes = at("heading(mealHeading || 'Popular Dishes'");
    const shelf = at("heading(shelf99.data?.name || '99 Store', 'Store99'");
    const brands = at('<FoodBrands ');
    const restaurants = at("heading('Restaurants Near You'");
    expect(dishes).toBeGreaterThan(-1);
    expect(dishes).toBeLessThan(shelf);
    expect(shelf).toBeLessThan(brands);
    expect(brands).toBeLessThan(restaurants);
    // a chosen brand's dishes are shown under the brands row, so the shelf above is never the thing that changes
    expect(home).toContain('shownBrandDishes');
    expect(home).not.toMatch(/listPopularDishes\('food', \{ point: where\.point, diet, brandId \}\), \{ enabled: onFood && !!where\.point \}\)/);
  });
});
