const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

/**
 * Metro configuration
 * https://reactnative.dev/docs/metro
 *
 * @type {import('@react-native/metro-config').MetroConfig}
 */
// inlineRequires: a module is loaded the first time it is used, not all at launch (a lot of screens are only opened later)
const config = {
  transformer: {
    getTransformOptions: async () => ({ transform: { experimentalImportSupport: false, inlineRequires: true } }),
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
