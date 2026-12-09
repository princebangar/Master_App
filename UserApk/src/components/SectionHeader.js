import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { ArrowRight } from 'lucide-react-native';
import { useTheme, useThemedStyles } from '../theme';
import Press from './Pressable';
export default function SectionHeader({ title, onPress }) {
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  return (
    <View style={s.row}>
      <Text style={s.title}>{title}</Text>
      <Press onPress={onPress} style={s.link}>
        <Text style={s.linkText}>View All</Text>
        <ArrowRight size={16} color={colors.blueBright} />
      </Press>
    </View>
  );
}
const makeStyles = colors => StyleSheet.create({
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    marginTop: 20,
    marginBottom: 10,
  },
  title: { fontSize: 20, fontWeight: '600', color: colors.text },
  link: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  linkText: { color: colors.blueBright, fontWeight: '500', fontSize: 14 },
});
