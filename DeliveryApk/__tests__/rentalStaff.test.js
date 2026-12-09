import { statusLabel, inTab, tabOf, actionsOf, handoverProblem, returnProblem, paymentInfo } from '../src/utils/rentalStaff';

describe('rental staff helpers', () => {
  test('every status has a tab and the tabs partition the bookings', () => {
    const all = ['pending', 'confirmed', 'assigned', 'end_requested', 'completed', 'cancelled'].map(status => ({ status }));
    expect(all.map(b => tabOf(b.status))).toEqual(['new', 'ready', 'out', 'out', 'done', 'done']);
    expect(['new', 'ready', 'out', 'done'].reduce((n, k) => n + inTab(all, k).length, 0)).toBe(all.length);
    expect(statusLabel('whatever')).toBe('Rental');
  });
  test('what the staff may do', () => {
    expect(actionsOf('pending')).toEqual({ confirm: true, cancel: true, handover: false, takeBack: false });
    expect(actionsOf('confirmed')).toEqual({ confirm: false, cancel: true, handover: true, takeBack: false });
    expect(actionsOf('assigned').takeBack).toBe(true);
    expect(actionsOf('end_requested').takeBack).toBe(true);
    expect(actionsOf('completed')).toEqual({ confirm: false, cancel: false, handover: false, takeBack: false });
  });
  test('hand-over form', () => {
    expect(handoverProblem({ registration: '', meter: '10' })).toMatch(/registration/);
    expect(handoverProblem({ registration: 'MP09AB1234', meter: '' })).toMatch(/meter/);
    expect(handoverProblem({ registration: 'MP09AB1234', meter: 'abc' })).toMatch(/number/);
    expect(handoverProblem({ registration: 'MP09AB1234', meter: '0' })).toBe('');
  });
  test('take-back form', () => {
    expect(returnProblem({ meter: '', meterOut: 100 })).toMatch(/meter/);
    expect(returnProblem({ meter: '90', meterOut: 100 })).toMatch(/below 100/);
    expect(returnProblem({ meter: '140', meterOut: 100, collected: 'x' })).toMatch(/number/);
    expect(returnProblem({ meter: '140', meterOut: 100, collected: '500' })).toBe('');
    expect(returnProblem({ meter: '140', meterOut: null, collected: '' })).toBe('');
  });
});

describe('advance payment shown to the store', () => {
  const money = n => `Rs${n}`;
  const info = b => paymentInfo(b, money);
  test('an online advance that has not arrived blocks the confirm; a pay-at-store one does not', () => {
    expect(info({ paymentStatus: 'pending', paymentMethod: 'online', payableNow: 80 })).toMatchObject({ waiting: true, tone: 'warning' });
    expect(info({ paymentStatus: 'pending', paymentMethod: 'store', payableNow: 80 })).toMatchObject({ waiting: false, text: 'Advance Rs80 to be taken at the store' });
  });
  test('a cancelled booking whose advance never arrived asks for nothing', () => {
    for (const paymentMethod of ['store', 'online']) expect(info({ status: 'cancelled', paymentStatus: 'pending', paymentMethod, payableNow: 80 })).toMatchObject({ text: 'No advance was taken', waiting: false });
  });
  test('paid, refunded, fee kept, failed, none, and an old row with no status', () => {
    expect(info({ paymentStatus: 'paid', advancePaid: 80, paymentMethodLabel: 'Wallet' }).text).toBe('Advance paid: Rs80 (Wallet)');
    expect(info({ paymentStatus: 'refunded', refundedAmount: 80 }).text).toMatch(/returned.*Rs80/);
    expect(info({ paymentStatus: 'partly_refunded', refundedAmount: 60, cancellationFee: 20 }).text).toBe('Returned Rs60, cancellation fee kept Rs20');
    expect(info({ paymentStatus: 'failed' }).tone).toBe('danger');
    expect(info({ paymentStatus: 'not_required' }).text).toBe('No advance for this booking');
    expect(info({ advancePaid: 0 }).text).toBe('No advance paid');
  });
});
