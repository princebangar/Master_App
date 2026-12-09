import React from 'react';
import { Image, StyleSheet, TouchableOpacity, View } from 'react-native';
import AppText from '../../components/AppText';
import LinearGradient from 'react-native-linear-gradient';
import { ArrowRight, Tag } from 'lucide-react-native';
import { useTheme } from '../../theme';
import { useRestaurant } from '../../context/RestaurantContext';
import { useAppConfig } from '../../context/AppConfigContext';
import { useHeaderGradient } from '../../utils/headerGradient';
import { imageUri } from '../../utils/imageUri';
import { fs, fw } from '../../theme/typography';

/** "Flat 20% OFF on your first order": the admin's banner from Master settings, or else this restaurant's own best live coupon. */
export default function PromoBanner({ onNavigate }) {
  const { colors } = useTheme();
  const gradient = useHeaderGradient();
  const { promo } = useAppConfig();
  const { coupons } = useRestaurant();

  let banner = null;
  if (promo && promo.title) {
    banner = { title: promo.title, subtitle: promo.subtitle, button: promo.button || 'Offers', image: promo.imageUrl };
  } else {
    // Biggest percentage first, then the biggest flat amount.
    const live = (coupons || []).filter(c => c.isActive);
    const best = [...live].sort(
      (a, b) => (b.discountType === 'percentage') - (a.discountType === 'percentage') || b.discountValue - a.discountValue,
    )[0];
    if (best) banner = { title: `Flat ${best.discount}`, subtitle: `Use code ${best.code}`, button: 'Offers', image: '' };
  }
  if (!banner) return null;

  // The numbers in the title are picked out in the accent colour.
  const parts = banner.title.split(/(₹?\d+%?)/g).filter(Boolean);

  return (
    <LinearGradient colors={gradient} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.card}>
      <View style={{ flex: 1, paddingRight: 8 }}>
        <AppText style={styles.title} numberOfLines={2}>
          {parts.map((p, i) => (
            <AppText key={i} style={/\d/.test(p) ? { color: colors.primary } : undefined}>{p}</AppText>
          ))}
        </AppText>
        {!!banner.subtitle && <AppText style={styles.sub} numberOfLines={2}>{banner.subtitle}</AppText>}
        <TouchableOpacity
          style={[styles.btn, { backgroundColor: colors.primary }]}
          onPress={() => onNavigate && onNavigate('offers')}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel={banner.button}
        >
          <AppText style={styles.btnText}>{banner.button}</AppText>
          <ArrowRight color="#FFFFFF" size={15} />
        </TouchableOpacity>
      </View>
      {banner.image ? (
        <Image source={{ uri: imageUri(banner.image) }} style={styles.img} resizeMode="contain" accessibilityIgnoresInvertColors />
      ) : (
        <View style={styles.art}>
          <Tag color={colors.primary} size={44} />
        </View>
      )}
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'center', borderRadius: 22, padding: 18, marginBottom: 14, overflow: 'hidden' },
  title: { color: '#FFFFFF', fontSize: fs.title, fontWeight: fw.bold, letterSpacing: -0.4 },
  sub: { color: 'rgba(255,255,255,0.85)', fontSize: fs.cardTitle, fontWeight: fw.semibold, marginTop: 2 },
  btn: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, height: 38, paddingHorizontal: 16, borderRadius: 19, marginTop: 12 },
  btnText: { color: '#FFFFFF', fontSize: fs.cardTitle, fontWeight: fw.semibold },
  img: { width: 130, height: 110 },
  art: { width: 100, height: 100, borderRadius: 50, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.08)' },
});
