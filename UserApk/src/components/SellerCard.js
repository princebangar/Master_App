import React from 'react';
import { Share, StyleSheet, Text, View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { ArrowLeft, Bike, Clock, MapPin, Package, Share2, Star, Store } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles, useVertical } from '../theme';
import NetImage from './NetImage';
import Press from './Pressable';
import { HomeHeart, sellerWishItem } from './HomeAdd';

/**
 * The seller's page header on Dailyneeds: cover photo (with a heart to save the seller and a share button), logo, name, rating,
 * open / closed, delivery time, distance, hours, the seller's offer and an About block with the full address.
 * `store` is the mapped store; `productCount` is how many products the seller lists (optional).
 * `photo` is shown when the seller has no cover or logo of its own.
 */
function Stat({ icon: Icon, value, label, tint }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <View style={s.stat}>
      <View style={s.statTop}>
        <Icon size={14} color={tint || colors.textSecondary} fill={Icon === Star ? tint : 'none'} />
        <Text style={s.statValue} numberOfLines={1}>{value}</Text>
      </View>
      <Text style={s.statLabel} numberOfLines={1}>{label}</Text>
    </View>
  );
}

function About({ icon: Icon, title, text }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <View style={s.aboutRow}>
      <View style={s.aboutIcon}>
        <Icon size={16} color={colors.textSecondary} />
      </View>
      <View style={s.flex}>
        <Text style={s.aboutTitle}>{title}</Text>
        <Text style={s.aboutText}>{text}</Text>
      </View>
    </View>
  );
}

