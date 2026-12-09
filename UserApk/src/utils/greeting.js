import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

/**
 * The home greeting, from the phone's own local time (its own time zone, never a fixed one).
 *   5:00-11:59 Good Morning · 12:00-16:59 Good Afternoon · 17:00-20:59 Good Evening · 21:00-4:59 Good Night
 */
export const greetingFor = (date = new Date()) => {
  const h = date.getHours();
  if (h >= 5 && h < 12) return 'Good Morning';
  if (h >= 12 && h < 17) return 'Good Afternoon';
  if (h >= 17 && h < 21) return 'Good Evening';
  return 'Good Night';
};

/** The meal people are usually after at this hour; used to word the dish rail ("Popular for lunch"). */
export const mealFor = (date = new Date()) => {
  const h = date.getHours();
  if (h >= 5 && h < 11) return 'breakfast';
  if (h >= 11 && h < 16) return 'lunch';
  if (h >= 16 && h < 19) return 'snacks';
  if (h >= 19 && h < 23) return 'dinner';
  return 'late night';
};

const BOUNDARIES = [5, 11, 12, 16, 17, 19, 21, 23]; // greeting and meal changes

/** Milliseconds from `date` to the next hour at which the greeting or the meal changes. */
export const msUntilNextChange = (date = new Date()) => {
  const next = new Date(date);
  const h = BOUNDARIES.find(b => b > date.getHours());
  if (h === undefined) {
    next.setDate(next.getDate() + 1);
    next.setHours(BOUNDARIES[0], 0, 0, 0);
  } else {
    next.setHours(h, 0, 0, 0);
  }
  return Math.max(1000, next - date);
};

/** { greeting, meal } that updates by itself when the app stays open across a time change, and when it comes back to the front. */
export function useGreeting() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        setNow(new Date());
        arm();
      }, msUntilNextChange(new Date()) + 500);
    };
    arm();
    const sub = AppState.addEventListener('change', st => {
      if (st === 'active') {
        setNow(new Date());
        arm();
      }
    });
    return () => {
      clearTimeout(timer);
      sub.remove();
    };
  }, []);
  return { greeting: greetingFor(now), meal: mealFor(now) };
}
