/**
 * The best upload size for every picture the admin sets, in one place so each upload field says the same thing.
 * Sizes come from how big the apps really draw each picture (2x or 3x for sharp phone screens), e.g. the customer app's home
 * carousel is 52% as tall as it is wide (UserApk components/HomeBanners.js), a store cover is full width x 220 (SellerCard.js).
 * Shown under the upload button as `IMAGE_SIZES.x` (a short line: size, shape, format).
 */
export const IMAGE_SIZES = Object.freeze({
  // brand
  logo: "Best size 512 x 512 px, square. PNG with a transparent background.",
  favicon: "Best size 64 x 64 px, square. PNG or ICO.",
  emailLogo: "Best size 400 x 120 px (wide). PNG with a transparent background.",
  emailIcon: "Best size 128 x 128 px, square. PNG.",

  // customer app home
  homeBanner: "Best size 1200 x 624 px (about 1.9 : 1, wide). Words are laid over it, so keep the main subject clear of the text side. JPG, PNG, WebP or GIF.",
  promoBanner: "Best size 1600 x 600 px (wide, 8 : 3). Shown 21:9 on phones and 24:9 on computers: keep the main subject in the centre. JPG, PNG or WebP, under 2 MB.",
  store99Banner: "Best size 400 x 400 px, square. Shown as a small circle: keep the subject in the centre. PNG or WebP.",
  brandLogo: "Best size 300 x 300 px, square. Shown as a small circle: keep the logo in the centre with some space around it. PNG with a transparent background.",
  category: "Best size 300 x 300 px, square. Shown as a small circle: keep the subject in the centre. PNG or WebP.",

  // restaurants and dishes
  restaurantLogo: "Best size 400 x 400 px, square. JPG, PNG or WebP.",
  restaurantCover: "Best size 1200 x 640 px (wide, about 1.9 : 1). Full width at the top of the store page. JPG or WebP.",
  dish: "Best size 800 x 800 px, square. Keep the dish in the centre. JPG or WebP.",
  addon: "Best size 300 x 300 px, square. JPG, PNG or WebP.",

  // ads
  adProfile: "Best size 500 x 500 px, square (1 : 1).",
  adCover: "Best size 1200 x 600 px, wide (2 : 1).",

  // people
  profilePhoto: "Best size 400 x 400 px, square. JPG or PNG.",

  // website (landing pages)
  webHero: "Best size 1920 x 800 px (wide). Keep the main subject in the centre: the sides are cut on phones. JPG or WebP.",
  webBanner: "Best size 1260 x 360 px (wide). JPG, PNG or WebP, under 2 MB.",
  webSection: "Best size 800 x 600 px. JPG, PNG or WebP.",
  webIcon: "Best size 128 x 128 px, square. PNG or SVG with a transparent background.",
  galleryImage: "Best size 1200 x 800 px (3 : 2). JPG or WebP.",

  // services
  serviceBanner: "Best size 1200 x 624 px (about 1.9 : 1, wide). JPG, PNG or WebP.",
  serviceImage: "Best size 1200 x 800 px (3 : 2). Keep the main subject in the centre: the top and bottom may be trimmed. JPG or WebP.",
  serviceCategory: "Best size 300 x 300 px, square. PNG or WebP.",
})
