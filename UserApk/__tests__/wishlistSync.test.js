import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { AuthProvider } from '../src/navigation/AuthContext';
import { WishlistProvider, useWishlist } from '../src/navigation/WishlistContext';
import { listFavorites, setFavorite } from '../src/api/commerce';

jest.mock('../src/api/commerce', () => ({
  ...jest.requireActual('../src/api/commerce'),
  listFavorites: jest.fn(),
  setFavorite: jest.fn(),
}));

let seen;
function Probe() {
  seen = useWishlist();
  return null;
}
const settle = () => ReactTestRenderer.act(async () => { await new Promise(r => setTimeout(r, 30)); });
const mount = user =>
  ReactTestRenderer.act(async () => {
    ReactTestRenderer.create(
      <AuthProvider initialUser={user}>
        <WishlistProvider>
          <Probe />
        </WishlistProvider>
      </AuthProvider>,
    );
  });

const dish = { id: 'd1', name: 'Paneer', type: 'food', vertical: 'food', storeId: 's1', price: 200 };
const serverDish = { id: 'd2', name: 'Biryani', type: 'food', vertical: 'food', storeId: 's1', price: 300, shop: 'Spice' };
const user = { id: 'u1', name: 'T', phone: '9876500011' };

beforeEach(() => {
  jest.clearAllMocks();
  listFavorites.mockResolvedValue({ items: [serverDish], ids: new Set(['d2']) });
  setFavorite.mockResolvedValue({});
});

describe('wishlist follows the account', () => {
  test('a signed-in customer gets the saved list from the server', async () => {
    await mount(user);
    await settle();
    expect(seen.items.map(i => i.id)).toEqual(['d2']);
    expect(seen.isWishlisted('d2')).toBe(true);
  });

  test('a heart shows at once and is sent to the server; tapping again removes it there', async () => {
    await mount(user);
    await settle();
    await ReactTestRenderer.act(async () => { seen.toggleWishlist(dish); });
    expect(seen.isWishlisted('d1')).toBe(true); // before the server answered
    await settle();
    expect(setFavorite).toHaveBeenCalledWith('food', 'd1', true);
    await ReactTestRenderer.act(async () => { seen.toggleWishlist(dish); });
    await settle();
    expect(seen.isWishlisted('d1')).toBe(false);
    expect(setFavorite).toHaveBeenLastCalledWith('food', 'd1', false);
  });

  test('when the server refuses, the heart goes back', async () => {
    await mount(user);
    await settle();
    setFavorite.mockRejectedValueOnce(Object.assign(new Error('Cannot reach the server.'), { status: 0 }));
    await ReactTestRenderer.act(async () => { seen.toggleWishlist(dish); });
    await settle();
    expect(seen.isWishlisted('d1')).toBe(false);
  });

  test('a grocery product goes to the grocery list', async () => {
    await mount(user);
    await settle();
    await ReactTestRenderer.act(async () => { seen.toggleWishlist({ ...dish, id: 'g1', type: 'grocery', vertical: 'qc' }); });
    await settle();
    expect(setFavorite).toHaveBeenCalledWith('grocery', 'g1', true);
  });

  test('a guest keeps hearts on the device and nothing is sent', async () => {
    await mount(null);
    await settle();
    await ReactTestRenderer.act(async () => { seen.toggleWishlist(dish); });
    await settle();
    expect(seen.isWishlisted('d1')).toBe(true);
    expect(setFavorite).not.toHaveBeenCalled();
    expect(listFavorites).not.toHaveBeenCalled();
  });
});
