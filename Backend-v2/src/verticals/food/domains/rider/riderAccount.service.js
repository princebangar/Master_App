import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { phoneProofs as defaultProofs } from '../../../../core/otp/otp.js';
import { sessions as defaultSessions } from '../../../../core/auth/sessions.js';
import { getBalancePaise } from '../../../../core/wallet/wallet.js';
import { PayoutRequest } from '../../../../core/wallet/payout.js';
import { FoodOrder } from '../../../../engines/commerce/orders/order.model.js';
import { ORDER_STATUS } from '../../../../engines/commerce/orders/orderStatus.js';
import { FoodDeliveryPartner } from '../delivery/deliveryPartner.model.js';
import { AUTH_PURPOSE } from '../auth/foodAuth.service.js';
import { images as defaultImages } from '../partner/images.js';
import { PHONE, PAN, ACCOUNT_NUMBER, IFSC, UPI, parseWith } from '../partner/partner.validators.js';
import { toRiderProfile } from './rider.serializers.js';
import { referralSettings } from '../customer/referral.js';
import { riderReferralTotals } from './riderReferral.js';
import { mirrorRegistration } from '../../../../core/riders/riderLink.js';
import { createDriverServices } from '../../../../core/riders/driverServices.js';
import { RIDER_DOCS, DOC_KEYS, VEHICLE_TYPE_KEYS, DELIVERY_TYPES, ageOn, startOfDayUtc, docLabel } from '../../../../core/riders/riderDocs.js';
import { makeReferralCode } from '../../../../core/referrals/referralCode.js';
import { registrationDrafts as defaultDrafts } from '../../../../core/registrationDrafts/registrationDrafts.js';

/**
 * A rider's own account: sign-up, profile, bank details, photo, closing the account, referrals.
 * The rider id always comes from the token.
 *
 * Sign-up needs a phone proven a moment ago (core/otp PhoneProof). Identity documents are stored privately. The new rider is
 * `pending` until an admin approves; one turned away can send the form again and goes back to `pending`.
 *
 * What a signed-in rider may change: name, email, address, vehicle, profile photo, document PHOTOS (a new photo of the same
 * licence), bank and UPI details, and the PAN number shown on the bank screen. NOT the phone, status, Aadhaar or licence
 * number (those are what the admin verified). A bank change starts a 24-hour hold on withdrawals.
 */
const VEHICLE_NUMBER = z.string().trim().toUpperCase().transform((s) => s.replace(/[\s-]/g, '')).pipe(z.string().regex(/^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$/, 'Vehicle number looks wrong (like MH12AB1234)'));
const AADHAAR = z.string().trim().transform((s) => s.replace(/\s/g, '')).pipe(z.string().regex(/^[2-9]\d{11}$/, 'Aadhaar number is 12 digits and does not start with 0 or 1'));
const LICENCE = z.string().trim().toUpperCase().transform((s) => s.replace(/[\s-]/g, '')).pipe(z.string().regex(/^[A-Z0-9]{8,20}$/, 'Driving licence number looks wrong'));
const EMAIL = z.string().trim().toLowerCase().email().max(254);

