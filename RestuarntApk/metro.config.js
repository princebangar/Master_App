const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');
const path = require('path');

const userNodeModules = path.resolve(__dirname, '../UserApk/node_modules');

/**
 * Metro configuration
 * https://reactnative.dev/docs/metro
 *
 * @type {import('@react-native/metro-config').MetroConfig}
 */
const config = {
  watchFolders: [__dirname, userNodeModules],
  resolver: {
    nodeModulesPaths: [path.resolve(__dirname, 'node_modules'), userNodeModules],
    enableGlobalPackages: true,
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
