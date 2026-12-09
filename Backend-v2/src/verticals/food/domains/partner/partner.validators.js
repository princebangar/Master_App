import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';

/**
 * Input rules for the restaurant partner screens. Everything is parsed with an explicit allow-list: a field that is not
 * named here is dropped, so a client cannot write `status`, `commissionPercent`, `rating`, `ownerPhone` or anything
 * else the owner is not meant to control by adding it to the body.
 */
export const isObjectId = (v) => typeof v === 'string' && v.length === 24 && mongoose.Types.ObjectId.isValid(v);

const firstIssue = (error) => {
    const i = error?.issues?.[0];
    return i ? `${i.path.join('.') || 'request'}: ${i.message}` : 'Validation failed';
};

export const parseWith = (schema, body) => {
    const safe = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const r = schema.safeParse(safe);
    if (!r.success) throw ApiError.badRequest(firstIssue(r.error), { code: 'VALIDATION' });
    return r.data;
};

const text = (max, min = 0) => z.string().trim().min(min).max(max);
// multipart sends everything as text: "true", "12.9", "a,b,c"
const bool = z.union([z.boolean(), z.enum(['true', 'false'])]).transform((v) => v === true || v === 'true');
const num = z.union([z.number(), z.string().trim().min(1)]).transform(Number).pipe(z.number().finite());
const csv = (maxItems, maxLen = 60) => z.union([z.array(z.string()), z.string()])
    .transform((v) => (Array.isArray(v) ? v : String(v).split(',')).map((s) => s.trim()).filter(Boolean))
    .pipe(z.array(z.string().max(maxLen)).max(maxItems));

export const PHONE = z.union([z.string(), z.number()]).transform((v) => String(v).replace(/\D/g, '')).pipe(z.string().min(10).max(15)).transform((d) => d.slice(-10));
const EMAIL = z.string().trim().toLowerCase().email().max(254);
const HHMM = z.string().trim().regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'Use HH:mm').transform((s) => s.padStart(5, '0'));
const DAY = z.enum(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);
export const PAN = z.string().trim().toUpperCase().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'PAN looks wrong (like ABCDE1234F)');
export const GST = z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'GST number looks wrong');
const FSSAI = z.string().trim().regex(/^\d{14}$/, 'FSSAI number is 14 digits');
export const ACCOUNT_NUMBER = z.string().trim().transform((s) => s.replace(/[\s-]/g, '')).pipe(z.string().regex(/^\d{9,18}$/, 'Account number is 9 to 18 digits'));
export const IFSC = z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'IFSC looks wrong (like SBIN0001234)');
export const UPI = z.string().trim().regex(/^[\w.-]{2,64}@[\w.-]{2,64}$/, 'UPI id looks wrong (like name@bank)');

const latlng = z.object({ latitude: num.pipe(z.number().min(-90).max(90)), longitude: num.pipe(z.number().min(-180).max(180)) });

const location = z.object({
    latitude: num.pipe(z.number().min(-90).max(90)).optional(),
    longitude: num.pipe(z.number().min(-180).max(180)).optional(),
    coordinates: z.array(z.number().finite()).length(2).optional(),
    formattedAddress: text(300).optional(), address: text(300).optional(),
    addressLine1: text(200).optional(), addressLine2: text(200).optional(), area: text(100).optional(), city: text(100).optional(),
    state: text(100).optional(), pincode: text(10).optional(), landmark: text(150).optional(),
}).strip();

const blank = (v) => (v === '' || v === null ? undefined : v); // a form field left empty is the same as not sent

/** Registration (multipart text fields; files and image references are handled by the service). */
export const registerSchema = z.object({
    restaurantName: text(120, 2),
    description: text(500).optional(),
    pureVegRestaurant: bool.optional().default(false),
    ownerName: text(120, 2),
    ownerEmail: EMAIL,
    ownerPhone: PHONE,
    primaryContactNumber: PHONE.optional(),
    // another restaurant owner's referral code: they are paid when this restaurant is approved
    referralCode: z.string().trim().toUpperCase().max(20).optional(),
    // Where it is (address, map pin, zone), what it serves and when it is open belong to the outlet, which the owner
    // fills in after signing up. All optional here; a pin without a zone is placed in the zone that contains it.
    zoneId: z.string().trim().optional(),
    addressLine1: text(200).optional(), addressLine2: text(200).optional(), area: text(100).optional(), city: text(100).optional(), state: text(100).optional(),
    pincode: text(10).optional(), landmark: text(150).optional(), formattedAddress: text(300).optional(),
    latitude: z.preprocess(blank, num.pipe(z.number().min(-90).max(90)).optional()), longitude: z.preprocess(blank, num.pipe(z.number().min(-180).max(180)).optional()),
    cuisines: csv(20).optional().default([]),
    estimatedDeliveryTime: text(40).optional(),
    openingTime: HHMM.optional(), closingTime: HHMM.optional(),
    openDays: csv(7).pipe(z.array(DAY)).optional(),
    // Which documents are required is the admin's list (core/partners/partnerDocuments.js), checked by the service; a value sent is still checked here.
    panNumber: z.preprocess(blank, PAN.optional()), nameOnPan: z.preprocess(blank, text(120, 2).optional()),
    gstRegistered: bool.optional().default(false),
    gstNumber: GST.optional(), gstLegalName: text(150).optional(), gstAddress: text(300).optional(),
    fssaiNumber: z.preprocess(blank, FSSAI.optional()),
    fssaiExpiry: z.preprocess(blank, z.string().trim().refine((s) => Date.parse(s) > Date.now(), 'FSSAI licence has expired').optional()),
    bankName: text(120).optional(),
    accountNumber: ACCOUNT_NUMBER, ifscCode: IFSC, accountHolderName: z.preprocess(blank, text(120, 2).optional()),
    accountType: z.enum(['savings', 'current', 'Savings', 'Current']).optional(),
    upiId: z.union([z.literal(''), UPI]).optional(),
}).strip().superRefine((v, ctx) => {
    if (v.gstRegistered && !v.gstNumber) ctx.addIssue({ code: 'custom', path: ['gstNumber'], message: 'GST number is required when GST registered' });
    if ((v.latitude === undefined) !== (v.longitude === undefined)) ctx.addIssue({ code: 'custom', path: ['latitude'], message: 'Send both latitude and longitude' });
});