const registerSchema = z.object({
    name: z.string().trim().min(2).max(80),
    phone: PHONE,
    email: z.union([z.literal(''), EMAIL]).optional(),
    ref: z.string().trim().max(40).optional(),
    countryCode: z.string().trim().regex(/^\+\d{1,4}$/).optional(),
    address: z.string().trim().min(3).max(300), city: z.string().trim().min(2).max(100), state: z.string().trim().max(100).optional(),
    vehicleType: z.string().trim().toLowerCase().pipe(z.enum(VEHICLE_TYPE_KEYS, { message: 'Choose a vehicle type from the list' })).default('bike'),
    vehicleName: z.string().trim().min(2, 'Enter the vehicle make and model').max(60), vehicleColor: z.string().trim().min(2, 'Enter the vehicle colour').max(30), vehicleNumber: VEHICLE_NUMBER,
    // Rides and / or Parcel ticked at sign-up (a comma list or an array): a pending taxi application is opened too.
    taxiServices: z.union([z.array(z.string()), z.string()]).optional().transform((v) => [...new Set((Array.isArray(v) ? v : String(v || '').split(',')).map((x) => x.trim().toLowerCase()).filter((x) => x === 'rides' || x === 'parcel' || x === 'outstation'))]),
    deliveryType: z.string().trim().toLowerCase().pipe(z.enum(DELIVERY_TYPES, { message: 'Choose Food, Quick Commerce or both' })).default('both'),
    dob: z.coerce.date({ message: 'Enter your date of birth' }), gender: z.string().trim().toLowerCase().pipe(z.enum(['male', 'female', 'other'], { message: 'Choose your gender' })),
    emergencyName: z.string().trim().min(2, 'Enter the emergency contact name').max(80), emergencyPhone: PHONE,
    acceptTerms: z.union([z.literal(true), z.literal('true'), z.literal('1')], { message: 'Accept the terms to continue' }),
    acceptBackgroundCheck: z.union([z.literal(true), z.literal('true'), z.literal('1')], { message: 'Agree to the background check to continue' }),
    drivingLicenseNumber: LICENCE, drivingLicenseExpiry: z.coerce.date({ message: 'Enter your licence expiry date' }), aadharNumber: AADHAAR,
    // Optional at sign-up (the rider may add it later from Profile); a partly filled bank block is refused, not half-saved.
    documents: z.object({
        bankDetails: z.object({
            accountHolderName: z.string().trim().min(2).max(120), accountNumber: ACCOUNT_NUMBER, ifscCode: IFSC, bankName: z.string().trim().max(80).optional(),
            upiId: z.union([z.literal(''), UPI]).optional(),
        }).strip().optional(),
    }).partial().strip().optional(),
}).strip();

const detailsSchema = z.object({
    name: z.string().trim().min(2).max(80), email: z.union([z.literal(''), EMAIL]), address: z.string().trim().max(300), city: z.string().trim().max(100), state: z.string().trim().max(100),
    vehicle: z.object({ type: z.string().trim().toLowerCase().min(2).max(20), brand: z.string().trim().min(1).max(60), number: VEHICLE_NUMBER }).partial().strip(),
    profilePhoto: z.any(),
    documents: z.object({
        bankDetails: z.object({
            accountHolderName: z.string().trim().min(2).max(120), accountNumber: ACCOUNT_NUMBER, ifscCode: IFSC, bankName: z.string().trim().max(80),
            upiId: z.union([z.literal(''), UPI]),
        }).partial().strip(),
        pan: z.object({ number: z.union([z.literal(''), PAN]) }).partial().strip(),
    }).partial().strip(),
}).partial().strip();

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** `documents[bankDetails][ifscCode]=X` (multipart) -> { documents: { bankDetails: { ifscCode: 'X' } } }. At most 3 levels. */
export const expandBrackets = (flat) => {
    const out = {};
    for (const [key, value] of Object.entries(flat && typeof flat === 'object' ? flat : {})) {
        const path = key.replace(/\]/g, '').split('[');
        if (path.length > 3 || path.some((p) => !p || FORBIDDEN_KEYS.has(p))) continue;
        let node = out;
        for (let i = 0; i < path.length - 1; i += 1) {
            if (typeof node[path[i]] !== 'object' || node[path[i]] === null) node[path[i]] = {};
            node = node[path[i]];
        }
        node[path.at(-1)] = value;
    }
    return out;
};

const oid = (v) => new mongoose.Types.ObjectId(String(v));
const TERMINAL = [ORDER_STATUS.DELIVERED, ORDER_STATUS.CANCELLED_BY_USER, ORDER_STATUS.CANCELLED_BY_RESTAURANT, ORDER_STATUS.CANCELLED_BY_ADMIN];
const referralCode = () => makeReferralCode('DP');

