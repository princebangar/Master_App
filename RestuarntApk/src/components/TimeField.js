import React, { useState } from 'react';
import { View } from 'react-native';
import { HelperText, TextInput as PaperInput } from 'react-native-paper';
import { TimePickerModal } from 'react-native-paper-dates';
import { Clock } from 'lucide-react-native';
import { useTheme } from '../theme';
import { fs } from '../theme/typography';
import { starLabel } from '../screens/auth/ui';

const pad = n => String(n).padStart(2, '0');
const parse = v => {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(v || ''));
  return m ? { hours: +m[1], minutes: +m[2] } : null;
};
/** "21:30" -> "9:30 PM" (what the partner reads); the value itself stays "HH:MM", 24-hour, as the server keeps it. */
const show = v => {
  const t = parse(v);
  if (!t) return '';
  const h = t.hours % 12 || 12;
  return `${h}:${pad(t.minutes)} ${t.hours < 12 ? 'AM' : 'PM'}`;
};

/**
 * A Material time field: tapping it opens the Material clock (no keyboard). The value is "HH:MM" (24-hour); `fallback` is where the clock
 * starts when nothing is picked yet (e.g. "09:00").
 */
export default function TimeField({ label, required, value, onChange, error, placeholder = 'Select time', fallback = '09:00', style }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const start = parse(value) || parse(fallback) || { hours: 9, minutes: 0 };
  return (
    <View style={[{ marginTop: 14 }, style]}>
      <PaperInput
        mode="outlined"
        label={starLabel(label, required)}
        placeholder={placeholder}
        value={show(value)}
        editable={false}
        showSoftInputOnFocus={false}
        outlineColor={colors.cardBorder}
        activeOutlineColor={colors.primary}
        textColor={colors.text}
        error={!!error}
        right={<PaperInput.Icon icon={() => <Clock size={20} color={colors.primary} />} onPress={() => setOpen(true)} />}
        onPressIn={() => setOpen(true)}
        accessibilityLabel={`${label}. ${show(value) || 'Not selected'}. Opens a clock`}
        style={{ backgroundColor: colors.cardBg, fontSize: fs.secondary }}
      />
      {!!error && (
        <HelperText type="error" visible padding="none" style={{ marginTop: 4, fontSize: fs.meta }}>
          {error}
        </HelperText>
      )}
      <TimePickerModal
        locale="en"
        visible={open}
        label={label}
        hours={start.hours}
        minutes={start.minutes}
        use24HourClock={false}
        onDismiss={() => setOpen(false)}
        onConfirm={({ hours, minutes }) => {
          setOpen(false);
          onChange(`${pad(hours)}:${pad(minutes)}`);
        }}
      />
    </View>
  );
}
