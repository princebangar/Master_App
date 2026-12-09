/**
 * Live check of the app's API layer against a running backend (npm run test:live).
 * It uses the same src/api modules the screens use, with no screens and no mocks of the server.
 * Needs the backend on http://localhost:5000 and the dev data (npm run seed:restaurants, seed:menu and seed:taxi in Backend-v2).
 */
module.exports = {
  testEnvironment: 'node',
  testMatch: ['<rootDir>/__tests__/live/**/*.test.js'],
  transform: { '^.+\\.[jt]sx?$': 'babel-jest' },
  globals: { __DEV__: true },
  moduleNameMapper: {
    '^@react-native-async-storage/async-storage$': '<rootDir>/__tests__/live/asyncStorageStub.js',
  },
};