export const createRiderAccount = ({
    proofs = defaultProofs, sessions = defaultSessions, images = defaultImages, Partner = FoodDeliveryPartner, now = () => new Date(), drafts = defaultDrafts,
} = {}) => {
    const load = async (id) => {
        const p = await Partner.findOne({ _id: oid(id), deletedAt: null });
        if (!p) throw ApiError.notFound('Account not found');
        return p;
    };

    const register = async (rawBody, files = []) => {
        const body = { ...expandBrackets(rawBody), ...rawBody };
        const licence = body.drivingLicenseNumber ?? body.documents?.drivingLicense?.number;
        const f = parseWith(registerSchema, { ...body, drivingLicenseNumber: licence });
        const today = now();
        if (f.dob > today || ageOn(f.dob, today) < 18) throw ApiError.badRequest('You must be 18 or older to register.', { code: 'UNDERAGE' });
        if (f.drivingLicenseExpiry < startOfDayUtc(today)) throw ApiError.badRequest('Your driving licence has expired. Renew it to register.', { code: 'LICENCE_EXPIRED' });
        if (f.emergencyPhone === f.phone) throw ApiError.badRequest('The emergency contact must be a different number from yours.');
        if (!(await proofs.consume(AUTH_PURPOSE.deliveryRegister, f.phone))) {
            throw ApiError.forbidden('Verify your phone number with the code first.', { code: 'PHONE_NOT_VERIFIED' });
        }
        try {
            const [profilePhoto, aadharPhoto, drivingLicensePhoto, rcPhoto, vehicleFrontPhoto, vehicleBackPhoto] = await Promise.all([
                images.one({ files, field: 'profilePhoto', ref: rawBody.profilePhoto, visibility: 'public', folder: 'rider-photo' }),
                ...['aadharPhoto', 'drivingLicensePhoto', 'rcPhoto', 'vehicleFrontPhoto', 'vehicleBackPhoto'].map((field) => images.one({ files, field, ref: rawBody[field], visibility: 'private', folder: 'rider-docs' })),
            ]);
            if (!profilePhoto) throw ApiError.badRequest('A profile photo is required');
            if (!aadharPhoto || !drivingLicensePhoto || !rcPhoto || !vehicleFrontPhoto || !vehicleBackPhoto) throw ApiError.badRequest('Photos of your Aadhaar, driving licence, vehicle RC and the front and back of your vehicle are required');

            let referredBy = null;
            if (f.ref) {
                const refId = mongoose.Types.ObjectId.isValid(f.ref) && f.ref.length === 24 ? oid(f.ref) : null;
                const referrer = await Partner.findOne({ status: 'approved', deletedAt: null, ...(refId ? { $or: [{ _id: refId }, { referralCode: String(f.ref).toUpperCase() }] } : { referralCode: String(f.ref).toUpperCase() }) }).select('_id').lean();
                referredBy = referrer?._id ?? null;
            }
            const fields = {
                name: f.name, phone: f.phone, countryCode: f.countryCode || '+91', email: f.email || '', address: f.address, city: f.city, state: f.state || '',
                vehicleType: f.vehicleType, vehicleBrand: f.vehicleName, vehicleColor: f.vehicleColor, vehicleNumber: f.vehicleNumber, deliveryType: f.deliveryType,
                dob: f.dob, gender: f.gender, emergencyContact: { name: f.emergencyName, phone: f.emergencyPhone },
                termsAcceptedAt: today, backgroundConsentAt: today, drivingLicenseExpiry: f.drivingLicenseExpiry,
                drivingLicenseNumber: f.drivingLicenseNumber, aadharNumber: f.aadharNumber,
                profilePhoto, aadharPhoto, drivingLicensePhoto, rcPhoto, vehicleFrontPhoto, vehicleBackPhoto, status: 'pending', rejectionReason: '', rejectedDocs: [], rejectedAt: null, appliedAt: now(), isOnline: false,
                ...(f.documents?.bankDetails ? { bank: { accountHolderName: f.documents.bankDetails.accountHolderName, accountNumber: f.documents.bankDetails.accountNumber, ifscCode: f.documents.bankDetails.ifscCode, bankName: f.documents.bankDetails.bankName || '', upiId: f.documents.bankDetails.upiId || '' } } : {}),
            };
            const existing = await Partner.findOne({ phone: f.phone, deletedAt: null });
            let saved;
            if (existing) {
                if (existing.status !== 'rejected') throw ApiError.conflict(existing.status === 'pending' ? 'Your application is already under review.' : 'This number is already registered. Please sign in.', { code: 'ALREADY_REGISTERED' });
                existing.set({ ...fields, ...(existing.referredBy ? {} : { referredBy }) });
                saved = await existing.save();
            } else {
                for (let attempt = 0; ; attempt += 1) {
                    try { saved = await Partner.create({ ...fields, referredBy, referralCode: referralCode() }); break; } catch (err) {
                        if (err?.code === 11000 && err.keyPattern?.referralCode && attempt < 3) continue;
                        throw err;
                    }
                }
            }
            await mirrorRegistration('food', saved, { makeCode: referralCode });
            if (f.taxiServices?.length) await createDriverServices().requestTaxi(saved, f.taxiServices); // also asked for Rides / Parcel // a two-wheeler rider also applies to the other business
            await drafts.clear('rider', f.phone).catch(() => {}); // the half-filled form is no longer needed (its photos now belong to the application)
            return { deliveryPartner: { _id: saved._id, name: saved.name, phone: saved.phone, status: saved.status }, status: 'pending' };
        } catch (err) {
            await proofs.restore(AUTH_PURPOSE.deliveryRegister, f.phone).catch(() => {});
            if (err?.code === 11000) throw ApiError.conflict('This number is already registered.', { code: 'ALREADY_REGISTERED' });
            throw err;
        }
    };

    const profile = async (id) => ({ profile: toRiderProfile((await load(id)).toObject()) });

    /** The one writer for every profile screen: JSON, multipart, with or without files. */
    const update = async (id, rawBody, files = []) => {
        const nested = { ...expandBrackets(rawBody), ...(rawBody?.documents && typeof rawBody.documents === 'object' ? { documents: rawBody.documents } : {}) };
        // A blank account number, IFSC or holder name on the form means "leave as is", never "erase the payout account".
        if (nested.documents?.bankDetails && typeof nested.documents.bankDetails === 'object') {
            for (const k of ['accountHolderName', 'accountNumber', 'ifscCode']) if (nested.documents.bankDetails[k] === '') delete nested.documents.bankDetails[k];
        }
        const d = parseWith(detailsSchema, nested);
        const p = await load(id);
        const set = {};
        for (const k of ['name', 'email', 'address', 'city', 'state']) if (d[k] !== undefined) set[k] = d[k];
        if (d.vehicle?.type) set.vehicleType = d.vehicle.type;
        if (d.vehicle?.brand) set.vehicleBrand = d.vehicle.brand;
        if (d.vehicle?.number) set.vehicleNumber = d.vehicle.number;
        if (d.documents?.pan?.number !== undefined) set.panNumber = d.documents.pan.number || p.panNumber;

        const bank = d.documents?.bankDetails;
        if (bank) {
            for (const k of ['accountHolderName', 'accountNumber', 'ifscCode', 'bankName', 'upiId']) if (bank[k] !== undefined) set[`bank.${k}`] = bank[k];
        }
        if (files.some((f) => f.field === 'upiQrCode')) set['bank.upiQrKey'] = await images.one({ files, field: 'upiQrCode', visibility: 'private', folder: 'rider-upi' });

        if (d.profilePhoto !== undefined || files.some((f) => f.field === 'profilePhoto')) {
            set.profilePhoto = d.profilePhoto === '' || d.profilePhoto === null ? '' : await images.one({ files, field: 'profilePhoto', ref: d.profilePhoto, visibility: 'public', folder: 'rider-photo', current: [p.profilePhoto].filter(Boolean) });
        }
        for (const field of ['aadharPhoto', 'panPhoto', 'drivingLicensePhoto', 'rcPhoto', 'vehicleFrontPhoto', 'vehicleBackPhoto']) {
            if (files.some((f) => f.field === field) || rawBody?.[field]) set[field] = await images.one({ files, field, ref: rawBody?.[field], visibility: 'private', folder: 'rider-docs', current: [p[field]].filter(Boolean) });
        }

        const bankTouched = Object.keys(set).some((k) => k.startsWith('bank.') && String(set[k]) !== String(k.split('.').reduce((a, c) => a?.[c], p.toObject())));
        if (bankTouched) set.bankUpdatedAt = now();
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        p.set(set);
        await p.save();
        return { profile: toRiderProfile(p.toObject()) };
    };

    /** POST /profile/photo-base64: the in-app camera sends the picture as base64 text. */
    const photoFromBase64 = async (id, body) => {
        const raw = String(body?.image ?? body?.photo ?? body?.base64 ?? body?.data ?? '');
        const b64 = raw.replace(/^data:[^;]+;base64,/, '');
        if (!b64 || b64.length > 14_000_000 || !/^[A-Za-z0-9+/=\r\n]+$/.test(b64)) throw ApiError.badRequest('Send the photo as base64 text');
        const buffer = Buffer.from(b64, 'base64');
        const field = ['profilePhoto', 'aadharPhoto', 'panPhoto', 'drivingLicensePhoto', 'rcPhoto', 'vehicleFrontPhoto', 'vehicleBackPhoto'].includes(body?.field) ? body.field : 'profilePhoto';
        return update(id, {}, [{ field, buffer, filename: 'camera', mime: 'image/jpeg', size: buffer.length }]);
    };

    const referralStats = async (id) => {
        const p = await load(id);
        const [s, count, totals] = await Promise.all([referralSettings(), Partner.countDocuments({ referredBy: oid(id), status: 'approved' }), riderReferralTotals(id)]);
        const reward = Number(s.referralRewardDelivery) || 0;
        return {
            stats: { rewardAmount: reward, totalReferrals: count, referralCode: p.referralCode || '', referralCount: totals.rewardedReferrals, totalReferralEarnings: totals.totalReferralEarnings },
            // the old flat shape the shipped app reads
            referralCount: totals.rewardedReferrals, totalReferralEarnings: totals.totalReferralEarnings, rewardAmount: reward,
        };
    };

    const deleteAccount = async (id) => {
        const p = await load(id);
        if (await FoodOrder.exists({ 'dispatch.deliveryPartnerId': p._id, orderStatus: { $nin: TERMINAL } })) throw ApiError.conflict('Finish your current delivery before closing the account.', { code: 'OPEN_ORDERS' });
        if ((p.cashInHand || 0) > 0) throw ApiError.conflict('Hand in the cash you are holding before closing the account.', { code: 'CASH_IN_HAND' });
        const waiting = await PayoutRequest.exists({ ownerType: 'DELIVERY_PARTNER', ownerId: p._id, status: { $in: ['pending', 'approved'] } });
        if ((await getBalancePaise('DELIVERY_PARTNER', p._id)) > 0 || waiting) throw ApiError.conflict('Withdraw your balance (and wait for pending withdrawals) before closing the account.', { code: 'BALANCE_REMAINS' });
        const done = await Partner.updateOne({ _id: p._id, deletedAt: null }, { $set: { deletedAt: now(), status: 'deactivated', isOnline: false } });
        if (!done.modifiedCount) throw ApiError.notFound('Account not found');
        await sessions.revokeAll(p._id, 'DELIVERY_PARTNER');
        return { deleted: true };
    };

    /**
     * POST /reverify: a rider the admin turned away sends the application back for review WITHOUT filling the form again.
     * A rejected rider has no token (sign-in answers isRejected and grants a fresh phone proof), so this is proven by that
     * proof, like sign-up. Optional new photos (profilePhoto, aadharPhoto, panPhoto, drivingLicensePhoto) replace the
     * ones on file; the numbers the admin checks are not changed here (send the full form to /register for that).
     * rejected -> pending is one conditional update, so a double tap or a racing admin decision changes it once.
     */
    const reverify = async (rawBody = {}, files = []) => {
        const phone = parseWith(z.object({ phone: PHONE }).strip(), rawBody).phone;
        if (!(await proofs.consume(AUTH_PURPOSE.deliveryRegister, phone))) {
            throw ApiError.forbidden('Verify your phone number with the code first.', { code: 'PHONE_NOT_VERIFIED' });
        }
        try {
            const p = await Partner.findOne({ phone, deletedAt: null });
            if (!p) throw ApiError.notFound('No application found for this number. Please sign up.', { code: 'NOT_REGISTERED' });
            if (p.status !== 'rejected') {
                throw ApiError.conflict(p.status === 'pending' ? 'Your application is already under review.' : 'This account is already active. Please sign in.', { code: p.status === 'pending' ? 'ALREADY_PENDING' : 'NOT_REJECTED' });
            }
            const set = { status: 'pending', appliedAt: now(), rejectedAt: null, rejectionReason: '', rejectedDocs: [], isOnline: false };
            // When the admin turned away specific photos only those may be replaced (the rest were accepted and stay as they are);
            // an older rejection with none named allows any photo to be replaced.
            const named = new Set((p.rejectedDocs || []).map((d) => d.key));
            const targeted = named.size > 0;
            for (const doc of RIDER_DOCS) {
                if (targeted && !named.has(doc.key)) continue;
                const v = await images.one({ files, field: doc.key, ref: rawBody[doc.key], visibility: doc.visibility, folder: doc.folder, current: [p[doc.key]].filter(Boolean) });
                if (v) set[doc.key] = v;
                else if (targeted) throw ApiError.badRequest(`Upload a new ${docLabel(doc.key).toLowerCase()} to continue.`, { code: 'DOCUMENTS_MISSING', docs: [...named].filter((k) => !files.some((f) => f.field === k)) });
            }
            // A turned-away licence may also carry a corrected number or expiry date.
            if (!targeted || named.has('drivingLicensePhoto')) {
                if (rawBody.drivingLicenseNumber) set.drivingLicenseNumber = parseWith(z.object({ n: LICENCE }).strip(), { n: rawBody.drivingLicenseNumber }).n;
                if (rawBody.drivingLicenseExpiry) {
                    const exp = parseWith(z.object({ d: z.coerce.date() }).strip(), { d: rawBody.drivingLicenseExpiry }).d;
                    if (exp < startOfDayUtc(now())) throw ApiError.badRequest('Your driving licence has expired. Renew it to continue.', { code: 'LICENCE_EXPIRED' });
                    set.drivingLicenseExpiry = exp;
                }
            }
            const lacking = DOC_KEYS.filter((k) => !(set[k] || p[k]));
            if (lacking.length) throw ApiError.badRequest(`Photos of ${lacking.map((k) => docLabel(k).toLowerCase()).join(', ')} are required`, { code: 'DOCUMENTS_MISSING', docs: lacking });
            const saved = await Partner.findOneAndUpdate({ _id: p._id, status: 'rejected', deletedAt: null }, { $set: set }, { new: true }).lean();
            if (!saved) throw ApiError.conflict('Your application changed a moment ago. Please sign in again.', { code: 'CHANGED' });
            return { deliveryPartner: { _id: saved._id, name: saved.name, phone: saved.phone, status: saved.status }, status: 'pending' };
        } catch (err) {
            await proofs.restore(AUTH_PURPOSE.deliveryRegister, phone).catch(() => {});
            throw err;
        }
    };

    return { register, reverify, profile, update, photoFromBase64, referralStats, deleteAccount };
};
