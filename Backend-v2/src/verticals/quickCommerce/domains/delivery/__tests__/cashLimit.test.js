import { test, describe, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createDispatchService } from '../dispatch.service.js';
import { QCReturn } from '../../returns/return.model.js';

/** Just enough of the order and rider models for `accept`: the rule under test is decided before the claim. */
const fakes = ({ method = 'cash', cashInHand = 0, dispatch = { status: 'unassigned' } } = {}) => {
    const chain = (v) => ({ select: () => ({ lean: async () => v }) });
    let claimed = 0;
    const Order = {
        exists: async () => null,
        findById: () => chain({ payment: { method }, dispatch }),
        findOneAndUpdate: () => ({ lean: async () => { claimed += 1; return { _id: 'o1', dispatch: { status: 'accepted' } }; } }),
    };
    const Partner = { findById: () => chain({ cashInHand }) };
    return { Order, Partner, claims: () => claimed };
};
const rider = '665f1f77bcf86cd799439011';
const order = '665f1f77bcf86cd799439022';

describe('rider cash limit on accepting an order', () => {
    // accept also checks for a return pickup the rider is on (QC returns); no database here, so the rider has none
    before(() => { mock.method(QCReturn, 'exists', async () => null); });
    after(() => { mock.restoreAll(); });
    test('a rider holding the ceiling is refused NEW cash work, and nothing is claimed', async () => {
        const f = fakes({ cashInHand: 500 });
        const svc = createDispatchService({ ...f, cashLimitOf: async () => 500 });
        await assert.rejects(() => svc.accept(rider, order), (e) => e.statusCode === 409 && e.code === 'CASH_LIMIT_REACHED');
        assert.equal(f.claims(), 0);
    });
    test('below the ceiling, with no ceiling (0), or on a prepaid order, the rider can accept', async () => {
        for (const [over, limit] of [[{ cashInHand: 499.99 }, 500], [{ cashInHand: 9999 }, 0], [{ cashInHand: 9999, method: 'razorpay' }, 500]]) {
            const f = fakes(over);
            const r = await createDispatchService({ ...f, cashLimitOf: async () => limit }).accept(rider, order);
            assert.equal(r.changed, true);
            assert.equal(f.claims(), 1);
        }
    });
    test('repeating an accept of the order the rider already holds is not new work', async () => {
        const f = fakes({ cashInHand: 900, dispatch: { status: 'accepted', deliveryPartnerId: rider } });
        const r = await createDispatchService({ ...f, cashLimitOf: async () => 500 }).accept(rider, order);
        assert.equal(r.changed, true);
    });
});
