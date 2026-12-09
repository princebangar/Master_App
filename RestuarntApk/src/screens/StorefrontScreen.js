import React, { useMemo } from 'react';
import { ImageBackground, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import AppText from '../components/AppText';
import OutletLogo from '../components/OutletLogo';
import LinearGradient from 'react-native-linear-gradient';
import { ArrowRight, Clock, ImagePlus, MapPin, Pencil, Phone, Star, UtensilsCrossed } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { useVocab } from '../utils/vertical';
import { useHeaderGradient } from '../utils/headerGradient';
import { imageUri } from '../utils/imageUri';
import { Skeleton } from '../components/Skeleton';
import HubScreen from './HubScreen';
import { fs, lh, fw } from '../theme/typography';

const reviewsLabel = n => (n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(n));

/**
 * Explore: the restaurant as customers see it (cover, name, rating, time, place), its details and reviews,
 * then every setting and shortcut the old Explore screen had, stacked below.
 */
export default function StorefrontScreen({ onNavigate }) {
  const { colors } = useTheme();
  const gradient = useHeaderGradient();
  const { isQc } = useVocab();
  const { profile, reviews, loadStatus } = useRestaurant();
  const s = useMemo(() => createStyles(colors), [colors]);

  const loading = loadStatus === 'loading';
  const prep = profile.prepTimeBufferMinutes > 0 ? `${profile.prepTimeBufferMinutes} min` : '—';

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} showsVerticalScrollIndicator={false}>
      <ImageBackground source={profile.coverImage ? { uri: imageUri(profile.coverImage) } : undefined} style={s.cover} imageStyle={s.coverImg}>
        {!profile.coverImage && <LinearGradient colors={gradient} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />}
        <LinearGradient colors={['rgba(0,0,0,0)', 'rgba(0,0,0,0.45)']} style={StyleSheet.absoluteFill} pointerEvents="none" />
        {!profile.coverImage && !loading && (
          <TouchableOpacity style={s.addCover} onPress={() => onNavigate('outletEdit', profile.id)} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel="Add a cover photo">
            <ImagePlus color="#FFFFFF" size={16} />
            <AppText style={s.addCoverText}>Add cover photo</AppText>
          </TouchableOpacity>
        )}
      </ImageBackground>

      {/* Name card overlapping the cover */}
      <View style={s.card}>
        <View style={s.nameRow}>
          <OutletLogo logo={profile.logo} name={profile.name} style={s.logo} background={colors.primary} />
          <View style={{ flex: 1 }}>
            {loading ? <Skeleton width={170} height={22} radius={6} /> : <AppText style={s.name} numberOfLines={2}>{profile.name}</AppText>}
            <View style={s.ratingRow}>
              <Star color="#F59E0B" fill="#F59E0B" size={15} />
              <AppText style={s.ratingText}>
                {profile.totalReviews > 0 ? `${Number(profile.rating || 0).toFixed(1)} (${reviewsLabel(profile.totalReviews)} reviews)` : 'No reviews yet'}
              </AppText>
            </View>
          </View>
        </View>

        <View style={s.factRow}>
          <View style={s.fact}>
            <Clock color={colors.primary} size={22} />
            <View style={{ flex: 1 }}>
              <AppText style={s.factValue} numberOfLines={1}>{prep}</AppText>
              <AppText style={s.factLabel}>{isQc ? 'Packing' : 'Prep time'}</AppText>
            </View>
          </View>
          <View style={s.fact}>
            <MapPin color={colors.danger} size={22} />
            <View style={{ flex: 1 }}>
              <AppText style={s.factValue} numberOfLines={1}>{profile.city || profile.area || '—'}</AppText>
              <AppText style={s.factLabel}>Location</AppText>
            </View>
          </View>
        </View>
      </View>

      {/* About */}
        <View style={s.section}>
          <AppText style={s.sectionTitle}>About</AppText>
          {[
            { Icon: MapPin, label: 'Address', value: profile.address },
            { Icon: UtensilsCrossed, label: 'Cuisines', value: (profile.cuisine || []).join(', ') },
            { Icon: Phone, label: 'Phone', value: profile.phone },
            { Icon: Clock, label: isQc ? 'Packing time' : 'Prep time', value: prep === '—' ? '' : prep },
          ].filter(r => r.value).map(({ Icon, label, value }) => (
            <View key={label} style={s.infoRow}>
              <View style={s.infoIcon}><Icon color={colors.primary} size={18} /></View>
              <View style={{ flex: 1 }}>
                <AppText style={s.infoLabel}>{label}</AppText>
                <AppText style={s.infoValue}>{value}</AppText>
              </View>
            </View>
          ))}
          <TouchableOpacity style={s.editBtn} onPress={() => onNavigate('outletEdit', profile.id)} activeOpacity={0.85} accessibilityRole="button">
            <Pencil color="#FFFFFF" size={16} />
            <AppText style={s.editBtnText}>{isQc ? 'Edit store details' : 'Edit outlet details'}</AppText>
          </TouchableOpacity>
        </View>

      {/* Reviews, below the header and About */}
        <View style={s.section}>
          <View style={s.sectionHead}>
            <AppText style={s.sectionTitle}>What Customers Say</AppText>
            <TouchableOpacity onPress={() => onNavigate('reviews')} style={s.viewAll} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel="View all reviews">
              <AppText style={s.viewAllText}>View all</AppText>
              <ArrowRight color={colors.primary} size={14} />
            </TouchableOpacity>
          </View>
          {reviews.length === 0 ? (
            <AppText style={s.empty}>No reviews yet. They will show up here after your first rated order.</AppText>
          ) : (
            reviews.slice(0, 5).map(r => (
              <View key={r.id} style={s.review}>
                <View style={s.reviewTop}>
                  <AppText style={s.reviewName} numberOfLines={1}>{r.customerName}</AppText>
                  <View style={s.stars}>
                    {[1, 2, 3, 4, 5].map(n => <Star key={n} size={13} color="#F59E0B" fill={n <= r.rating ? '#F59E0B' : 'transparent'} />)}
                  </View>
                </View>
                {!!r.comment && <AppText style={s.reviewText} numberOfLines={3}>{r.comment}</AppText>}
                <AppText style={s.reviewDate}>{r.date}</AppText>
              </View>
            ))
          )}
        </View>

      {/* Everything that used to live under the Manage tab, now at the bottom */}
        <View style={s.manage}>
          <HubScreen onNavigate={onNavigate} />
        </View>
    </ScrollView>
  );
}