/** PATCH /restaurant/profile. Every field optional; nothing outside this list is ever written. */
export const profilePatchSchema = z.object({
    restaurantName: text(120, 2), ownerName: text(120, 2), ownerEmail: EMAIL,
    primaryContactNumber: PHONE,
    pureVegRestaurant: bool,
    cuisines: csv(20),
    estimatedDeliveryTime: text(40),
    openingTime: HHMM, closingTime: HHMM, openDays: csv(7).pipe(z.array(DAY)),
    addressLine1: text(200), addressLine2: text(200), area: text(100), city: text(100), state: text(100), pincode: text(10), landmark: text(150),
    location,
    accountHolderName: text(120, 2), accountNumber: ACCOUNT_NUMBER, ifscCode: IFSC, accountType: z.enum(['savings', 'current', 'Savings', 'Current']),
    upiId: z.union([z.literal(''), UPI]),
    upiQrImage: z.any(), profileImage: z.any(), menuImages: z.any(), coverImages: z.any(),
}).partial().strip();

export const diningSchema = z.object({ isEnabled: bool, maxGuests: num.pipe(z.number().int().min(1).max(50)), diningType: text(40) }).partial().strip();

const timingDay = z.object({ isOpen: bool, openingTime: z.union([HHMM, z.literal('')]).optional(), closingTime: z.union([HHMM, z.literal('')]).optional() }).strip();
export const outletTimingsSchema = z.object({ outletTimings: z.record(DAY, timingDay) }).strip();

export const documentsSchema = z.object({
    panNumber: PAN.optional(), nameOnPan: text(120, 2).optional(), panImage: z.any().optional(),
    gstRegistered: bool.optional(), gstNumber: GST.optional(), gstLegalName: text(150).optional(), gstAddress: text(300).optional(), gstImage: z.any().optional(),
    fssaiNumber: FSSAI.optional(), fssaiExpiry: z.string().trim().refine((s) => Date.parse(s) > Date.now(), 'FSSAI licence has expired').optional(), fssaiImage: z.any().optional(),
}).strip();

export const categorySchema = z.object({
    name: text(80, 2), type: text(60), image: z.union([z.literal(''), z.any()]), isActive: bool,
    sortOrder: num.pipe(z.number().int().min(0).max(100_000)), foodTypeScope: z.enum(['Veg', 'Non-Veg', 'Both']),
    parentId: z.union([z.null(), z.literal(''), z.string()]),
}).partial().strip();

export const addonSchema = z.object({
    name: text(100, 2), description: text(500), price: num.pipe(z.number().min(0).max(100_000)),
    image: z.any(), images: z.array(z.any()).max(5), isAvailable: bool,
}).partial().strip();

export const offerSchema = z.object({
    couponCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{3,20}$/, 'Coupon code is 3 to 20 letters or digits'),
    discountType: z.enum(['percentage', 'flat-price']),
    discountValue: num.pipe(z.number().positive().max(100_000)),
    customerScope: z.enum(['all', 'first-time']).default('all'),
    minOrderValue: num.pipe(z.number().min(0).max(1_000_000)).default(0),
    maxDiscount: z.union([z.null(), z.literal(''), num.pipe(z.number().min(0).max(1_000_000))]).optional(),
    usageLimit: z.union([z.null(), z.literal(''), num.pipe(z.number().int().min(0).max(10_000_000))]).optional(),
    perUserLimit: z.union([z.null(), z.literal(''), num.pipe(z.number().int().min(0).max(1000))]).optional(),
    startDate: z.string().optional().nullable(), endDate: z.string().optional().nullable(),
    showInCart: bool.optional(),
}).strip().superRefine((v, ctx) => {
    if (v.discountType === 'percentage' && v.discountValue > 100) ctx.addIssue({ code: 'custom', path: ['discountValue'], message: 'A percentage discount cannot be more than 100' });
});

export const withdrawSchema = z.object({ amount: z.union([z.number(), z.string()]) }).strip();
export { latlng };
