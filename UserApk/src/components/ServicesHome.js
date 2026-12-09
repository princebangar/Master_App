import React, { useMemo } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { ArrowRight, Clock, IndianRupee, LayoutGrid, ShieldCheck, Sparkles, Star, Wrench } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';
import Press from './Pressable';
import NetImage from './NetImage';
import SectionIcon from './SectionIcon';
import { EmptyState, ErrorState, Skeleton } from './Kit';
import { ServiceCard } from '../screens/ServicesScreen';
import { formatMoney } from '../utils/money';
import { durationLabel } from '../utils/duration';

const HOME_CATEGORY_LIMIT = 24; // 6 rows x 4 categories; the arrow opens all categories
const HOME_POPULAR_LIMIT = 10; // 5 rows x 2 popular services

export function SectionHead({ icon, title, service, actionLabel, onAction, arrowOnly }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const ink = colors.verticals[service].ink;
  return (
    <View style={s.headRow}>
      <View style={s.headLeft}>
        {icon ? <SectionIcon icon={icon} tone="food" service={service} /> : null}
        <Text style={s.headTitle} accessibilityRole="header">{title}</Text>
      </View>
      {onAction ? (
        <Press onPress={onAction} hitSlop={10} accessibilityRole="button" accessibilityLabel={actionLabel || title} style={s.viewAllRow}>
          {arrowOnly ? null : <Text style={[s.viewAllText, { color: ink }]}>{actionLabel || 'View All'}</Text>}
          <ArrowRight size={arrowOnly ? 18 : 14} color={ink} strokeWidth={2.6} />
        </Press>
      ) : null}
    </View>
  );
}

function ServicePromiseStrip() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const sv = colors.verticals.services;
  const items = [
    { Icon: ShieldCheck, label: 'Verified Pros' },
    { Icon: IndianRupee, label: 'Fixed Price' },
    { Icon: Clock, label: 'On-Time Visit' },
  ];
  return (
    <View style={[s.promiseBar, { backgroundColor: sv.tint, borderColor: colors.border }]}>
      {items.map(({ Icon, label }, idx) => (
        <React.Fragment key={label}>
          {idx > 0 ? <View style={[s.promiseDivider, { backgroundColor: colors.border }]} /> : null}
          <View style={s.promiseItem}>
            <Icon size={14} color={sv.ink} strokeWidth={2.3} />
            <Text style={[s.promiseText, { color: sv.ink }]} numberOfLines={1}>{label}</Text>
          </View>
        </React.Fragment>
      ))}
    </View>
  );
}

/** Four square category cards per row (24 on home = 6 rows); the arrow opens the all-categories screen. */
export function CategoryGridFour({ categories, onOpenCategory, onViewAll, limit = HOME_CATEGORY_LIMIT, title = 'Service Categories' }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const sv = colors.verticals.services;
  const shown = useMemo(() => categories.slice(0, limit), [categories, limit]);
  if (!shown.length) return null;
  return (
    <View style={s.sectionBlock}>
      <SectionHead
        icon={LayoutGrid}
        title={title}
        service="services"
        actionLabel="View all categories"
        arrowOnly
        onAction={onViewAll}
      />
      <View style={s.gridFour}>
        {shown.map(c => (
          <View key={c.id} style={s.cellFour}>
            <Press
              feel
              onPress={() => onOpenCategory(c)}
              accessibilityRole="button"
              accessibilityLabel={c.name}
              style={s.catTile}
            >
              <View style={s.catSquare}>
                {c.image ? (
                  <NetImage uri={c.image} style={s.catImg} />
                ) : (
                  <View style={[s.catImg, s.catFallback, { backgroundColor: sv.tint }]}>
                    <Wrench size={22} color={sv.ink} />
                  </View>
                )}
              </View>
              <Text style={s.catName} numberOfLines={2}>{c.name}</Text>
            </Press>
          </View>
        ))}
      </View>
    </View>
  );
}

/**
 * Popular-service card for the 2-per-row grid: photo with the discount, name, rating, expected job time, price with the cut MRP.
 * A value the admin has not filled (no MRP, rating 0) is left out.
 */
