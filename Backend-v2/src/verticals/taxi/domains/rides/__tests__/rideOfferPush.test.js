import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildMessage } from '../../../../../core/notifications/push.js';

/** The ride offer push, as rideNotifications.js sends it to a driver. */
const spec = { title: 'New ride request', message: 'Palasia - ₹63', ttlSeconds: 12, dataOnly: true, data: { type: 'ride_request', offerId: 'o1', pickup: 'Palasia', fare: 63, expiresInSeconds: 12, rideId: 'r1' } };

describe('the ride offer push to a driver', () => {
    test('it has no notification block, so the driver app rings and opens full screen even when it is closed', () => {
        const m = buildMessage('DRIVER', 'tok', spec);
        assert.equal(m.notification, undefined);
        assert.equal(m.data.ring, '1');
        assert.equal(m.android.priority, 'high');
    });
    test('the app reads the type, the offer, the pickup, the fare and how long the offer lasts, all as strings', () => {
        const d = buildMessage('DRIVER', 'tok', spec).data;
        assert.equal(d.type, 'ride_request');
        assert.equal(d.offerId, 'o1');
        assert.equal(d.pickup, 'Palasia');
        assert.equal(d.fare, '63');
        assert.equal(d.expiresInSeconds, '12');
        assert.ok(Object.values(d).every((v) => typeof v === 'string'));
    });
});
