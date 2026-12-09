import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from '../../../../../../tests/helpers/testDb.js';
import { makeRestaurant } from '../../../../../../tests/helpers/foodFactories.js';
import { createPartnerFinance } from '../partnerFinance.service.js';
import { writeConfig } from '../../admin/adminConfig.model.js';
import { creditWallet } from '../../../../../core/wallet/wallet.js';
import { settings } from '../../../../../core/settings/resolver.js';

describe('the admin restaurant-withdrawal setting is not a dead switch', () => {
    let db; let r;
    before(async () => {
        db = await startTestDb();
        r = await makeRestaurant({ accountNumber: '123456789012', ifscCode: 'HDFC0001234', accountHolderName: 'Ravi', bankUpdatedAt: new Date(Date.now() - 3 * 86400_000) });
        await creditWallet('RESTAURANT', r._id, 100_000, { key: 'seed' });
    }, { timeout: 180000 });
    after(async () => { await db?.stop(); });

    test('isEnabled=false refuses withdrawals with a clear code; switching it back on lets them through', async () => {
        const fin = createPartnerFinance();
        await writeConfig('restaurant_withdrawal', { minimumAmount: 100, isEnabled: false }, 'test');
        await assert.rejects(() => fin.withdraw(r._id, { amount: 200 }), (e) => e.statusCode === 403 && e.code === 'WITHDRAWALS_DISABLED');
        await writeConfig('restaurant_withdrawal', { minimumAmount: 100, isEnabled: true }, 'test');
        settings.invalidateCache();
        const out = await fin.withdraw(r._id, { amount: 200 });
        assert.equal(out.withdrawal.amount, 200);
    });
});
