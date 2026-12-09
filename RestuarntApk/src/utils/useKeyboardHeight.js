import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';

/**
 * Height of the on-screen keyboard (0 when hidden).
 *
 * The app draws edge to edge, so on Android the keyboard OVERLAYS the window instead of resizing it
 * (`adjustResize` has no effect, and a Modal is a separate window with the same behaviour). Screens and sheets pad
 * their bottom by this value so inputs and buttons stay visible above the keyboard.
 * iOS returns 0: its screens use KeyboardAvoidingView.
 */
export default function useKeyboardHeight() {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS !== 'android') return undefined;
    const show = Keyboard.addListener('keyboardDidShow', e => setHeight(Math.round(e.endCoordinates?.height || 0)));
    const hide = Keyboard.addListener('keyboardDidHide', () => setHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return height;
}
