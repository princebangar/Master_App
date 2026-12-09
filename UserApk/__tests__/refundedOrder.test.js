import { mapOrder } from '../src/api/mappers';

// An online order the restaurant declined: Razorpay already gave the money back. The app must say the money was refunded,
// not "No payment was taken" (it was taken, then returned).
const raw = (payment) => ({
  _id: 'o1', order_id: 'FOD-1', orderStatus: 'cancelled_by_restaurant', restaurantId: 'r1',
  items: [{ itemId: 'i1', name: 'Lassi', price: 49, quantity: 1 }],
  pricing: { subtotal: 49, deliveryFee: 20, total: 94 },
  payment,
});

describe('an order whose online payment was refunded', () => {
  test('counts as paid, and carries the refund', () => {
    const o = mapOrder(raw({ method: 'razorpay', status: 'refunded', refund: { status: 'processed', amount: 94 } }), 'food');
    expect(o.paid).toBe(true);
    expect(o.refund).toEqual({ status: 'processed', amount: 94 });
  });
  test('a plain paid order has no refund', () => {
    const o = mapOrder(raw({ method: 'razorpay', status: 'paid' }), 'food');
    expect(o.paid).toBe(true);
    expect(o.refund).toBeNull();
  });
  test('an order that was never paid stays unpaid', () => {
    const o = mapOrder(raw({ method: 'cash', status: 'cod_pending' }), 'food');
    expect(o.paid).toBe(false);
  });
});