const createStyles = colors => StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { paddingBottom: 30 },
  cover: { height: 190, backgroundColor: colors.surfaceLight },
  coverImg: { resizeMode: 'cover' },
  addCover: { position: 'absolute', alignSelf: 'center', top: 58, flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 40, paddingHorizontal: 16, borderRadius: radius.pill, borderWidth: 1, borderColor: 'rgba(255,255,255,0.45)', backgroundColor: 'rgba(255,255,255,0.14)' },
  addCoverText: { color: '#FFFFFF', fontSize: fs.body, fontWeight: fw.semibold },
  card: { marginHorizontal: 16, marginTop: -44, backgroundColor: colors.cardBg, borderRadius: 24, padding: 16, borderWidth: 1, borderColor: colors.cardBorder, shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 4 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  logo: { width: 60, height: 60, borderRadius: 18, borderWidth: 2, borderColor: colors.cardBg },
  logoText: { color: '#FFFFFF', fontSize: fs.title, fontWeight: fw.bold },
  name: { color: colors.text, fontSize: fs.title, fontWeight: fw.bold, letterSpacing: -0.4 },
  ratingRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4 },
  ratingText: { color: colors.textSecondary, fontSize: fs.body, fontWeight: fw.semibold },
  factRow: { flexDirection: 'row', gap: 10, marginTop: 14 },
  fact: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 16, backgroundColor: colors.surfaceLight, padding: 12 },
  factValue: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold },
  factLabel: { color: colors.textMuted, fontSize: fs.secondary, fontWeight: fw.semibold, marginTop: 1 },
  tabsScroll: { flexGrow: 0, marginTop: 14 },
  tabs: { paddingHorizontal: 16, gap: 8 },
  tab: { height: 42, paddingHorizontal: 22, borderRadius: 21, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.cardBg, borderWidth: 1, borderColor: colors.cardBorder },
  tabOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  tabText: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold },
  tabTextOn: { color: '#FFFFFF' },
  section: { paddingHorizontal: 16, marginTop: 18 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  sectionTitle: { color: colors.text, fontSize: fs.amount, fontWeight: fw.bold },
  viewAll: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 4 },
  viewAllText: { color: colors.primary, fontSize: fs.body, fontWeight: fw.semibold },
  empty: { color: colors.textMuted, fontSize: fs.body, textAlign: 'center', paddingVertical: 24 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 12 },
  dish: { width: '48%', backgroundColor: colors.cardBg, borderRadius: 18, borderWidth: 1, borderColor: colors.cardBorder, padding: 8, overflow: 'hidden' },
  dishImg: { width: '100%', height: 110, borderRadius: 14 },
  dishNoImg: { backgroundColor: colors.surfaceLight, alignItems: 'center', justifyContent: 'center' },
  dishName: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold, marginTop: 8 },
  dishBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 },
  dishPrice: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold },
  dishBtn: { width: 30, height: 30, borderRadius: 15, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  soldOut: { position: 'absolute', top: 14, left: 14, backgroundColor: 'rgba(0,0,0,0.7)', paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.pill },
  soldOutText: { color: '#FFFFFF', fontSize: fs.label, fontWeight: fw.semibold },
  review: { backgroundColor: colors.cardBg, borderRadius: 18, borderWidth: 1, borderColor: colors.cardBorder, padding: 14, marginBottom: 10 },
  reviewTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  reviewName: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold, flex: 1, paddingRight: 8 },
  stars: { flexDirection: 'row', gap: 2 },
  reviewText: { color: colors.textSecondary, fontSize: fs.body, marginTop: 6, lineHeight: lh.body },
  reviewDate: { color: colors.textMuted, fontSize: fs.secondary, marginTop: 6 },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.cardBg, borderRadius: 18, borderWidth: 1, borderColor: colors.cardBorder, padding: 12, marginTop: 10 },
  infoIcon: { width: 40, height: 40, borderRadius: 12, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  infoLabel: { color: colors.textMuted, fontSize: fs.secondary, fontWeight: fw.semibold },
  infoValue: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold, marginTop: 1 },
  editBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, height: 50, borderRadius: 25, backgroundColor: colors.primary, marginTop: 16 },
  editBtnText: { color: '#FFFFFF', fontSize: fs.section, fontWeight: fw.semibold },
  manage: { marginTop: 8 },
});
