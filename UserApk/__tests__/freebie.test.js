import { freebieSummary } from '../src/utils/freebie';

describe('freebieSummary', () => {
  it('is null when the restaurant has no free-item offer for this cart', () => {
    expect(freebieSummary(undefined, [])).toBeNull();
    expect(freebieSummary({ earned: null, next: null }, [])).toBeNull();
  });

  it('names the reward the order reached and says whether it was taken', () => {
    const f = freebieSummary({ earned: { minOrderValue: 40, rewardType: 'item', name: 'Gulab Jamun', claimed: false }, next: null }, []);
    expect(f).toEqual({ earned: { name: 'Gulab Jamun', minOrderValue: 40, claimed: false }, next: null });
  });

  it('falls back to the free line name when the tier has none', () => {
    const f = freebieSummary({ earned: { minOrderValue: 40, name: '', claimed: true } }, [{ name: 'Raita', price: 48 }, { name: 'Gulab Jamun', price: 0, isFreebie: true }]);
    expect(f.earned).toEqual({ name: 'Gulab Jamun', minOrderValue: 40, claimed: true });
  });

  it('gives how far the next reward is', () => {
    const f = freebieSummary({ earned: null, next: { minOrderValue: 200, amountAway: 52.004, name: 'Lassi' } }, []);
    expect(f).toEqual({ earned: null, next: { name: 'Lassi', amountAway: 52 } });
  });
});
