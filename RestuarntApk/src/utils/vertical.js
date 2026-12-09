import { useAuth } from '../context/AuthContext';

/**
 * Words and switches that differ between the two businesses the app serves. A restaurant (Food) has outlets, dishes, veg / non-veg, cuisines and prep time;
 * a Quick Commerce seller (QC) has ONE store, products with units and stock, a store type and a delivery time. Screens read this instead of testing the
 * vertical themselves, so the wording and the Food-only controls stay in one place.
 */
const FOOD = {
  isQc: false,
  outlet: 'outlet', outlets: 'outlets', Outlet: 'Outlet', Outlets: 'Outlets',
  item: 'item', items: 'items', Item: 'Item', Items: 'Items',
  vegControls: true, cuisines: true, prepTime: true, multiOutlet: true, combos: true, store99: true, addons: true,
};
const QC = {
  isQc: true,
  outlet: 'store', outlets: 'stores', Outlet: 'Store', Outlets: 'Stores',
  item: 'product', items: 'products', Item: 'Product', Items: 'Products',
  vegControls: false, cuisines: false, prepTime: false, multiOutlet: false, combos: false, store99: false, addons: false,
};

export const useVocab = () => {
  const { vertical } = useAuth() || {};
  return vertical === 'qc' ? QC : FOOD;
};
