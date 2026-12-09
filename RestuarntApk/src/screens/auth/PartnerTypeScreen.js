import React from 'react';
import { Image, ScrollView, StatusBar, StyleSheet, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import AppText from '../../components/AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowRight, Check, ChevronRight, Handshake, ShieldCheck, ShoppingBasket, UtensilsCrossed, Wrench } from 'lucide-react-native';
import { useTheme } from '../../theme';
import { useAuthStyles } from './ui';
import Hero from './Hero';
import { GradientButton, IconCircle, Waves } from './Decor';
import { fs, lh, fw } from '../../theme/typography';

// Every colour on this screen follows the admin's brand colour (`primary`). The photos are in assets/partner.
const OPTIONS = [
  {
    type: 'restaurant',
    title: 'Restaurant\nPartner',
    points: ['Sell delicious food', 'Manage orders'],
    art: require('../../assets/partner/restaurant.webp'),
    Icon: UtensilsCrossed,
  },
  {
    type: 'grocery',
    title: 'Grocery\nPartner',
    points: ['Sell daily needs', 'Fresh vegetables'],
    art: require('../../assets/partner/grocery.webp'),
    Icon: ShoppingBasket,
  },
];

/** First screen after the splash: what kind of partner are you? The answer picks the sign-up (or sign-in) flow. */
// Which module (Master > Feature flags) each kind belongs to: a kind whose module is switched off is not offered.
const MODULE_OF = { restaurant: 'food', grocery: 'qc', worker: 'services' };

export default function PartnerTypeScreen({ onPick, features = {} }) {
  const kindOn = k => features[MODULE_OF[k]] !== false;
  const options = OPTIONS.filter(o => kindOn(o.type));
  const s = useAuthStyles();
  const { colors } = useTheme();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const card = { backgroundColor: colors.cardBg, borderColor: colors.cardBorder };

  return (
    <View style={s.screen}>
      <StatusBar barStyle="light-content" backgroundColor="transparent" translucent />
      <ScrollView contentContainerStyle={{ flexGrow: 1 }} bounces={false} showsVerticalScrollIndicator={false}>
        <Hero
          width={width}
          minHeight={Math.round(height * 0.34)}
          overlap={4}
          rounded
          left
          Icon={Handshake}
          localImage={require('../../assets/partner/hero.webp')}
          title="Join as a Partner"
          subtitle="Choose what you run. Already registered? Pick the same type and sign in with your number."
        />

        <View style={{ flexGrow: 1, paddingBottom: insets.bottom + 96 }}>
          <Waves left={colors.primary} right={colors.primary} height={90} />

          {options.length ? <View style={styles.cards}>
            {options.map(({ type, title, points, art, Icon }) => (
              <TouchableOpacity
                key={type}
                activeOpacity={0.9}
                onPress={() => onPick(type)}
                accessibilityRole="button"
                accessibilityLabel={`${title.replace('\n', ' ')} register`}
                style={[styles.card, card]}
              >
                <View style={[styles.art, { backgroundColor: colors.primaryLight }]}>
                  <Image source={art} style={styles.artImage} resizeMode="cover" accessibilityIgnoresInvertColors />
                  <IconCircle size={28} bg={colors.primary} style={styles.badge}>
                    <Icon color="#fff" size={15} />
                  </IconCircle>
                </View>

                <View style={styles.cardBody}>
                  <AppText style={[styles.cardTitle, { color: colors.text }]}>{title}</AppText>
                  <View style={styles.points}>
                    {points.map(p => (
                      <View key={p} style={styles.point}>
                        <IconCircle size={14} bg={colors.primaryLight}>
                          <Check color={colors.primary} size={9} strokeWidth={3.5} />
                        </IconCircle>
                        <AppText numberOfLines={1} style={[styles.pointText, { color: colors.textSecondary }]}>{p}</AppText>
                      </View>
                    ))}
                  </View>
                  {/* the whole card is the button; this one only looks like it */}
                  <View pointerEvents="none" importantForAccessibility="no-hide-descendants">
                    <GradientButton compact title="Register now" color={colors.primary} trailingIcon={ArrowRight} />
                  </View>
                </View>
              </TouchableOpacity>
            ))}
          </View> : null}

          {/* Home services: a person who goes to the customer's address (own sign-up, no shop) */}
          {kindOn('worker') ? <TouchableOpacity
            activeOpacity={0.9}
            onPress={() => onPick('worker')}
            accessibilityRole="button"
            accessibilityLabel="Service partner register"
            style={[styles.service, card]}
          >
            <View style={[styles.serviceArt, { backgroundColor: colors.primaryLight }]}>
              <Image source={require('../../assets/partner/service.webp')} style={styles.artImage} resizeMode="cover" accessibilityIgnoresInvertColors />
              <IconCircle size={26} bg={colors.primary} style={styles.badge}>
                <Wrench color="#fff" size={14} />
              </IconCircle>
            </View>
            <View style={styles.serviceText}>
              <AppText style={[styles.serviceTitle, { color: colors.text }]}>Service Partner</AppText>
              <View style={styles.point}>
                <IconCircle size={14} bg={colors.primaryLight}>
                  <Check color={colors.primary} size={9} strokeWidth={3.5} />
                </IconCircle>
                <AppText style={[styles.pointText, { color: colors.textSecondary }]}>Give home services like AC repair, plumbing, cleaning</AppText>
              </View>
            </View>
            <ChevronRight color={colors.textSecondary} size={20} />
          </TouchableOpacity> : null}

          {/* What the partner app really does and how an application is handled (nothing here is a claim about numbers or earnings) */}
          <View style={styles.note}>
            <AppText style={[styles.noteTitle, { color: colors.text }]}>Your business, in one app</AppText>
            <AppText style={[styles.noteText, { color: colors.textSecondary }]}>Manage your orders, menu and payouts all in one place.</AppText>
            <View style={styles.noteRow}>
              <ShieldCheck color={colors.primary} size={16} />
              <AppText style={[styles.noteText, styles.noteRowText, { color: colors.textSecondary }]}>Every application is checked by our team before your account goes live.</AppText>
            </View>
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const shadow = { shadowColor: '#000', shadowOpacity: 0.1, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 4 };

const styles = StyleSheet.create({
  cards: { flexDirection: 'row', paddingHorizontal: 16, marginTop: 14, gap: 10 },
  card: { flex: 1, borderRadius: 22, borderWidth: 1, padding: 5, ...shadow },
  art: { height: 124, borderRadius: 17, overflow: 'hidden' },
  artImage: { width: '100%', height: '100%' },
  badge: { position: 'absolute', top: 8, left: 8 },
  cardBody: { flexGrow: 1, paddingHorizontal: 6, paddingTop: 9, paddingBottom: 4 },
  cardTitle: { fontSize: fs.cardTitle, lineHeight: lh.cardTitle, fontWeight: fw.bold },
  points: { flexGrow: 1, marginTop: 6, marginBottom: 9, gap: 4 },
  point: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  pointText: { flex: 1, fontSize: fs.meta, lineHeight: lh.meta },
  service: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 16, marginTop: 12, padding: 5, paddingRight: 12, borderRadius: 22, borderWidth: 1, ...shadow },
  serviceArt: { width: '32%', height: 78, borderRadius: 17, overflow: 'hidden' },
  serviceText: { flex: 1, marginLeft: 12, marginRight: 4, gap: 5 },
  note: { marginHorizontal: 20, marginTop: 22, alignItems: 'center' },
  noteTitle: { fontSize: fs.cardTitle, lineHeight: lh.cardTitle, fontWeight: fw.bold },
  noteText: { fontSize: fs.meta, lineHeight: lh.meta, textAlign: 'center', marginTop: 4 },
  noteRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10 },
  noteRowText: { flexShrink: 1, marginTop: 0, textAlign: 'left' },
  serviceTitle: { fontSize: fs.cardTitle, lineHeight: lh.cardTitle, fontWeight: fw.bold },
});
