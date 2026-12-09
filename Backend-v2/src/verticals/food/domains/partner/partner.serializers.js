import { privateLink } from '../../../../core/files/storage.js';

/**
 * How a restaurant looks to its own owner (GET /restaurant/current, login, profile updates).
 *
 * Matches what the restaurant app reads: `name` next to `restaurantName`, images as `{ url, publicId }`, and `location`
 * with its address fields. Identity documents are stored as private keys and leave here as short-lived links. What never
 * leaves: the portal password hash, push tokens, commission and other admin-only fields.
 */
const img = (v) => {
    if (!v) return null;
    if (typeof v === 'object') return { url: v.url || '', publicId: v.publicId || '' };
    return { url: String(v), publicId: '' };
};
const imgs = (list) => (Array.isArray(list) ? list.map(img).filter(Boolean) : []);
const doc = (v) => (v ? privateLink(typeof v === 'object' ? v.url : v) : '');

/** A short human reference shown in the finance screen: REST + the last six characters of the id. */
export const restaurantRef = (r) => `REST${String(r._id).slice(-6).toUpperCase()}`;

export const toOwnerRestaurant = (r) => ({
    _id: r._id,
    id: r._id,
    restaurantId: restaurantRef(r),
    name: r.restaurantName,
    restaurantName: r.restaurantName,
    ownerName: r.ownerName,
    ownerEmail: r.ownerEmail || '',
    ownerPhone: r.ownerPhone || '',
    primaryContactNumber: r.primaryContactNumber || '',
    pureVegRestaurant: Boolean(r.pureVegRestaurant),
    cuisines: r.cuisines || [],
    addressLine1: r.addressLine1 || '', addressLine2: r.addressLine2 || '', area: r.area || '', city: r.city || '',
    state: r.state || '', pincode: r.pincode || '', landmark: r.landmark || '',
    location: r.location || null,
    zoneId: r.zoneId || null,
    openingTime: r.openingTime || '', closingTime: r.closingTime || '', openDays: r.openDays || [],
    outletTimings: r.outletTimings || null,
    isAcceptingOrders: r.isAcceptingOrders !== false,
    pausedUntil: r.pausedUntil && new Date(r.pausedUntil).getTime() > Date.now() ? new Date(r.pausedUntil).toISOString() : null,
    isRushMode: r.rushMode?.active === true,
    rushExtraMinutes: r.rushMode?.extraMinutes ?? 15,
    themeMode: r.themeMode || 'light',
    estimatedDeliveryTime: r.estimatedDeliveryTime || '',
    profileImage: img(r.profileImage),
    menuImages: imgs(r.menuImages),
    coverImages: imgs(r.coverImages),
    coverImage: r.coverImage || '',
    galleryImages: r.galleryImages || [],
    panNumber: r.panNumber || '', nameOnPan: r.nameOnPan || '', panImage: img(doc(r.panImage)),
    gstRegistered: Boolean(r.gstRegistered), gstNumber: r.gstNumber || '', gstLegalName: r.gstLegalName || '', gstAddress: r.gstAddress || '', gstImage: img(doc(r.gstImage)),
    fssaiNumber: r.fssaiNumber || '', fssaiExpiry: r.fssaiExpiry || null, fssaiImage: img(doc(r.fssaiImage)),
    description: r.description || '',
    bankName: r.bankName || '',
    accountHolderName: r.accountHolderName || '', accountNumber: r.accountNumber || '', ifscCode: r.ifscCode || '', accountType: r.accountType || '',
    upiId: r.upiId || '', upiQrImage: img(r.upiQrImage)?.url || '',
    diningSettings: r.diningSettings || { isEnabled: false, maxGuests: 6, diningType: 'family-dining' },
    priceIncludesGst: Boolean(r.priceIncludesGst),
    serviceRadiusKm: r.serviceRadiusKm ?? null,
    rating: r.rating || 0, totalRatings: r.totalRatings || 0,
    status: r.status,
    rejectionReason: r.rejectionReason || '',
    approvedAt: r.approvedAt || null,
    portalPasswordSetAt: r.portalPasswordSetAt || null,
    documentReview: r.documentReview || null,
    createdAt: r.createdAt, updatedAt: r.updatedAt,
});

/** The little a not-yet-approved applicant gets back (and prefills a resubmission with): no documents, no bank. */
export const toApplicantSummary = (r) => ({
    _id: r._id, restaurantName: r.restaurantName, ownerName: r.ownerName, ownerEmail: r.ownerEmail || '', ownerPhone: r.ownerPhone || '',
    status: r.status, rejectionReason: r.rejectionReason || '', cuisines: r.cuisines || [], city: r.city || '',
    description: r.description || '', primaryContactNumber: r.primaryContactNumber || '', // so the form is not empty when the owner applies again
});
