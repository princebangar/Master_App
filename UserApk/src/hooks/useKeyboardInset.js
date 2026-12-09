import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';

/**
 * How far the on-screen keyboard covers the bottom of the screen, on Android only.
 * The app draws edge to edge, so Android no longer shrinks the window when the keyboard opens ("adjustResize" has no effect):
 * a screen with an input at the bottom (chat) must lift it by this much itself. iOS keeps using KeyboardAvoidingView, so 0 there.
 */
export function useKeyboardInset() {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS !== 'android') return undefined;
    const show = Keyboard.addListener('keyboardDidShow', e => setHeight(Math.max(0, Math.round(e?.endCoordinates?.height || 0))));
    const hide = Keyboard.addListener('keyboardDidHide', () => setHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return height;
}
