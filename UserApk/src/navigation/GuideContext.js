import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { loadPref, savePref, PREF } from '../utils/storage';

const GuideContext = createContext({
  guideVisible: false,
  stepIndex: 0,
  hasSeenGuide: false,
  showGuide: () => {},
  showGuideIfFirstTime: () => {},
  dismissGuide: () => {},
  nextStep: () => {},
  prevStep: () => {},
  registerTarget: () => () => {},
  getTarget: () => null,
  totalSteps: 3,
});

export function GuideProvider({ children }) {
  const [guideVisible, setGuideVisible] = useState(false);
  // true until the saved answer is read, so the guide never flashes up for someone who has already seen it
  const [hasSeenGuide, setSeen] = useState(true);
  const [stepIndex, setStepIndex] = useState(0);
  const setHasSeenGuide = useCallback(v => {
    setSeen(v);
    if (v) savePref(PREF.guideSeen, true);
  }, []);
  useEffect(() => {
    loadPref(PREF.guideSeen, false).then(seen => setSeen(!!seen));
  }, []);
  const totalSteps = 3;
  // id -> { ref, radius, pad } for real UI elements the guide spotlights
  const targetsRef = useRef({});

  const registerTarget = useCallback((id, target) => {
    targetsRef.current[id] = target;
    return () => {
      if (targetsRef.current[id] === target) delete targetsRef.current[id];
    };
  }, []);

  const getTarget = useCallback(id => targetsRef.current[id] || null, []);

  const showGuide = useCallback((initialStep = 0) => {
    setStepIndex(initialStep);
    setGuideVisible(true);
  }, []);

  const showGuideIfFirstTime = useCallback(() => {
    if (!hasSeenGuide) {
      setHasSeenGuide(true);
      setStepIndex(0);
      setGuideVisible(true);
    }
  }, [hasSeenGuide, setHasSeenGuide]);

  const dismissGuide = useCallback(() => {
    setGuideVisible(false);
    setHasSeenGuide(true);
  }, [setHasSeenGuide]);

  const nextStep = useCallback(() => {
    setStepIndex(prev => {
      if (prev >= totalSteps - 1) {
        setGuideVisible(false);
        setHasSeenGuide(true);
        return 0;
      }
      return prev + 1;
    });
  }, [totalSteps, setHasSeenGuide]);

  const prevStep = useCallback(() => {
    setStepIndex(prev => Math.max(0, prev - 1));
  }, []);

  const value = useMemo(
    () => ({
      guideVisible,
      stepIndex,
      hasSeenGuide,
      showGuide,
      showGuideIfFirstTime,
      dismissGuide,
      nextStep,
      prevStep,
      registerTarget,
      getTarget,
      totalSteps,
    }),
    [
      guideVisible,
      stepIndex,
      hasSeenGuide,
      showGuide,
      showGuideIfFirstTime,
      dismissGuide,
      nextStep,
      prevStep,
      registerTarget,
      getTarget,
      totalSteps,
    ],
  );

  return <GuideContext.Provider value={value}>{children}</GuideContext.Provider>;
}

export const useGuide = () => useContext(GuideContext);

/**
 * Marks a real element as a guide spotlight target. Attach the returned ref
 * (with collapsable={false}) to the View that should be highlighted.
 */
export function useGuideTarget(id, { radius = 16, pad = 6 } = {}) {
  const { registerTarget } = useGuide();
  const ref = useRef(null);
  useEffect(
    () => registerTarget(id, { ref, radius, pad }),
    [registerTarget, id, radius, pad],
  );
  return ref;
}
