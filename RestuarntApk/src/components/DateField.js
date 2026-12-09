import React, { useMemo, useState } from 'react';
import { View } from 'react-native';
import { HelperText, TextInput as PaperInput } from 'react-native-paper';
import { DatePickerModal } from 'react-native-paper-dates';
import { Calendar } from 'lucide-react-native';
import { useTheme } from '../theme';
import { fs } from '../theme/typography';
import { starLabel } from '../screens/auth/ui';

const pad = n => String(n).padStart(2, '0');
const toText = dt => `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
const parse = v => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || ''));
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : undefined;
};
const tomorrow = () => {
  const t = new Date();
  t.setHours(0, 0, 0, 0);
  t.setDate(t.getDate() + 1);
  return t;
};

/**
 * A Material date field: tapping it opens the Material date picker (no keyboard). The value is "YYYY-MM-DD".
 * Days before `min` ({ y, m (0-based), d }, default: tomorrow, because it is used for expiry dates) cannot be picked.
 */
export default function DateField({ label, required, value, onChange, error, placeholder = 'Select a date', min }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const lowest = useMemo(() => (min ? new Date(min.y, min.m, min.d) : tomorrow()), [min]);
  const picked = parse(value);
  return (
    <View style={{ marginTop: 14 }}>
      <PaperInput
        mode="outlined"
        label={starLabel(label, required)}
        placeholder={placeholder}
        value={value || ''}
        editable={false}
        showSoftInputOnFocus={false}
        outlineColor={colors.cardBorder}
        activeOutlineColor={colors.primary}
        textColor={colors.text}
        error={!!error}
        right={<PaperInput.Icon icon={() => <Calendar size={20} color={colors.primary} />} onPress={() => setOpen(true)} />}
        onPressIn={() => setOpen(true)}
        accessibilityLabel={`${label}. ${value || 'Not selected'}. Opens a calendar`}
        style={{ backgroundColor: colors.cardBg, fontSize: fs.secondary }}
      />
      {!!error && (
        <HelperText type="error" visible padding="none" style={{ marginTop: 4, fontSize: fs.meta }}>
          {error}
        </HelperText>
      )}
      <DatePickerModal
        locale="en"
        mode="single"
        visible={open}
        label={label}
        date={picked}
        validRange={{ startDate: lowest }}
        onDismiss={() => setOpen(false)}
        onConfirm={({ date }) => {
          setOpen(false);
          if (date) onChange(toText(date));
        }}
      />
    </View>
  );
}
