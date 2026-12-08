const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

const defaultConfig = getDefaultConfig(__dirname);

/**
 * Metro configuration
 * https://reactnative.dev/docs/metro
 *
 * glb (glTF binary models), ktx (IBL / skybox cubemaps) and wav (SFX) are bundled as assets.
 *
 * @type {import('@react-native/metro-config').MetroConfig}
 */
const config = {
  resolver: {
    assetExts: [...defaultConfig.resolver.assetExts, 'glb', 'gltf', 'ktx', 'wav'],
  },
};

module.exports = mergeConfig(defaultConfig, config);
