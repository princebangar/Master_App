import React from 'react';
import renderer, { act } from 'react-test-renderer';

jest.mock('../src/api/client', () => {
  const actual = jest.requireActual('../src/api/client');
  return { ...actual, publicApi: jest.fn() };
});

import { publicApi } from '../src/api/client';
import { listItemBrands, listPopularDishes } from '../src/api/commerce';
import { mapDish } from '../src/api/mappers';
import FoodBrands from '../src/components/FoodBrands';

const POINT = { lat: 22.72, lng: 75.86 };

describe('Shop by brand: the API', () => {
  beforeEach(() => publicApi.mockReset());

  test('the brands near the customer: asked with the delivery point, mapped with a full logo URL and the dish count', async () => {
    publicApi.mockResolvedValue({ brands: [{ id: 'b1', name: 'Amul', logo: '/api/v1/files/public/item-brands/amul.webp', dishes: 3 }, { id: 'b2', name: 'Bru', logo: '', dishes: 1 }] });
    const out = await listItemBrands('food', { point: POINT });
    expect(publicApi.mock.calls[0][0]).toMatch(/^\/food\/restaurant\/public\/item-brands\?/);
    expect(publicApi.mock.calls[0][0]).toContain('lat=22.72');
    expect(publicApi.mock.calls[0][0]).toContain('lng=75.86');
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ id: 'b1', name: 'Amul', dishes: 3 });
    expect(out[0].logo).toMatch(/^https?:\/\/.+\/api\/v1\/files\/public\/item-brands\/amul\.webp$/);
    expect(out[1].logo).toBe('');
  });

  test('no brands, or an answer without a list, is an empty list (the row simply is not shown)', async () => {
    publicApi.mockResolvedValue({ brands: [] });
    expect(await listItemBrands('food', { point: POINT })).toEqual([]);
    publicApi.mockResolvedValue(null);
    expect(await listItemBrands('food', { point: POINT })).toEqual([]);
  });

  test('the dish feed filters by brand and asks for more than a rail\'s usual 20; without a brand nothing changes', async () => {
    publicApi.mockResolvedValue({ foods: [] });
    await listPopularDishes('food', { point: POINT, brandId: 'b1' });
    const withBrand = publicApi.mock.calls[0][0];
    expect(withBrand).toContain('brandId=b1');
    expect(withBrand).toContain('limit=60');
    await listPopularDishes('food', { point: POINT });
    const without = publicApi.mock.calls[1][0];
    expect(without).not.toContain('brandId');
    expect(without).toContain('limit=20');
  });

  test('a dish carries its brand (or none)', () => {
    expect(mapDish({ id: 'd1', name: 'Lassi', price: 30, brandId: 'b1', brandName: 'Amul' }, null)).toMatchObject({ brandId: 'b1', brandName: 'Amul' });
    expect(mapDish({ id: 'd2', name: 'Roti', price: 10 }, null)).toMatchObject({ brandId: '', brandName: '' });
  });
});

describe('Shop by brand: the row', () => {
  const BRANDS = [{ id: 'b1', name: 'Amul', logo: '', dishes: 3 }, { id: 'b2', name: 'Bru', logo: '', dishes: 1 }];
  const mount = props => {
    let tree;
    act(() => { tree = renderer.create(<FoodBrands onSelect={() => {}} {...props} />); });
    return tree;
  };
  const press = (tree, label) => {
    const node = tree.root.findAll(n => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function')[0];
    expect(node).toBeTruthy();
    act(() => node.props.onPress());
  };

  test('with no brands it shows nothing at all (no empty heading)', () => {
    expect(mount({ brands: [] }).toJSON()).toBeNull();
    expect(mount({ brands: undefined }).toJSON()).toBeNull();
  });

  test('while the first answer is awaited it shows a loading row, not nothing', () => {
    const tree = mount({ brands: undefined, loading: true });
    expect(tree.root.findAll(n => n.props.accessibilityLabel === 'Loading brands').length).toBeGreaterThan(0);
  });

  test('a loaded row names every brand; tapping one selects it, tapping it again clears it', () => {
    const picked = [];
    const tree = mount({ brands: BRANDS, selectedId: '', onSelect: id => picked.push(id) });
    const text = JSON.stringify(tree.toJSON());
    expect(text).toContain('Shop by Brand');
    expect(text).toContain('Amul');
    expect(text).toContain('Bru');
    press(tree, 'Amul, 3 dishes');
    expect(picked).toEqual(['b1']);
    const on = mount({ brands: BRANDS, selectedId: 'b1', onSelect: id => picked.push(id) });
    press(on, 'Amul, 3 dishes');
    expect(picked).toEqual(['b1', '']);
  });

  test('the selected brand is announced as selected and a Clear button appears only then', () => {
    const idle = mount({ brands: BRANDS, selectedId: '' });
    expect(idle.root.findAll(n => n.props.accessibilityLabel === 'Clear the brand filter')).toHaveLength(0);
    const picked = [];
    const on = mount({ brands: BRANDS, selectedId: 'b2', onSelect: id => picked.push(id) });
    const sel = on.root.findAll(n => n.props.accessibilityRole === 'radio' && n.props.accessibilityState?.selected === true);
    expect(sel.length).toBeGreaterThan(0);
    press(on, 'Clear the brand filter');
    expect(picked).toEqual(['']);
  });
});