function PopularTile({ service, onPress }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const sv = colors.verticals.services;
  const price = Number(service.price);
  const mrp = Number(service.originalPrice);
  const offPct = mrp > price ? Math.round(((mrp - price) / mrp) * 100) : 0;
  const rating = Number(service.rating) || 0;
  const time = service.durationMinutes ? durationLabel(service.durationMinutes) : '';
  const spoken = [
    service.name,
    `${formatMoney(price)} rupees`,
    mrp > price ? `was ${formatMoney(mrp)} rupees` : '',
    rating > 0 ? `rated ${rating.toFixed(1)}` : '',
    time ? `takes about ${time}` : '',
  ].filter(Boolean).join(', ');
  return (
    <View style={s.cellTwo}>
      <Press
        feel
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={spoken}
        style={s.popTile}
      >
        <View style={s.popPhoto}>
          {service.image ? (
            <NetImage uri={service.image} style={s.catImg} />
          ) : (
            <View style={[s.catImg, s.catFallback, { backgroundColor: sv.tint }]}>
              <Wrench size={28} color={sv.ink} />
            </View>
          )}
          {offPct > 0 ? (
            <View style={[s.popOff, { backgroundColor: sv.color }]}>
              <Text style={[s.popOffText, { color: sv.onColor }]}>{offPct}% OFF</Text>
            </View>
          ) : null}
        </View>
        <View style={s.popBody}>
          <Text style={s.popName} numberOfLines={2}>{service.name}</Text>
          {rating > 0 ? (
            <View style={s.popMeta}>
              <Star size={12} color={colors.gold} fill={colors.gold} />
              <Text style={s.popRating}>{rating.toFixed(1)}</Text>
              {service.ratingCount > 0 ? <Text style={s.popMetaText} numberOfLines={1}>({service.ratingCount})</Text> : null}
            </View>
          ) : null}
          {time ? (
            <View style={s.popMeta}>
              <Clock size={12} color={colors.muted} />
              <Text style={s.popMetaText} numberOfLines={1}>Est. {time}</Text>
            </View>
          ) : null}
          <View style={s.popPriceRow}>
            <Text style={[s.popPrice, { color: sv.ink }]}>₹{formatMoney(price)}</Text>
            {offPct > 0 ? <Text style={s.popMrp}>₹{formatMoney(mrp)}</Text> : null}
          </View>
        </View>
      </Press>
    </View>
  );
}

/**
 * Refined Services Home body: compact promise bar, 4-per-row square categories (View All -> 30 categories),
 * and 1-per-row Popular/All service cards with rating, duration, original/discount pricing, and Book CTA.
 */
function ServicesHome({
  categories,
  services,
  loading,
  error,
  serviceable,
  unavailableMessage,
  query,
  onOpenCategoryScreen,
  onOpenAllCategories,
  onOpenAllServices,
  onOpenService,
  onReload,
}) {
  const s = useThemedStyles(makeStyles);
  const isSearching = !!query.trim();
  const isAvailable = serviceable !== false;
  const shownServices = services;
  // the admin ticks "Popular" on a service; only those are listed on the home page
  const popular = useMemo(() => services.filter(x => x.isPopular).slice(0, HOME_POPULAR_LIMIT), [services]);

  if (loading && !services.length && !categories.length) {
    return (
      <View style={s.wrap}>
        <Skeleton height={40} rounded={radius.md} style={{ marginTop: 8, marginBottom: 14 }} />
        <View style={s.gridFour}>
          {Array.from({ length: 8 }, (_, i) => (
            <View key={i} style={s.cellFour}>
              <Skeleton height={72} rounded={radius.md} />
              <Skeleton height={12} width="80%" rounded={4} style={{ marginTop: 6, alignSelf: 'center' }} />
            </View>
          ))}
        </View>
      </View>
    );
  }

  if (error && !services.length && !categories.length) {
    return (
      <View style={s.wrap}>
        <ErrorState compact title="Could not load services" body={error} onAction={onReload} />
      </View>
    );
  }

  if (!isAvailable) {
    return (
      <View style={s.wrap}>
        <EmptyState compact title="Not available here yet" body={unavailableMessage || 'We do not offer home services at this location yet.'} />
      </View>
    );
  }

  return (
    <View style={s.wrap}>
      {!isSearching ? <ServicePromiseStrip /> : null}

      {!isSearching ? (
        <CategoryGridFour
          categories={categories}
          onOpenCategory={onOpenCategoryScreen}
          onViewAll={onOpenAllCategories}
        />
      ) : null}

      {!isSearching && popular.length ? (
        <View style={s.sectionBlock}>
          <SectionHead icon={Star} title="Popular Services" service="services" actionLabel="View all services" arrowOnly onAction={onOpenAllServices} />
          <View style={s.gridTwo}>
            {popular.map(item => (
              <PopularTile key={item.id} service={item} onPress={() => onOpenService(item)} />
            ))}
          </View>
        </View>
      ) : null}

      {isSearching ? (
        <>
          <SectionHead icon={Sparkles} title="Search results" service="services" />
          {!shownServices.length ? (
            <EmptyState compact title="No service matches" body="Try another word, like AC, cleaning or plumber." />
          ) : (
            <View>
              {shownServices.map(svItem => (
                <ServiceCard key={svItem.id} service={svItem} onPress={() => onOpenService(svItem)} />
              ))}
            </View>
          )}
        </>
      ) : !categories.length ? (
        <EmptyState compact title="No services yet" body="Services for your area will appear here soon." />
      ) : null}
    </View>
  );
}

