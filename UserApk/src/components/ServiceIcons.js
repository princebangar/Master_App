import React from 'react';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

/*
 * Small full-colour illustrations for the Home service switcher (Food / Rides / Dailyneeds / Services).
 * They stay in colour whether selected or not, with a dark outline so they read on the dark track and on the bright pill.
 */
const INK = '#2D1B00';

export const BurgerIcon = React.memo(function BurgerIcon({ size = 26 }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 64 64" fill="none">
      <Path d="M12 30C12 18 20 12 32 12C44 12 52 18 52 30H12Z" fill="#F4A261" stroke={INK} strokeWidth={2.5} strokeLinejoin="round" />
      <Circle cx={24} cy={21} r={1.6} fill="#FFF3D6" />
      <Circle cx={32} cy={18} r={1.6} fill="#FFF3D6" />
      <Circle cx={40} cy={21} r={1.6} fill="#FFF3D6" />
      <Path d="M10 32C10 32 14 36 21 36C28 36 30 32 35 32C40 32 43 36 48 36C53 36 54 32 54 32" fill="#2A9D8F" stroke={INK} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
      <Path d="M10 36L14 40L50 40L54 36" fill="#E9C46A" stroke={INK} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
      <Rect x={14} y={40} width={36} height={6} rx={3} fill="#8B5E3C" stroke={INK} strokeWidth={2.5} />
      <Path d="M16 46C16 52 22 54 32 54C42 54 48 52 48 46H16Z" fill="#F4A261" stroke={INK} strokeWidth={2.5} strokeLinejoin="round" />
    </Svg>
  );
});

export const GroceryIcon = React.memo(function GroceryIcon({ size = 26 }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 64 64" fill="none">
      {/* greens, a carrot and a milk bottle in the basket */}
      <Path d="M18 28C14 18 18 10 24 8C25 16 24 22 22 28Z" fill="#22C55E" stroke={INK} strokeWidth={2} strokeLinejoin="round" />
      <Rect x={36} y={10} width={10} height={18} rx={3} fill="#FFFFFF" stroke={INK} strokeWidth={2} />
      <Rect x={37.5} y={6} width={7} height={5} rx={1.5} fill="#3B82F6" stroke={INK} strokeWidth={1.6} />
      <Path d="M27 28L32 12L35 13L31 28Z" fill="#F97316" stroke={INK} strokeWidth={1.8} strokeLinejoin="round" />
      {/* basket */}
      <Path d="M8 28H56L51 52C50.5 54.5 48.5 56 46 56H18C15.5 56 13.5 54.5 13 52Z" fill="#FBBF24" stroke={INK} strokeWidth={2.5} strokeLinejoin="round" />
      <Path d="M6 26H58V31H6Z" fill="#D97706" stroke={INK} strokeWidth={2.5} strokeLinejoin="round" />
      <Path d="M22 36V48M32 36V48M42 36V48" stroke={INK} strokeWidth={2.5} strokeLinecap="round" />
    </Svg>
  );
});

export const TaxiIcon = React.memo(function TaxiIcon({ size = 26 }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 64 64" fill="none">
      <Rect x={22} y={10} width={20} height={7} rx={2} fill="#1E293B" stroke="#0F172A" strokeWidth={2} />
      <Rect x={26} y={11.5} width={12} height={4} rx={1} fill="#FDE68A" />
      <Path d="M14 24H50L46 17H18L14 24Z" fill="#FFC400" stroke="#0F172A" strokeWidth={2.5} strokeLinejoin="round" />
      <Path d="M12 24H52C54.2 24 56 25.8 56 28V38C56 40.2 54.2 42 52 42H12C9.8 42 8 40.2 8 38V28C8 25.8 9.8 24 12 24Z" fill="#FFC400" stroke="#0F172A" strokeWidth={2.5} strokeLinejoin="round" />
      <Rect x={20} y={30} width={10} height={6} rx={1} fill="#FEF9E7" stroke="#0F172A" strokeWidth={1.5} />
      <Rect x={34} y={30} width={10} height={6} rx={1} fill="#FEF9E7" stroke="#0F172A" strokeWidth={1.5} />
      <Circle cx={18} cy={42} r={5} fill="#1E293B" stroke="#0F172A" strokeWidth={2} />
      <Circle cx={46} cy={42} r={5} fill="#1E293B" stroke="#0F172A" strokeWidth={2} />
      <Circle cx={18} cy={42} r={2} fill="#E2E8F0" />
      <Circle cx={46} cy={42} r={2} fill="#E2E8F0" />
    </Svg>
  );
});

export const ToolboxIcon = React.memo(function ToolboxIcon({ size = 26 }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 64 64" fill="none">
      <Path d="M24 20V14C24 12 25.5 10 28 10H36C38.5 10 40 12 40 14V20" stroke={INK} strokeWidth={3} strokeLinecap="round" />
      <Rect x={8} y={20} width={48} height={34} rx={5} fill="#A78BFA" stroke={INK} strokeWidth={2.5} />
      <Path d="M8 33H56" stroke={INK} strokeWidth={2.5} />
      <Rect x={27} y={29} width={10} height={8} rx={2} fill="#FDE68A" stroke={INK} strokeWidth={2} />
    </Svg>
  );
});

/** The illustration for a service key of the switcher. */
export const SERVICE_ICON = { food: BurgerIcon, grocery: GroceryIcon, taxi: TaxiIcon, services: ToolboxIcon };
