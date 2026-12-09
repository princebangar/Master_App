import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  TouchableOpacity,
  useWindowDimensions,
  Platform,
} from 'react-native';
import Animated, {
  Easing,
  FadeIn,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Path, Defs, Mask, Rect } from 'react-native-svg';
import { X } from 'lucide-react-native';
import { useGuide } from '../navigation/GuideContext';
import { ToastOverlay } from './Kit';

const DIM = 'rgba(5, 18, 12, 0.88)';

// Each step spotlights a real element registered with useGuideTarget (see HomeScreen).
const STEPS = [
  {
    target: 'modules',
    title: 'Everything you need,\nall in one Aodo',
    cta: 'Next ➔',
  },
  {
    target: 'search',
    title: 'Search, order & track\ndeliveries in minutes',
    cta: 'Next ➔',
  },
  {
    target: 'categories',
    title: 'Now, find your favourite\ncategories here',
    cta: 'Start Exploring 🚀',
  },
];

/** Hand-drawn curved arrow; pointing up by default, flipped when the tooltip sits above the target. */
function CurvedArrow({ down }) {
  return (
    <View
      pointerEvents="none"
      style={[s.arrow, down && { transform: [{ scaleY: -1 }] }]}
    >
      <Svg width={72} height={68} viewBox="0 0 72 68" fill="none">
        <Path
          d="M 14 60 C 46 60, 62 42, 54 16"
          stroke="#FFFFFF"
          strokeWidth="2.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <Path
          d="M 45 23 L 54 14 L 64 21"
          stroke="#FFFFFF"
          strokeWidth="2.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </Svg>
    </View>
  );
}

function PulseRing({ rect }) {
  const pulse = useSharedValue(0.35);
  useEffect(() => {
    pulse.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 800, easing: Easing.inOut(Easing.quad) }),
        withTiming(0.35, { duration: 800, easing: Easing.inOut(Easing.quad) }),
      ),
      -1,
    );
  }, [pulse]);
  const style = useAnimatedStyle(() => ({ opacity: pulse.value }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        s.ring,
        {
          left: rect.x,
          top: rect.y,
          width: rect.w,
          height: rect.h,
          borderRadius: rect.radius,
        },
        style,
      ]}
    />
  );
}

export default function UserGuideOverlay() {
  const { guideVisible, stepIndex, nextStep, dismissGuide, totalSteps, getTarget } =
    useGuide();
  const win = useWindowDimensions();
  const [size, setSize] = useState({ w: win.width, h: win.height });
  const [rect, setRect] = useState(null);

  const step = STEPS[stepIndex] || STEPS[0];

  // Measure the real element every time the step (or visibility) changes.
  useEffect(() => {
    setRect(null);
    if (!guideVisible) return undefined;
    const target = getTarget(step.target);
    const node = target && target.ref.current;
    if (!node) return undefined;
    const t = setTimeout(() => {
      node.measureInWindow((x, y, w, h) => {
        if (!w || !h) return;
        const pad = target.pad;
        setRect({
          x: x - pad,
          y: y - pad,
          w: w + pad * 2,
          h: h + pad * 2,
          radius: target.radius + pad,
        });
      });
    }, 60);
    return () => clearTimeout(t);
  }, [guideVisible, step.target, getTarget]);

  if (!guideVisible) return null;

  const below = !rect || rect.y + rect.h / 2 < size.h * 0.55;
  const tooltipPos = !rect
    ? { top: size.h * 0.35 }
    : below
    ? { top: rect.y + rect.h + 6 }
    : { bottom: size.h - rect.y + 6 };

  return (
    <Modal
      visible={guideVisible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={dismissGuide}
    >
      <View
        style={s.overlay}
        onLayout={e =>
          setSize({
            w: e.nativeEvent.layout.width,
            h: e.nativeEvent.layout.height,
          })
        }
      >
        {/* Dim layer with a hole cut out over the real element */}
        <Svg width={size.w} height={size.h} style={StyleSheet.absoluteFill}>
          <Defs>
            <Mask
              id="hole"
              maskUnits="userSpaceOnUse"
              x={0}
              y={0}
              width={size.w}
              height={size.h}
            >
              <Rect x={0} y={0} width={size.w} height={size.h} fill="#FFFFFF" />
              {rect && (
                <Rect
                  x={rect.x}
                  y={rect.y}
                  width={rect.w}
                  height={rect.h}
                  rx={rect.radius}
                  ry={rect.radius}
                  fill="#000000"
                />
              )}
            </Mask>
          </Defs>
          <Rect
            x={0}
            y={0}
            width={size.w}
            height={size.h}
            fill={DIM}
            mask="url(#hole)"
          />
        </Svg>

        {rect && <PulseRing rect={rect} />}

        <View style={s.headerRow}>
          <TouchableOpacity
            activeOpacity={0.7}
            onPress={dismissGuide}
            style={s.skipButton}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          >
            <Text style={s.skipText}>Skip</Text>
            <X size={15} color="#FFFFFF" style={{ marginLeft: 4 }} />
          </TouchableOpacity>
        </View>

        <Animated.View
          key={stepIndex}
          entering={FadeIn.duration(260)}
          style={[s.tooltip, tooltipPos]}
          pointerEvents="box-none"
        >
          {below && rect && <CurvedArrow />}

          <Text style={s.guideTitle}>{step.title}</Text>

          <TouchableOpacity
            activeOpacity={0.85}
            onPress={stepIndex >= totalSteps - 1 ? dismissGuide : nextStep}
            style={s.actionButton}
          >
            <Text style={s.actionButtonText}>{step.cta}</Text>
          </TouchableOpacity>

          <View style={s.dotsRow}>
            {Array.from({ length: totalSteps }).map((_, idx) => (
              <View key={idx} style={[s.dot, stepIndex === idx && s.dotActive]} />
            ))}
          </View>

          {!below && rect && <CurvedArrow down />}
        </Animated.View>
      </View>
      <ToastOverlay />
    </Modal>
  );
}

const s = StyleSheet.create({
  overlay: {
    flex: 1,
  },
  ring: {
    position: 'absolute',
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  headerRow: {
    position: 'absolute',
    top: Platform.OS === 'ios' ? 56 : 42,
    right: 20,
    zIndex: 10,
  },
  skipButton: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderRadius: 20,
  },
  skipText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '500',
  },
  tooltip: {
    position: 'absolute',
    left: 20,
    right: 20,
    alignItems: 'center',
  },
  arrow: {
    alignSelf: 'flex-end',
    marginRight: 24,
    marginBottom: -4,
  },
  guideTitle: {
    color: '#FFFFFF',
    fontSize: 22,
    fontWeight: '600',
    textAlign: 'left',
    alignSelf: 'flex-start',
    lineHeight: 28,
    marginTop: 4,
    marginBottom: 24,
    paddingHorizontal: 8,
    letterSpacing: 0.2,
  },
  actionButton: {
    backgroundColor: '#FFFFFF',
    borderRadius: 999,
    paddingVertical: 14,
    paddingHorizontal: 48,
    minWidth: 240,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOpacity: 0.25,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  actionButtonText: {
    color: '#0A1812',
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: 0.2,
  },
  dotsRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 8,
    marginTop: 28,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: 'rgba(255, 255, 255, 0.3)',
  },
  dotActive: {
    width: 24,
    backgroundColor: '#FFFFFF',
  },
});
