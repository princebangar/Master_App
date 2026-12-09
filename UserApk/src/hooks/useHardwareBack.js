import { useCallback } from 'react';
import { BackHandler } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';

/**
 * While `active` is true and this screen is the one in front, the phone's back key runs `onBack` instead of leaving the screen.
 * For a step inside a screen (the code step of log in, a full-page search) where "back" means the step before, not the previous screen.
 */
export function useHardwareBack(active, onBack) {
  useFocusEffect(
    useCallback(() => {
      if (!active) return undefined;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        onBack();
        return true;
      });
      return () => sub.remove();
    }, [active, onBack]),
  );
}
