import React from 'react';
import { Text } from 'react-native';
import renderer, { act } from 'react-test-renderer';

const mockCoords = jest.fn();
const mockSearchPlaces = jest.fn();
let mockSelected = null;
jest.mock('../src/utils/geo', () => ({
  getCurrentCoords: (...a) => mockCoords(...a),
  searchPlaces: (...a) => mockSearchPlaces(...a),
  INDIA: { latitude: 22.9, longitude: 78.6 },
}));
jest.mock('../src/navigation/AddressContext', () => ({ useAddresses: () => ({ selected: mockSelected }) }));

import { useDeliveryPoint, forgetSharedLook, startEarlyLocation } from '../src/hooks/useDeliveryPoint';
import { setPickedLocation } from '../src/utils/pickedLocation';
import { LocationGate } from '../src/components/FoodDiscovery';

let out;
function Probe({ enabled = true }) {
  out = useDeliveryPoint(enabled);
  return <Text>{out.status}</Text>;
}
const mounted = [];
const mount = props => {
  let r;
  act(() => {
    r = renderer.create(<Probe {...props} />);
  });
  mounted.push(r);
  return r;
};
const settle = () => act(async () => {});

afterEach(() => {
  act(() => mounted.splice(0).forEach(r => r.unmount()));
});
beforeEach(() => {
  jest.clearAllMocks();
  mockSelected = null;
  setPickedLocation(null);
  forgetSharedLook();
});

describe('where food is shown for', () => {
  test('a saved address with a pin is used as it is, and the phone is never asked', async () => {
    mockSelected = { id: 'a1', lat: 22.72, lng: 75.86, label: 'Home' };
    mount();
    await settle();
    expect(out).toMatchObject({ source: 'address', status: 'ready', point: { lat: 22.72, lng: 75.86 }, label: 'Home' });
    expect(mockCoords).not.toHaveBeenCalled();
  });

  test('an address saved without a pin is placed from its text', async () => {
    mockSelected = { id: 'a2', line1: 'Plot 12', city: 'Indore', pincode: '452010', label: 'Work' };
    mockSearchPlaces.mockResolvedValue([{ lat: 22.75, lng: 75.89 }]);
    mount();
    await settle();
    expect(out).toMatchObject({ source: 'address', point: { lat: 22.75, lng: 75.89 } });
    expect(mockCoords).not.toHaveBeenCalled();
  });

  test('the splash looks first: Home takes the same answer and the phone is asked only once', async () => {
    let answer;
    mockCoords.mockReturnValue(new Promise(r => { answer = r; }));
    const early = [];
    const boot = startEarlyLocation(p => early.push(p));
    await settle();
    mount(); // Home is drawn while the splash's look is still running
    await settle();
    expect(out.status).toBe('detecting'); // so the splash waits for the lists instead of leaving at once
    await act(async () => {
      answer({ lat: 22.7, lng: 75.8 });
      await boot;
    });
    expect(mockCoords).toHaveBeenCalledTimes(1);
    expect(early).toEqual([{ lat: 22.7, lng: 75.8 }]);
    expect(out).toMatchObject({ source: 'device', status: 'ready', point: { lat: 22.7, lng: 75.8 } });
  });

  test('no address: the phone is asked once, and its fix is used', async () => {
    mockCoords.mockResolvedValue({ lat: 22.7, lng: 75.8 });
    mount();
    await settle();
    expect(mockCoords).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ source: 'device', status: 'ready', point: { lat: 22.7, lng: 75.8 } });
  });

  test.each([
    ['Location permission is needed to show restaurants near you.', 'denied'],
    ['Location permission is blocked. Open Settings > Apps > SuperApp > Permissions and allow location.', 'blocked'],
    ['Location is turned off. Switch on GPS and try again.', 'off'],
    ['Could not get your location. Go near a window.', 'failed'],
  ])('"%s" is reported as %s, with no place, and the message is kept for the screen', async (message, status) => {
    mockCoords.mockRejectedValue(new Error(message));
    mount();
    await settle();
    expect(out.point).toBeNull();
    expect(out.status).toBe(status);
    expect(out.message).toBe(message);
  });

  test('a place picked on the map is the manual way out, and it beats the phone', async () => {
    mockCoords.mockRejectedValue(new Error('Location permission is needed to show restaurants near you.'));
    mount();
    await settle();
    expect(out.point).toBeNull();
    act(() => setPickedLocation({ lat: 22.75, lng: 75.89, label: 'Vijay Nagar' }));
    expect(out).toMatchObject({ source: 'picked', status: 'ready', point: { lat: 22.75, lng: 75.89 }, label: 'Vijay Nagar' });
  });

  test('a saved address wins over a picked place', async () => {
    setPickedLocation({ lat: 1, lng: 1, label: 'Somewhere' });
    mockSelected = { id: 'a3', lat: 22.72, lng: 75.86, label: 'Home' };
    mount();
    await settle();
    expect(out.source).toBe('address');
  });

  test('disabled (not on the Food tab): the phone is not asked', async () => {
    mount({ enabled: false });
    await settle();
    expect(mockCoords).not.toHaveBeenCalled();
  });
});

describe('the card shown when there is no place to deliver to', () => {
  const texts = status => {
    let r;
    act(() => {
      r = renderer.create(<LocationGate status={status} onDetect={() => {}} onOpenSettings={() => {}} onPickOnMap={() => {}} onChooseAddress={() => {}} />);
    });
    return JSON.stringify(r.toJSON());
  };
  test('every state says what is wrong and offers the manual way (map or address)', () => {
    for (const st of ['denied', 'blocked', 'off', 'failed', 'none']) {
      const t = texts(st);
      expect(t).toMatch(/Choose on map/);
      expect(t).toMatch(/Choose an address/);
    }
    expect(texts('blocked')).toMatch(/Open Settings/);
    expect(texts('denied')).toMatch(/Use my location/);
    expect(texts('off')).toMatch(/switched off/);
  });
  test('outside every zone: says so and offers another place, not "use my location"', () => {
    let r;
    act(() => {
      r = renderer.create(<LocationGate outOfService message="We don't deliver to this location yet." onDetect={() => {}} onOpenSettings={() => {}} onPickOnMap={() => {}} onChooseAddress={() => {}} />);
    });
    const t = JSON.stringify(r.toJSON());
    expect(t).toMatch(/don't deliver here yet/);
    expect(t).not.toMatch(/Use my location/);
    expect(t).toMatch(/Choose on map/);
  });
});
