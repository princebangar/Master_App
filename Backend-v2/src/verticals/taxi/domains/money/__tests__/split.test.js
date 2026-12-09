import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { splitRide, settlementLegs, commissionPaise, feePaise, toLegs } from '../money.util.js';
import { walletBlockReason } from '../walletBlock.js';

const ride = (over = {}) => ({ fare: 200, recovered_cancellation_due: 0, insurance_fee: 0, fareSnapshot: { surge: { amount: 0 }, rule: { admin_commission_type_from_driver: 1, admin_commission_from_driver: 10 } }, ...over });
const sumSigned = (legs) => legs.reduce((s, l) => s + (l.direction === 'credit' ? l.amountPaise : -l.amountPaise), 0);

describe('taxi money: how a ride splits (pure, integer paise)', () => {
    test('worked example: Rs 200 fare, 10% commission -> driver earns Rs 180, platform keeps Rs 20', () => {
        const s = splitRide(ride());
        assert.deepEqual({ fare: s.fare, commission: s.commission, earnings: s.earnings, platform: s.platform, insurance: s.insurance }, { fare: 20000, commission: 2000, earnings: 18000, platform: 2000, insurance: 0 });
    });
    test('surge is not commissionable, a recovered cancellation fee and the insurance premium come out before commission', () => {
        const s = splitRide(ride({ fare: 300, recovered_cancellation_due: 20, insurance_fee: 10, fareSnapshot: { surge: { amount: 50 }, rule: { admin_commission_type_from_driver: 1, admin_commission_from_driver: 10 } } }));
        assert.equal(s.recovered, 2000); assert.equal(s.insurance, 1000);
        assert.equal(s.gross, 30000 - 2000 - 1000); // 270
        assert.equal(s.commissionable, 27000 - 5000); // surge excluded: 220
        assert.equal(s.commission, 2200);
        assert.equal(s.earnings, 27000 - 2200);
        assert.equal(s.earnings + s.platform + s.insurance, s.fare, 'the three shares always add up to the fare');
        assert.equal(s.platform, 2200 + 2000, 'commission + the recovered fee');
    });
    test('a flat commission is in rupees and never exceeds the fare it is taken from', () => {
        assert.equal(commissionPaise(10000, { admin_commission_type_from_driver: 0, admin_commission_from_driver: 15 }), 1500);
        assert.equal(commissionPaise(1000, { admin_commission_type_from_driver: 0, admin_commission_from_driver: 15 }), 1000);
        assert.equal(commissionPaise(10000, { admin_commission_type_from_driver: 1, admin_commission_from_driver: 250 }), 10000, 'capped at the base');
        assert.equal(commissionPaise(10000, {}), 0);
        assert.equal(commissionPaise(0, { admin_commission_from_driver: 10 }), 0);
    });
    test('no float drift: odd fares round once, to the paisa, and still balance', () => {
        for (const fare of [33.33, 99.99, 118.5, 7.07, 1234.56]) {
            const s = splitRide(ride({ fare, fareSnapshot: { surge: { amount: 0 }, rule: { admin_commission_type_from_driver: 1, admin_commission_from_driver: 12.5 } } }));
            assert.ok(Number.isInteger(s.commission) && Number.isInteger(s.earnings) && Number.isInteger(s.platform));
            assert.equal(s.earnings + s.platform + s.insurance, s.fare);
        }
    });
    test('a platform-funded promo (hook) raises what the driver is settled on and costs the platform', () => {
        const s = splitRide(ride(), { promoPaise: 3000 });
        assert.equal(s.gross, 23000); assert.equal(s.commission, 2300); assert.equal(s.earnings, 20700);
        assert.equal(s.platform, 20000 - 20700, 'the platform pays out more than it commissions');
        assert.equal(s.earnings + s.platform + s.insurance, s.fare);
    });
    test('the legs of a CASH ride debit the driver commission + fees and balance; an ONLINE ride pays him out of the collected money', () => {
        const s = splitRide(ride({ fare: 220, recovered_cancellation_due: 20, insurance_fee: 10 }));
        const cash = settlementLegs(s, { cash: true, driverId: 'd' });
        assert.equal(sumSigned(cash), 0);
        const driverLeg = cash.find((l) => l.account === 'taxi_driver');
        assert.equal(driverLeg.direction, 'debit'); assert.equal(driverLeg.amountPaise, s.commission + s.recovered + s.insurance);
        const online = settlementLegs(s, { cash: false, driverId: 'd' });
        assert.equal(sumSigned(online), 0);
        assert.equal(online.find((l) => l.account === 'taxi_collected').direction, 'debit');
        assert.equal(online.find((l) => l.account === 'taxi_driver').amountPaise, s.earnings);
    });
    test('a promo bigger than the commission credits the driver on a cash ride (the platform owes him)', () => {
        const s = splitRide(ride({ fare: 100, fareSnapshot: { surge: { amount: 0 }, rule: { admin_commission_type_from_driver: 1, admin_commission_from_driver: 5 } } }), { promoPaise: 3000 });
        const legs = settlementLegs(s, { cash: true, driverId: 'd' });
        assert.equal(sumSigned(legs), 0);
        assert.equal(legs.find((l) => l.account === 'taxi_driver').direction, 'credit');
        assert.equal(legs.find((l) => l.account === 'taxi_platform').direction, 'debit');
    });
    test('fees from a fare rule: percent of the fare or flat rupees, capped', () => {
        assert.equal(feePaise({ type: 'percentage', value: 10, base: 200 }), 2000);
        assert.equal(feePaise({ type: 'percentage', value: 10, base: 200, max: 15 }), 1500);
        assert.equal(feePaise({ type: 'fixed', value: 25, base: 200 }), 2500);
        assert.equal(feePaise({ type: 'fixed', value: 0, base: 200 }), 0);
        assert.equal(feePaise({ type: 'fixed', value: null, base: 200 }), 0);
    });
    test('toLegs drops zero legs and names the direction by sign', () => {
        assert.deepEqual(toLegs([{ account: 'a', amount: 5 }, { account: 'b', amount: -5 }, { account: 'c', amount: 0 }]).map((l) => [l.account, l.direction, l.amountPaise]), [['a', 'credit', 5], ['b', 'debit', 5]]);
    });
    test('wallet block: only a debt past the cash limit blocks; the default driver (balance 0) is never blocked', () => {
        assert.equal(walletBlockReason({}), null);
        assert.equal(walletBlockReason({ wallet: { balance: 0, cashLimit: 500 } }), null);
        assert.equal(walletBlockReason({ wallet: { balance: -500, cashLimit: 500 } }), null);
        assert.match(walletBlockReason({ wallet: { balance: -500.01, cashLimit: 500 } }), /over your limit of Rs 500/);
        assert.equal(walletBlockReason({ wallet: { balance: 900, cashLimit: 500 } }), null);
    });
});
