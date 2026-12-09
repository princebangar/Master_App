/**
 * @format
 */

import 'react-native-gesture-handler';
import { AppRegistry, Text, TextInput } from 'react-native';
import App from './App';
import { name as appName } from './app.json';
import { registerBackgroundHandler } from './src/utils/push';

registerBackgroundHandler();

// The design sizes are fixed: a phone whose "font size" setting is large must not blow every screen up (dish names, prices, menus).
// maxFontSizeMultiplier 1 keeps the text at the size the screens were designed for; a prop on a single Text still wins.
const capFontScale = Component => {
  const render = Component.render;
  if (typeof render !== 'function') return;
  Component.render = function renderCapped(props, ref) {
    return render.call(this, { maxFontSizeMultiplier: 1, ...props }, ref);
  };
};
capFontScale(Text);
capFontScale(TextInput);

AppRegistry.registerComponent(appName, () => App);
