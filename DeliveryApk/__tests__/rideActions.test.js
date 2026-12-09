/** The answers given on the floating ride card: kept until handled, told once. */
const listeners = [];
jest.mock('react-native', () => ({
  Platform: { OS: 'android' },
  NativeModules: { DeliveryAlert: { consume: jest.fn() } },
  NativeEventEmitter: class { addListener(_name, cb) { listeners.push(cb); return { remove() {} }; } },
}));
const { deliveryAlert } = require('../src/utils/deliveryAlert');
const tell = alert => listeners.forEach(cb => cb(JSON.stringify(alert)));

describe('ride card answers', () => {
  it('stays until handled, and the same answer told again is ignored', () => {
    const seen = jest.fn();
    deliveryAlert.onRide(seen);
    tell({ kind: 'ride', action: 'accept', rideId: 'r1' });
    tell({ kind: 'ride', action: 'accept', rideId: 'r1' });
    expect(deliveryAlert.rideActions()).toHaveLength(1);
    expect(deliveryAlert.rideActions()).toHaveLength(1); // reading it does not use it up
    deliveryAlert.doneRideAction('r1');
    tell({ kind: 'ride', action: 'accept', rideId: 'r1' });
    expect(deliveryAlert.rideActions()).toHaveLength(0);
    expect(seen).toHaveBeenCalled();
  });

  it('ignores an alert with no answer, and drops an answer after a minute', () => {
    tell({ kind: 'ride', rideId: 'r2' });
    expect(deliveryAlert.rideActions()).toHaveLength(0);
    const now = Date.now();
    tell({ kind: 'ride', action: 'reject', rideId: 'r3' });
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 61_000);
    expect(deliveryAlert.rideActions()).toHaveLength(0);
    clock.mockRestore();
  });
});
