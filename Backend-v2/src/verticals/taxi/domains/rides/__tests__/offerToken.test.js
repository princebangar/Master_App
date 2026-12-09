import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signOfferPass, readOfferPass } from '../offerToken.js';

const soon = () => Date.now() + 20_000;

test('a genuine pass names its ride and driver', () => {
    const p = signOfferPass({ rideId: 'r1', driverId: 'd1', expiresAt: soon() });
    assert.deepEqual(readOfferPass(p), { rideId: 'r1', driverId: 'd1' });
});

test('a pass past its expiry (beyond the short grace) is refused', () => {
    const p = signOfferPass({ rideId: 'r1', driverId: 'd1', expiresAt: Date.now() - 60_000 });
    assert.equal(readOfferPass(p), null);
});

test('a pass whose body was changed (another ride or driver) is refused', () => {
    const p = signOfferPass({ rideId: 'r1', driverId: 'd1', expiresAt: soon() });
    const [body, sig] = p.split('.');
    const forged = Buffer.from(JSON.stringify({ r: 'r2', d: 'd1', e: Date.now() + 99_999 })).toString('base64url');
    assert.equal(readOfferPass(`${forged}.${sig}`), null);
    assert.equal(readOfferPass(`${body}.${sig.slice(0, -2)}xx`), null);
});

test('garbage is refused, never thrown', () => {
    for (const bad of ['', null, undefined, 'abc', 'a.b', '.', 'x'.repeat(2000), {}]) assert.equal(readOfferPass(bad), null);
});