export default React.memo(ServicesHome);

const makeStyles = colors =>
  StyleSheet.create({
    wrap: { paddingHorizontal: 16, marginTop: 2 },
    sectionBlock: { marginTop: 12 },
    headRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 8, marginBottom: 10 },
    headLeft: { flexDirection: 'row', alignItems: 'center', flexShrink: 1 },
    headTitle: { fontSize: 16, fontWeight: '700', color: colors.text, letterSpacing: -0.2 },
    viewAllRow: { flexDirection: 'row', alignItems: 'center', gap: 3, minHeight: 32 },
    viewAllText: { fontSize: 13, fontWeight: '700' },

    promiseBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      borderRadius: radius.md,
      borderWidth: 1,
      paddingVertical: 9,
      paddingHorizontal: 10,
      marginTop: 8,
    },
    promiseItem: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 },
    promiseText: { fontSize: 11.5, fontWeight: '700' },
    promiseDivider: { width: 1, height: 14, opacity: 0.7 },

    gridFour: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -6 },
    cellFour: { width: '25%', paddingHorizontal: 6, marginBottom: 12 },
    gridTwo: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -6 },
    cellTwo: { width: '50%', paddingHorizontal: 6, marginBottom: 12 },
    popTile: {
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.cardBg,
      overflow: 'hidden',
      ...shadow,
    },
    popPhoto: { width: '100%', aspectRatio: 4 / 3, backgroundColor: colors.cardBg },
    popBody: { paddingHorizontal: 8, paddingTop: 6, paddingBottom: 8 },
    catTile: { alignItems: 'center' },
    catSquare: {
      width: '100%',
      aspectRatio: 1,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.cardBg,
      overflow: 'hidden',
      ...shadow,
    },
    catImg: { width: '100%', height: '100%' },
    catFallback: { alignItems: 'center', justifyContent: 'center' },
    catName: {
      fontSize: 12,
      lineHeight: 15,
      fontWeight: '600',
      color: colors.text,
      textAlign: 'center',
      marginTop: 4,
    },
    popName: { fontSize: 13, lineHeight: 17, fontWeight: '600', color: colors.text, minHeight: 34 },
    popOff: { position: 'absolute', top: 8, left: 8, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 4 },
    popOffText: { fontSize: 10, fontWeight: '800' },
    popMeta: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
    popRating: { fontSize: 12, fontWeight: '700', color: colors.text },
    popMetaText: { fontSize: 11.5, color: colors.textSecondary, flexShrink: 1 },
    popPriceRow: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 8, marginTop: 8 },
    popPrice: { fontSize: 15, fontWeight: '800' },
    popMrp: { fontSize: 12, color: colors.muted, textDecorationLine: 'line-through' },
  });
