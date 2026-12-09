/* eslint-env jest */
require('react-native-gesture-handler/jestSetup');

jest.mock('react-native-worklets', () => ({}));
jest.mock('react-native-reanimated', () => {
  const RN = require('react-native');
  const id = v => v;
  const chain = new Proxy({}, { get: () => () => chain });
  return {
    __esModule: true,
    default: {
      View: RN.View,
      Image: RN.Image,
      Text: RN.Text,
      ScrollView: RN.ScrollView,
      createAnimatedComponent: c => c,
    },
    FadeIn: chain,
    FadeOut: chain,
    FadeInDown: chain,
    FadeOutUp: chain,
    Extrapolation: { CLAMP: 'clamp' },
    useAnimatedScrollHandler: () => () => {},
    useAnimatedRef: () => ({ current: null }),
    useFrameCallback: () => {},
    scrollTo: () => {},
    SlideInDown: chain,
    SlideOutDown: chain,
    Easing: { out: id, in: id, cubic: id, quad: id, inOut: id, ease: id, linear: id, bezier: () => id },
    useSharedValue: v => ({ value: v }),
    useAnimatedStyle: fn => fn(),
    withTiming: id,
    withSpring: id,
    withDelay: (_d, v) => v,
    withRepeat: id,
    withSequence: (...v) => v[v.length - 1],
    useReducedMotion: () => false,
    interpolate: (v, input, output) => (v <= input[0] ? output[0] : output[output.length - 1]),
    runOnJS: f => f,
    withSpring: id,
    cancelAnimation: () => {},
  };
});

// Play in-app updates (utils/appUpdate.js): its native module (and react-native-device-info's) does not exist under jest
jest.mock('sp-react-native-in-app-updates', () => {
  class SpInAppUpdates {
    checkNeedsUpdate() {
      return Promise.resolve({ shouldUpdate: false });
    }
    startUpdate() {
      return Promise.resolve();
    }
    installUpdate() {}
    addStatusUpdateListener() {}
    removeStatusUpdateListener() {}
  }
  return { __esModule: true, default: SpInAppUpdates, IAUUpdateKind: { FLEXIBLE: 0, IMMEDIATE: 1 }, IAUInstallStatus: {} };
});
jest.mock('react-native-device-info', () => ({
  __esModule: true,
  default: { getVersion: () => '1.0.0', getBuildNumber: () => '1', getUniqueId: async () => 'test-device' },
  getVersion: () => '1.0.0',
  getBuildNumber: () => '1',
}));

jest.mock('@react-native-firebase/messaging', () => ({
  getMessaging: jest.fn(() => ({})),
  getToken: jest.fn(async () => 'test-token'),
  onMessage: jest.fn(() => () => {}),
  setBackgroundMessageHandler: jest.fn(),
  subscribeToTopic: jest.fn(() => Promise.resolve()),
  onTokenRefresh: jest.fn(() => () => {}),
  getInitialNotification: jest.fn(() => Promise.resolve(null)),
  onNotificationOpenedApp: jest.fn(() => () => {}),
}));

jest.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map();
  return {
    __esModule: true,
    default: {
      getItem: jest.fn(async k => (store.has(k) ? store.get(k) : null)),
      setItem: jest.fn(async (k, v) => {
        store.set(k, v);
      }),
      removeItem: jest.fn(async k => {
        store.delete(k);
      }),
    },
  };
});

jest.mock('react-native-maps', () => {
  const RN = require('react-native');
  const View = RN.View;
  return {
    __esModule: true,
    default: View,
    Marker: View,
    Polyline: View,
    PROVIDER_GOOGLE: 'google',
  };
});
jest.mock('@react-native-community/geolocation', () => ({
  __esModule: true,
  default: { getCurrentPosition: jest.fn(), watchPosition: jest.fn(), clearWatch: jest.fn() },
}));

// No server in unit tests: every request fails the way an offline phone's would.
global.fetch = jest.fn(() => Promise.reject(new TypeError('Network request failed')));
jest.mock('react-native-razorpay', () => ({ __esModule: true, default: { open: jest.fn() } }));

// no live connection in unit tests: a stand-in socket that never connects
jest.mock('socket.io-client', () => {
  const sock = {
    connected: false,
    active: false,
    onAny: jest.fn(),
    offAny: jest.fn(),
    on: jest.fn(),
    emit: jest.fn(),
    connect: jest.fn(),
    disconnect: jest.fn(),
    removeAllListeners: jest.fn(),
  };
  return { io: jest.fn(() => sock) };
});

jest.mock('react-native-image-picker', () => ({ launchImageLibrary: jest.fn(() => Promise.resolve({ didCancel: true })) }));