/** The photo at the top of the seller's page. Full width, so the photo that flew in from the seller's card lands exactly on it. */
export const SELLER_HERO_H = 220;
export function SellerHero({ store, photo, top, onBack }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const v = useVertical('grocery');
  const cover = store?.image || store?.logo || photo;
  const closed = store ? !store.open : false;
  const share = () => store && Share.share({ message: `${store.name}${store.address ? `, ${store.address}` : ''}` }).catch(() => {});
  return (
    <View style={s.hero}>
      {cover ? <NetImage uri={cover} style={s.heroImg} resizeMode="cover" instant /> : <View style={[s.heroImg, s.coverEmpty]}><Store size={44} color={colors.textSecondary} /></View>}
      <LinearGradient colors={['rgba(0,0,0,0.45)', 'transparent', 'rgba(0,0,0,0.35)']} style={StyleSheet.absoluteFill} pointerEvents="none" />
      <View style={[s.heroBtns, { top }]}>
        <Press onPress={onBack} accessibilityRole="button" accessibilityLabel="Go back" style={s.roundBtn}>
          <ArrowLeft size={22} color={colors.text} />
        </Press>
        <View style={s.flex} />
        {store ? (
          <>
            <View style={s.roundBtn}>
              <HomeHeart style={s.heart} item={sellerWishItem(store)} />
            </View>
            <Press onPress={share} accessibilityRole="button" accessibilityLabel={`Share ${store.name}`} style={s.roundBtn}>
              <Share2 size={20} color={colors.text} />
            </Press>
          </>
        ) : null}
      </View>
      {store ? (
        <View style={[s.tag, { backgroundColor: closed ? colors.text : v.color }]}>
          <Text style={[s.tagText, { color: closed ? colors.bg : v.onColor }]}>{closed ? (store.opensAt ? `Opens ${store.opensAt}` : 'Closed now') : 'Open now'}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** The sheet under the photo: logo, name, rating / delivery / products / distance, the seller's offer, address and hours. */
export function SellerInfo({ store, productCount, photo }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const v = useVertical('grocery');
  if (!store) return null;
  const logo = store.logo || store.image || photo;
  const km = store.distanceKm != null ? `${store.distanceKm < 10 ? store.distanceKm.toFixed(1) : Math.round(store.distanceKm)} km` : '';
  return (
    <View style={s.sheet} accessibilityLabel={`Seller ${store.name}`}>
      <View style={s.logoWrap}>
        {logo ? <NetImage uri={logo} style={s.logo} resizeMode="cover" /> : <Store size={26} color={colors.textSecondary} />}
      </View>
      <Text style={s.name} numberOfLines={2}>{store.name}</Text>
      {store.area ? <Text style={s.sub} numberOfLines={1}>{store.area}</Text> : null}

      <View style={s.stats}>
        <Stat icon={Star} value={store.rating || 'New'} label={store.count ? `${store.count} ratings` : 'No ratings yet'} tint={colors.gold} />
        <View style={s.sep} />
        <Stat icon={Bike} value={store.time || '-'} label="Delivery" tint={v.ink} />
        <View style={s.sep} />
        <Stat icon={Package} value={productCount ? String(productCount) : '-'} label="Products" />
        {km ? (
          <>
            <View style={s.sep} />
            <Stat icon={MapPin} value={km} label="Away" />
          </>
        ) : null}
      </View>

      {store.offer ? (
        <View style={[s.offer, { backgroundColor: `${v.color}1A` }]}>
          <Text style={[s.offerText, { color: v.ink }]}>{store.offer}</Text>
        </View>
      ) : null}

      {store.address || store.hours ? (
        <View style={s.about}>
          {store.address ? <About icon={MapPin} title="Address" text={store.address} /> : null}
          {store.hours ? <About icon={Clock} title="Open daily" text={store.hours} /> : null}
        </View>
      ) : null}
    </View>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    flex: { flex: 1 },
    hero: { height: SELLER_HERO_H, backgroundColor: colors.borderLight },
    heroImg: { width: '100%', height: SELLER_HERO_H, backgroundColor: colors.borderLight },
    coverEmpty: { alignItems: 'center', justifyContent: 'center' },
    heroBtns: { position: 'absolute', left: 16, right: 16, flexDirection: 'row', alignItems: 'center', gap: 12 },
    roundBtn: { width: 44, height: 44, borderRadius: radius.pill, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', ...shadow },
    heart: { position: 'relative', top: 0, right: 0 },
    tag: { position: 'absolute', right: 16, bottom: 40, paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill },
    tagText: { fontSize: 12, fontWeight: '700' },
    sheet: { marginTop: -24, borderTopLeftRadius: radius.xl || 24, borderTopRightRadius: radius.xl || 24, backgroundColor: colors.bg, paddingHorizontal: 16, paddingTop: 40 },
    logoWrap: { position: 'absolute', top: -28, left: 16, width: 64, height: 64, borderRadius: radius.md, borderWidth: 3, borderColor: colors.bg, backgroundColor: colors.chipBg, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', ...shadow },
    logo: { width: '100%', height: '100%' },
    name: { fontSize: 22, fontWeight: '800', color: colors.text },
    sub: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
    stats: { flexDirection: 'row', alignItems: 'center', marginTop: 16, paddingVertical: 12, borderRadius: radius.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
    stat: { flex: 1, alignItems: 'center', paddingHorizontal: 4, gap: 2 },
    statTop: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    statValue: { fontSize: 14, fontWeight: '700', color: colors.text },
    statLabel: { fontSize: 11, color: colors.textSecondary },
    sep: { width: 1, height: 28, backgroundColor: colors.border },
    offer: { marginTop: 12, paddingHorizontal: 12, paddingVertical: 10, borderRadius: radius.md },
    offerText: { fontSize: 13, fontWeight: '700' },
    about: { marginTop: 16, gap: 12, padding: 12, borderRadius: radius.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
    aboutRow: { flexDirection: 'row', gap: 12 },
    aboutIcon: { width: 32, height: 32, borderRadius: radius.pill, backgroundColor: colors.chipBg, alignItems: 'center', justifyContent: 'center' },
    aboutTitle: { fontSize: 12, fontWeight: '600', color: colors.textSecondary },
    aboutText: { fontSize: 14, color: colors.text, marginTop: 2, lineHeight: 20 },
  });
