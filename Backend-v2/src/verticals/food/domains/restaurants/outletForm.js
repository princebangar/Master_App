import { z } from 'zod';
import { nextSequence } from '../../../../core/counters/counter.js';

/**
 * The one outlet form, shared by the admin panel and the restaurant app so both ask for the same things and save them the same way.
 * An outlet is a restaurant record that sits under a brand (the "restaurant" the form calls Restaurant ID). The brand's business
 * papers (PAN, GST, FSSAI, bank) are not asked here: they are copied from a sibling outlet when there is one, and reviewed under Outlet Documents.
 */
const text = (max, min = 0) => z.string().trim().min(min).max(max);
const num = z.union([z.number(), z.string().trim().min(1)]).transform(Number).pipe(z.number().finite());
const HHMM = z.string().trim().regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'Use HH:mm').transform((v) => v.padStart(5, '0'));
export const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const phone = z.string().trim().regex(/^\+?\d{10,14}$/, 'Enter a valid phone number');
const url = text(1000);

export const outletFields = {
    outletName: text(100, 2),
    addressLine1: text(200, 3), addressLine2: text(200).optional(), area: text(100).optional(), landmark: text(150).optional(),
    city: text(100, 2), state: text(100).optional(), pincode: z.union([z.string().trim().regex(/^\d{4,10}$/, 'Enter a valid pincode'), z.number().int().positive().transform(String)]).optional(),
    formattedAddress: text(300).optional(),
    latitude: num.pipe(z.number().min(-90).max(90)), longitude: num.pipe(z.number().min(-180).max(180)),
    zoneId: z.string().regex(/^[a-f\d]{24}$/i, 'Choose a zone').optional(),
    ownerName: text(100, 2), ownerEmail: text(254).email().or(z.literal('')).optional(), ownerPhone: phone,
    contactNumber: phone.optional(),
    mainImage: url.optional(), images: z.array(url).max(10).optional(),
    isVeg: z.boolean().optional(),
    openingTime: HHMM, closingTime: HHMM, openDays: z.array(z.enum(DAYS)).min(1, 'Choose at least one open day').max(7),
    deliveryRadiusKm: num.pipe(z.number().min(0.5).max(100)),
    estimatedDeliveryTimeMinutes: num.pipe(z.number().int().min(5).max(180)),
    cuisines: z.array(text(60)).max(20).optional(),
};

/** What an outlet carries over from the business it belongs to (the same list the owner-added outlet has always copied). */
export const BUSINESS = ['description', 'profileImage', 'brandId', 'businessModel', 'pureVegRestaurant',
    'panNumber', 'nameOnPan', 'panImage', 'gstRegistered', 'gstNumber', 'gstLegalName', 'gstAddress', 'gstImage', 'fssaiNumber', 'fssaiExpiry', 'fssaiImage',
    'bankName', 'accountNumber', 'ifscCode', 'accountHolderName', 'accountType', 'upiId', 'upiQrImage', 'bankUpdatedAt', 'priceIncludesGst'];

/** OUT-001, OUT-002 ... The counter cannot hand the same number out twice, even for two outlets saved in the same moment. */
export const nextOutletCode = async () => `OUT-${String(await nextSequence('food_outlet_code')).padStart(3, '0')}`;

/** The restaurant document for a new outlet: the form's fields, plus `sibling`'s business papers when given. */
export const buildOutletDocument = ({ form: f, brand, sibling = null, zoneId, outletCode }) => {
    const inherited = sibling ? Object.fromEntries(BUSINESS.filter((k) => sibling[k] !== undefined && sibling[k] !== null).map((k) => [k, sibling[k]])) : {};
    const address = { addressLine1: f.addressLine1, addressLine2: f.addressLine2, area: f.area, city: f.city, state: f.state, pincode: f.pincode, landmark: f.landmark };
    const images = f.images || [];
    return {
        ...inherited, brandId: brand._id,
        restaurantName: `${brand.name} - ${f.outletName}`, outletName: f.outletName, outletCode,
        ownerName: f.ownerName, ownerEmail: f.ownerEmail || undefined, ownerPhone: f.ownerPhone,
        primaryContactNumber: f.contactNumber || f.ownerPhone, ...address, zoneId,
        location: { type: 'Point', coordinates: [f.longitude, f.latitude], latitude: f.latitude, longitude: f.longitude, formattedAddress: f.formattedAddress, ...address },
        ...(f.mainImage ? { coverImage: f.mainImage } : {}), galleryImages: images,
        pureVegRestaurant: typeof f.isVeg === 'boolean' ? f.isVeg : inherited.pureVegRestaurant === true,
        openingTime: f.openingTime, closingTime: f.closingTime, openDays: f.openDays,
        serviceRadiusKm: f.deliveryRadiusKm, serviceRadiusUpdatedBy: 'admin',
        estimatedDeliveryTimeMinutes: f.estimatedDeliveryTimeMinutes, estimatedDeliveryTime: `${f.estimatedDeliveryTimeMinutes} mins`,
        cuisines: f.cuisines || sibling?.cuisines || [],
        isActive: true, isAcceptingOrders: true,
    };
};

/** One outlet as the admin list and the app show it. */
export const outletView = (o, zoneName = '') => ({
    id: String(o._id), outletCode: o.outletCode || '', outletName: o.outletName || '', name: o.restaurantName,
    brandId: o.brandId ? String(o.brandId._id || o.brandId) : null, brandName: o.brandId?.name || '',
    status: o.status, rejectionReason: o.rejectionReason || '', isActive: o.isActive !== false, isAcceptingOrders: o.isAcceptingOrders !== false,
    addressLine1: o.addressLine1 || '', addressLine2: o.addressLine2 || '', area: o.area || '', landmark: o.landmark || '', city: o.city || '', state: o.state || '', pincode: o.pincode || '',
    formattedAddress: o.location?.formattedAddress || '', latitude: o.location?.latitude ?? o.location?.coordinates?.[1] ?? null, longitude: o.location?.longitude ?? o.location?.coordinates?.[0] ?? null,
    zoneId: o.zoneId ? String(o.zoneId._id || o.zoneId) : null, zone: zoneName || o.zoneId?.name || '',
    ownerName: o.ownerName || '', ownerEmail: o.ownerEmail || '', ownerPhone: o.ownerPhone || '', contactNumber: o.primaryContactNumber || '',
    mainImage: o.coverImage || '', images: o.galleryImages || [], isVeg: o.pureVegRestaurant === true,
    openingTime: o.openingTime || '', closingTime: o.closingTime || '', openDays: o.openDays || [],
    deliveryRadiusKm: o.serviceRadiusKm ?? null, estimatedDeliveryTimeMinutes: o.estimatedDeliveryTimeMinutes ?? null, cuisines: o.cuisines || [],
    createdAt: o.createdAt,
});
