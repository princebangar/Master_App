import React from 'react';
import { Text } from 'react-native';
import renderer, { act } from 'react-test-renderer';

// the phone's speech engine and permission prompt are replaced by controllable fakes
const mockListen = jest.fn();
const mockPermission = jest.fn();
const mockGranted = jest.fn();
jest.mock('../src/utils/speech', () => {
  const actual = jest.requireActual('../src/utils/speech');
  return { ...actual, speechSupported: () => true, ensureMicPermission: (...a) => mockPermission(...a), micAlreadyGranted: (...a) => mockGranted(...a), listen: (...a) => mockListen(...a) };
});

import { useVoiceSearch } from '../src/hooks/useVoiceSearch';
import { speechErrorFor } from '../src/utils/speech';

let api;
const onText = jest.fn();
function Probe() {
  api = useVoiceSearch({ onText });
  return <Text>{api.status}</Text>;
}
const mount = () => {
  let r;
  act(() => {
    r = renderer.create(<Probe />);
  });
  return r;
};
const flush = () => act(async () => {});

beforeEach(() => {
  jest.clearAllMocks();
  mockPermission.mockResolvedValue('granted');
  mockGranted.mockResolvedValue(true);
});

describe('voice search state machine', () => {
  test('first time (microphone not yet allowed): explains why before any system prompt, then asks only when the customer agrees', async () => {
    mockGranted.mockResolvedValue(false);
    mount();
    await act(async () => {
      await api.start();
    });
    expect(api.error.kind).toBe('primer');
    expect(mockPermission).not.toHaveBeenCalled();
    expect(mockListen).not.toHaveBeenCalled();
    mockListen.mockResolvedValue({ cancel: jest.fn(), stop: jest.fn() });
    await act(async () => {
      await api.start(undefined, true); // "Allow microphone"
    });
    expect(mockPermission).toHaveBeenCalledTimes(1);
    expect(mockListen).toHaveBeenCalledTimes(1);
  });

  test('permission denied: an explanation and a way forward, and the recogniser is never started', async () => {
    mockGranted.mockResolvedValue(false);
    mockPermission.mockResolvedValue('denied');
    mount();
    await act(async () => {
      await api.start(undefined, true);
    });
    expect(api.status).toBe('error');
    expect(api.error.kind).toBe('permission');
    expect(api.error.message).toMatch(/microphone/i);
    expect(mockListen).not.toHaveBeenCalled();
  });

  test('permission blocked ("do not ask again"): says to open Settings', async () => {
    mockGranted.mockResolvedValue(false);
    mockPermission.mockResolvedValue('blocked');
    mount();
    await act(async () => {
      await api.start(undefined, true);
    });
    expect(api.error.kind).toBe('blocked');
    expect(api.error.message).toMatch(/Settings/);
  });

  test('listens, shows the words as they come, and hands the final text over once', async () => {
    let handlers;
    mockListen.mockImplementation(async h => {
      handlers = h;
      return { cancel: jest.fn(), stop: jest.fn() };
    });
    mount();
    await act(async () => {
      await api.start('hi-IN');
    });
    expect(mockListen).toHaveBeenCalledWith(expect.objectContaining({ locale: 'hi-IN' }));
    act(() => handlers.onStart());
    expect(api.status).toBe('listening');
    act(() => handlers.onPartial('chicken bir'));
    expect(api.partial).toBe('chicken bir');
    act(() => handlers.onResult('chicken biryani'));
    expect(onText).toHaveBeenCalledTimes(1);
    expect(onText).toHaveBeenCalledWith('chicken biryani');
    expect(api.status).toBe('idle');
  });

  test('nothing heard, a network failure and a busy engine each give their own message and can be retried', async () => {
    let handlers;
    mockListen.mockImplementation(async h => {
      handlers = h;
      return { cancel: jest.fn(), stop: jest.fn() };
    });
    mount();
    for (const [code, kind] of [[7, 'nomatch'], [6, 'nomatch'], [2, 'network'], [8, 'busy'], [3, 'audio']]) {
      await act(async () => {
        await api.start();
      });
      act(() => handlers.onError(speechErrorFor(code)));
      expect(api.status).toBe('error');
      expect(api.error.kind).toBe(kind);
      expect(api.error.message.length).toBeGreaterThan(10);
    }
    expect(onText).not.toHaveBeenCalled();
  });

  test('an empty final result is an error, not an empty search', async () => {
    let handlers;
    mockListen.mockImplementation(async h => {
      handlers = h;
      return { cancel: jest.fn(), stop: jest.fn() };
    });
    mount();
    await act(async () => {
      await api.start();
    });
    act(() => handlers.onResult(''));
    expect(api.status).toBe('error');
    expect(onText).not.toHaveBeenCalled();
  });

  test('leaving the screen drops the listening session', async () => {
    const cancel = jest.fn();
    mockListen.mockResolvedValue({ cancel, stop: jest.fn() });
    const r = mount();
    await act(async () => {
      await api.start();
    });
    act(() => r.unmount());
    await flush();
    expect(cancel).toHaveBeenCalled();
  });

  test('a recogniser that fails to start is a readable error', async () => {
    mockListen.mockRejectedValue(new Error('This phone has no speech recognition service.'));
    mount();
    await act(async () => {
      await api.start();
    });
    expect(api.status).toBe('error');
    expect(api.error.message).toMatch(/speech recognition/);
  });
});
