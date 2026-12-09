import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { logger } from '../../../../platform/logger/logger.js';
import { config as defaultConfig } from '../../../../platform/config/env.js';
import { razorpay as defaultGateway } from '../../../../core/payments/razorpay.js';
import { Customer } from '../../../../core/customers/customer.model.js';
import { getBalance, credit as creditWallet, debit as debitWallet } from '../../../../core/wallet/customerWallet.js';
import { fileStorage, privateLink } from '../../../../core/files/storage.js';
import { TaxiRentalVehicleType, TaxiRentalBooking, TaxiRentalQuote, TaxiServiceStore } from './rental.models.js';
import {
    BOOKING_STATUS as S, ACTIVE_STATUSES, canMove, resolvePackage, advanceFor, checkWindow, computeFinalCharge, cancellationRefund,
    zoneStatusOf, trackingStatusOf, distanceMeters, round2,
} from './rental.rules.js';

/**
 * Self-drive rental: what a customer, a store and the admin can do with a booking. Every state change is ONE conditional update ("only from
 * these statuses"), so two taps, two staff, or a customer and the admin acting together cannot both win, and the money (wallet advance,
 * refund) is keyed by the booking, so a retry posts it once.
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const isHex = (v) => /^[a-f\d]{24}$/i.test(String(v || ''));
const clean = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const kycFolder = (userId) => `taxi-rental-kyc/${userId}`;
const photoFolder = (bookingId) => `taxi-rental-photos/${bookingId}`;
const newReference = () => `RNT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
const priv = (key) => (key ? privateLink(key) : '');

const storeView = (s, from = null) => ({
    id: String(s._id), name: s.name, address: s.address || '', phone: s.owner_phone || '', latitude: s.latitude ?? s.location?.coordinates?.[1] ?? null,
    longitude: s.longitude ?? s.location?.coordinates?.[0] ?? null, service_location_id: s.service_location_id ? String(s.service_location_id) : '',
    ...(from ? { distanceKm: Math.round(((distanceMeters(from, [s.longitude ?? s.location?.coordinates?.[0], s.latitude ?? s.location?.coordinates?.[1]]) || 0) / 1000) * 10) / 10 } : {}),
});

const packageView = (p) => ({ id: p.id, label: p.label, durationHours: p.durationHours, price: p.price, includedKm: p.includedKm || 0, extraHourPrice: p.extraHourPrice || 0, extraKmPrice: p.extraKmPrice || 0 });

/** A rental vehicle as the apps list it. */
export const vehicleView = (v, stores = []) => ({
    id: String(v._id), name: v.name, short_description: v.short_description || '', description: v.description || '', vehicleCategory: v.vehicleCategory || 'Car',
    image: v.image || '', coverImage: v.coverImage || v.image || '', galleryImages: v.galleryImages || [], capacity: v.capacity || 0, luggageCapacity: v.luggageCapacity || 0,
    amenities: v.amenities || [], pricing: (v.pricing || []).filter((p) => p.active !== false).map(packageView),
    advancePayment: { enabled: Boolean(v.advancePayment?.enabled), paymentMode: v.advancePayment?.paymentMode || 'percentage', amount: v.advancePayment?.amount ?? 0, label: v.advancePayment?.label || 'Advance booking payment', notes: v.advancePayment?.notes || '' },
    cancellationPolicy: { freeBeforeHours: v.cancellationPolicy?.freeBeforeHours ?? 24, feePercent: v.cancellationPolicy?.feePercent ?? 20 },
    stores: stores.map((s) => storeView(s)),
});

/** A quote request as the customer sees it (no reviewer ids). */
export const quoteView = (q) => ({
    id: String(q._id), vehicleTypeId: q.vehicleTypeId ? String(q.vehicleTypeId) : '', vehicleName: q.vehicleName || '', vehicleCategory: q.vehicleCategory || '',
    requestedHours: q.requestedHours || 0, pickupDateTime: q.pickupDateTime || null, returnDateTime: q.returnDateTime || null, seatsNeeded: q.seatsNeeded || 1, luggageNeeded: q.luggageNeeded || 0,
    specialRequirements: q.specialRequirements || '', status: q.status || 'pending', adminQuotedAmount: q.adminQuotedAmount || 0, adminNote: q.adminNote || '', createdAt: q.createdAt,
});

/** A booking. `audience`: 'customer' (no ID photos), 'staff' and 'admin' (with short-lived links to them). */
export const bookingView = (b, { audience = 'customer', store = null } = {}) => {
    const see = audience !== 'customer';
    const t = b.rentalTracking || {};
    return {
        id: String(b._id), _id: String(b._id), bookingReference: b.bookingReference, userId: String(b.userId),
        vehicleTypeId: String(b.vehicleTypeId), vehicleName: b.vehicleName || '', vehicleCategory: b.vehicleCategory || '', vehicleImage: b.vehicleImage || '',
        serviceStoreId: String(b.serviceStoreId), serviceLocation: b.serviceLocation || {}, ...(store ? { store: storeView(store) } : {}),
        selectedPackage: b.selectedPackage || {}, pickupDateTime: b.pickupDateTime, returnDateTime: b.returnDateTime, requestedHours: b.requestedHours || 0,
        totalCost: b.totalCost || 0, payableNow: b.payableNow || 0, advancePaymentLabel: b.advancePaymentLabel || '', advancePaid: b.advancePaid || 0,
        paymentStatus: b.paymentStatus, paymentMethod: b.paymentMethod || '', paymentMethodLabel: b.paymentMethodLabel || '',
        refundedAmount: b.refundedAmount || 0, cancellationFee: b.cancellationFee || 0,
        contactName: b.contactName || '', contactPhone: b.contactPhone || '', contactEmail: b.contactEmail || '',
        kycCompleted: Boolean(b.kycCompleted),
        // For the admin pages (tracking reads who is riding what from these).
        ...(see ? { user: { name: b.contactName || '', phone: b.contactPhone || '', email: b.contactEmail || '' }, vehicle: { name: b.vehicleName || '', category: b.vehicleCategory || '', image: b.vehicleImage || '' } } : {}),
        ...(see ? { kycDocuments: {
            drivingLicense: { imageUrl: priv(b.kycDocuments?.drivingLicense?.imageKey), fileName: b.kycDocuments?.drivingLicense?.fileName || '', uploadedAt: b.kycDocuments?.drivingLicense?.uploadedAt || null },
            aadhaarCard: { imageUrl: priv(b.kycDocuments?.aadhaarCard?.imageKey), fileName: b.kycDocuments?.aadhaarCard?.fileName || '', uploadedAt: b.kycDocuments?.aadhaarCard?.uploadedAt || null },
        } } : {}),
        assignedVehicle: { ...(b.assignedVehicle || {}), vehicleId: b.assignedVehicle?.vehicleId ? String(b.assignedVehicle.vehicleId) : '' },
        status: b.status, adminNote: see ? b.adminNote || '' : '', cancelReason: b.cancelReason || '', cancelledAt: b.cancelledAt || null,
        assignedAt: b.assignedAt || null, completionRequestedAt: b.completionRequestedAt || null, completedAt: b.completedAt || null,
        handover: inspectionView(b.handover, see), returnInspection: inspectionView(b.returnInspection, see),
        finalCharge: b.finalCharge || 0, finalElapsedMinutes: b.finalElapsedMinutes || 0, finalBreakdown: b.finalBreakdown || null,
        amountDue: b.amountDue || 0, collected: b.collected || null,
        rentalTracking: {
            trackingStatus: trackingStatusOf({ status: b.status, lastLocationAt: t.lastLocationAt }), zoneStatus: t.zoneStatus || 'unknown',
            currentLocation: t.currentLocation?.coordinates?.length === 2 ? { type: 'Point', coordinates: t.currentLocation.coordinates, lng: t.currentLocation.coordinates[0], lat: t.currentLocation.coordinates[1] } : null, lastLocationAt: t.lastLocationAt || null,
            alerts: (t.alerts || []).filter((a) => !a.resolvedAt),
            // How far the vehicle is from its store right now (the admin tracking page shows it); null until a position is known.
            distanceFromHubMeters: (() => { const d = distanceMeters(t.currentLocation?.coordinates, [b.serviceLocation?.longitude, b.serviceLocation?.latitude]); return d === null ? null : Math.round(d); })(),
        },
        statusHistory: see ? b.statusHistory || [] : undefined,
        createdAt: b.createdAt, updatedAt: b.updatedAt,
    };
};
const inspectionView = (i, see) => (i && i.at ? { at: i.at, byName: i.byName || '', meterReading: i.meterReading ?? null, fuelLevel: i.fuelLevel || '', notes: i.notes || '', photos: (i.photos || []).map((p) => (see ? { url: priv(p.key) || p.url, at: p.at } : { at: p.at })) } : null);

const UNPAID_ONLINE_MINUTES = 30; // an online advance not paid within this long cancels the booking by itself

export const createRentalService = ({ now = Date.now, storage = fileStorage, log = logger, gateway = defaultGateway, config = defaultConfig } = {}) => {
    const at = () => new Date(now());
    const note = (from, to, byRole, byName = '', text = '') => ({ from, to, at: at(), byRole, byName, note: text });

    // ------------------------------------------------------------------------------------------ catalogue
    /** Active vehicles and the active stores they are collected from, nearest first when the customer's position is known. */
    const catalog = async ({ lat = null, lng = null } = {}) => {
        const vehicles = await TaxiRentalVehicleType.find({ status: 'active', active: { $ne: false } }).sort({ name: 1 }).lean();
        const storeIds = [...new Set(vehicles.flatMap((v) => (v.serviceStoreIds || []).map(String)))];
        const stores = storeIds.length ? await TaxiServiceStore.find({ _id: { $in: storeIds }, status: 'active', active: { $ne: false } }).lean() : [];
        const byId = new Map(stores.map((s) => [String(s._id), s]));
        const from = Number.isFinite(Number(lat)) && Number.isFinite(Number(lng)) && lat !== null && lng !== null ? [Number(lng), Number(lat)] : null;
        return vehicles
            .map((v) => {
                const mine = (v.serviceStoreIds || []).map((id) => byId.get(String(id))).filter(Boolean);
                const view = vehicleView(v, mine);
                if (from) view.stores = mine.map((s) => storeView(s, from)).sort((a, b) => (a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9));
                return view;
            })
            .filter((v) => v.stores.length && v.pricing.length); // a vehicle nobody can collect, or with no package, is not offered
    };

    // ------------------------------------------------------------------------------------------ KYC photos
    const saveKyc = async ({ userId, kind, buffer }) => {
        if (!['drivingLicense', 'aadhaarCard'].includes(kind)) throw ApiError.badRequest('Choose the driving licence or the Aadhaar card.');
        if (!buffer?.length) throw ApiError.badRequest('Attach a photo.');
        const stored = await storage.put({ buffer, folder: kycFolder(userId), visibility: 'private', allow: IMAGE_TYPES });
        return { key: stored.key, kind };
    };
    const ownKycKey = (userId, key) => {
        const k = clean(key, 400);
        if (!k.startsWith(`private/${kycFolder(userId)}/`)) throw ApiError.badRequest('Upload your driving licence and your Aadhaar card again.');
        return k;
    };

    // ------------------------------------------------------------------------------------------ booking
    const book = async ({ userId, body = {}, idempotencyKey = '' }) => {
        const key = clean(idempotencyKey || body.clientRequestId, 100);
        if (key) { const prior = await TaxiRentalBooking.findOne({ userId: oid(userId), idempotencyKey: key }).lean(); if (prior) return { booking: bookingView(prior), replayed: true }; }
        const user = await Customer.findById(userId).select('name phone email isActive deletedAt').lean();
        if (!user || user.deletedAt || user.isActive === false) throw ApiError.forbidden('Your account cannot book a rental.');
        if (!isHex(body.vehicleTypeId)) throw ApiError.badRequest('Choose a vehicle.');
        const vehicle = await TaxiRentalVehicleType.findOne({ _id: body.vehicleTypeId, status: 'active', active: { $ne: false } }).lean();
        if (!vehicle) throw ApiError.notFound('This vehicle is not available.');
        const pkg = resolvePackage(vehicle, body.packageId);
        const window = checkWindow({ pickup: body.pickupDateTime, returnAt: body.returnDateTime, now: now() });
        // The store must be one that holds this vehicle, and open.
        if (!isHex(body.serviceStoreId) || !(vehicle.serviceStoreIds || []).some((id) => String(id) === String(body.serviceStoreId))) throw ApiError.badRequest('Choose where to collect the vehicle.');
        const store = await TaxiServiceStore.findOne({ _id: body.serviceStoreId, status: 'active', active: { $ne: false } }).lean();
        if (!store) throw ApiError.badRequest('That store is not open for rentals right now.');
        const kyc = body.kyc || {};
        const licenceKey = ownKycKey(userId, kyc.drivingLicenseKey); const aadhaarKey = ownKycKey(userId, kyc.aadhaarKey);

        const asked = clean(body.paymentMethod, 20).toLowerCase();
        const advance = advanceFor(vehicle.advancePayment, pkg.price);
        // 'online' (UPI / card through Razorpay) only when there is an advance to pay; with none it is the same as paying at the store.
        const method = asked === 'wallet' ? 'wallet' : asked === 'online' && advance > 0 ? 'online' : 'store';
        const _id = new mongoose.Types.ObjectId();
        let checkout = null;
        if (method === 'online') {
            try { checkout = await gateway.createCheckoutOrder({ amountPaise: Math.round(advance * 100), receipt: `rnt-${_id}` }); } catch (err) { log.warn(`rental: could not make a payment order: ${err?.message}`); throw ApiError.unavailable('Online payment is not available right now. Pay from the wallet or at the store.'); }
        }
        if (method === 'wallet' && advance > 0 && Number(await getBalance(userId)) + 1e-9 < advance) throw new ApiError(402, 'Your wallet balance is not enough for the advance. Add money or pay at the store.', { code: 'INSUFFICIENT_FUNDS' });

        let debited = false;
        try {
            if (method === 'wallet' && advance > 0) { await debitWallet(userId, advance, { referenceKey: `rental:${_id}:advance`, title: 'Rental advance', description: `${vehicle.name} · ${pkg.label}`, metadata: { source: 'taxi_rental', bookingId: String(_id) } }); debited = true; }
            const doc = {
                _id, userId: oid(userId), bookingReference: newReference(), vehicleTypeId: vehicle._id, vehicleName: vehicle.name, vehicleCategory: vehicle.vehicleCategory || '', vehicleImage: vehicle.image || '',
                serviceStoreId: store._id, serviceCenterIds: [store._id],
                serviceLocation: { locationId: store.service_location_id ? String(store.service_location_id) : '', name: store.name, address: store.address || '', city: '', latitude: store.latitude ?? store.location?.coordinates?.[1] ?? null, longitude: store.longitude ?? store.location?.coordinates?.[0] ?? null },
                selectedPackage: { packageId: pkg.id, label: pkg.label, durationHours: pkg.durationHours, price: pkg.price, includedKm: pkg.includedKm || 0, extraHourPrice: pkg.extraHourPrice || 0, extraKmPrice: pkg.extraKmPrice || 0 },
                pickupDateTime: window.pickup, returnDateTime: window.returnAt, requestedHours: window.requestedHours,
                totalCost: round2(pkg.price), payableNow: advance, advancePaymentLabel: vehicle.advancePayment?.label || 'Advance booking payment',
                paymentMethod: method, paymentMethodLabel: method === 'wallet' ? 'Wallet' : method === 'online' ? 'UPI / Card' : 'Pay at the store',
                paymentStatus: advance <= 0 ? 'not_required' : method === 'wallet' ? 'paid' : 'pending',
                advancePaid: method === 'wallet' ? advance : 0,
                payment: { provider: method === 'wallet' ? 'wallet' : method === 'online' ? 'razorpay' : '', ...(checkout ? { orderId: checkout.orderId } : {}), status: method === 'wallet' && advance > 0 ? 'paid' : '', amount: method === 'wallet' ? advance : 0, currency: 'INR', paidAt: method === 'wallet' && advance > 0 ? at() : null },
                contactName: user.name || '', contactPhone: user.phone || '', contactEmail: user.email || '',
                kycCompleted: true,
                kycDocuments: { drivingLicense: { imageKey: licenceKey, fileName: 'driving-licence', uploadedAt: at() }, aadhaarCard: { imageKey: aadhaarKey, fileName: 'aadhaar-card', uploadedAt: at() } },
                status: S.PENDING, statusHistory: [note('', S.PENDING, 'user', user.name || '', 'booked')], idempotencyKey: key,
            };
            const created = (await TaxiRentalBooking.create(doc)).toObject();
            return { booking: bookingView(created), replayed: false, ...(checkout ? { checkout } : {}) };
        } catch (err) {
            if (debited && !(await TaxiRentalBooking.exists({ _id }))) await creditWallet(userId, advance, { referenceKey: `rental:${_id}:advance-undo`, type: 'refund', title: 'Rental could not be booked', metadata: { source: 'taxi_rental' } }).catch((e) => log.error(`rental advance undo failed for ${_id}: ${e.message}`));
            if (err?.code === 11000 && key) { const again = await TaxiRentalBooking.findOne({ userId: oid(userId), idempotencyKey: key }).lean(); if (again) return { booking: bookingView(again), replayed: true }; }
            throw err;
        }
    };

    const listMine = async (userId) => (await TaxiRentalBooking.find({ userId: oid(userId) }).sort({ createdAt: -1 }).limit(100).lean()).map((b) => bookingView(b));
    const activeMine = async (userId) => {
        const b = await TaxiRentalBooking.findOne({ userId: oid(userId), status: { $in: ACTIVE_STATUSES } }).sort({ pickupDateTime: 1 }).lean();
        return b ? bookingView(b) : null;
    };
    const ownBooking = async (id, userId) => {
        if (!isHex(id)) throw ApiError.notFound('Rental not found');
        const b = await TaxiRentalBooking.findOne({ _id: id, userId: oid(userId) }).lean();
        if (!b) throw ApiError.notFound('Rental not found');
        return b;
    };
    const getMine = async (id, userId) => bookingView(await ownBooking(id, userId));

    /** The customer cancels before the vehicle is handed over; the advance comes back to the wallet, less the vehicle's fee when it is late. */
    const cancelMine = async ({ id, userId, reason = '' }) => {
        const b = await ownBooking(id, userId);
        const vehicle = await TaxiRentalVehicleType.findById(b.vehicleTypeId).select('cancellationPolicy').lean();
        const r = cancellationRefund({ advancePaid: b.advancePaid, pickupAt: b.pickupDateTime, now: now(), policy: vehicle?.cancellationPolicy || {} });
        const won = await TaxiRentalBooking.findOneAndUpdate(
            { _id: b._id, status: { $in: [S.PENDING, S.CONFIRMED] } },
            { $set: { status: S.CANCELLED, cancelledAt: at(), cancelledBy: 'user', cancelReason: clean(reason, 300) || 'Cancelled by the customer', cancellationFee: r.fee, refundedAmount: r.refund,
                paymentStatus: b.advancePaid > 0 ? (r.fee > 0 ? 'partly_refunded' : 'refunded') : b.paymentStatus }, $push: { statusHistory: note(b.status, S.CANCELLED, 'user', b.contactName, r.reason) } },
            { new: true },
        ).lean();
        if (!won) {
            const now_ = await TaxiRentalBooking.findById(b._id).lean();
            if (now_?.status === S.CANCELLED) return { booking: bookingView(now_), changed: false };
            throw ApiError.conflict('This rental has already been handed over, so it cannot be cancelled.', { code: 'CANNOT_CANCEL' });
        }
        if (r.refund > 0) await creditWallet(userId, r.refund, { referenceKey: `rental:${b._id}:refund`, type: 'refund', title: 'Rental cancelled', description: r.reason, metadata: { source: 'taxi_rental', bookingId: String(b._id) } });
        return { booking: bookingView(won), changed: true, refund: r.refund, fee: r.fee };
    };

    /** The customer says they are done. The store still has to take the vehicle back; this only tells the store and starts the clock on the estimate. */
    const endMine = async ({ id, userId }) => {
        const b = await ownBooking(id, userId);
        const won = await TaxiRentalBooking.findOneAndUpdate(
            { _id: b._id, status: S.ASSIGNED },
            { $set: { status: S.END_REQUESTED, completionRequestedAt: at() }, $push: { statusHistory: note(S.ASSIGNED, S.END_REQUESTED, 'user', b.contactName, 'customer ended the rental') } },
            { new: true },
        ).lean();
        if (!won) {
            if (b.status === S.END_REQUESTED) return { booking: bookingView(b), changed: false, estimate: estimateOf(b) };
            throw ApiError.conflict('This rental is not out with you right now.', { code: 'NOT_ACTIVE' });
        }
        return { booking: bookingView(won), changed: true, estimate: estimateOf(won) };
    };
    const estimateOf = (b) => computeFinalCharge({ pkg: b.selectedPackage, handoverAt: b.handover?.at || b.assignedAt, returnedAt: at(), meterStart: b.handover?.meterReading ?? null, meterEnd: null });

    /** The phone says where the vehicle is. Only while it is out; the zone check and the alert are the store's radius. */
    const updateLocation = async ({ id, userId, coordinates, heading = null, speed = null }) => {
        const b = await ownBooking(id, userId);
        if (![S.ASSIGNED, S.END_REQUESTED].includes(b.status)) throw ApiError.conflict('This rental is not out right now.', { code: 'NOT_ACTIVE' });
        const point = [Number(coordinates?.[0]), Number(coordinates?.[1])];
        if (!point.every(Number.isFinite) || Math.abs(point[0]) > 180 || Math.abs(point[1]) > 90) throw ApiError.badRequest('A valid location is required.');
        const store = await TaxiServiceStore.findById(b.serviceStoreId).select('longitude latitude location geofenceRadiusMeters').lean();
        const storePoint = [store?.longitude ?? store?.location?.coordinates?.[0], store?.latitude ?? store?.location?.coordinates?.[1]];
        const zone = zoneStatusOf({ point, store: storePoint, radiusMeters: store?.geofenceRadiusMeters ?? 25_000 });
        const set = { 'rentalTracking.currentLocation': { type: 'Point', coordinates: point }, 'rentalTracking.lastLocationAt': at(), 'rentalTracking.zoneStatus': zone, 'rentalTracking.trackingStatus': 'active', 'rentalTracking.heading': Number.isFinite(Number(heading)) ? Number(heading) : null, 'rentalTracking.speed': Number.isFinite(Number(speed)) ? Number(speed) : null };
        const update = { $set: set };
        // One open alert while it is outside; a return inside closes it.
        const openOutside = (b.rentalTracking?.alerts || []).some((a) => a.code === 'outside_zone' && !a.resolvedAt);
        if (zone === 'outside' && !openOutside) update.$push = { 'rentalTracking.alerts': { code: 'outside_zone', message: 'The vehicle is outside the allowed area.', at: at() } };
        if (zone === 'inside' && openOutside) update.$set['rentalTracking.alerts.$[a].resolvedAt'] = at();
        await TaxiRentalBooking.updateOne({ _id: b._id }, update, zone === 'inside' && openOutside ? { arrayFilters: [{ 'a.code': 'outside_zone', 'a.resolvedAt': null }] } : {});
        return { zoneStatus: zone, trackingStatus: 'active' };
    };

    // ------------------------------------------------------------------------------------------ the online advance (Razorpay)
    const mockOn = () => config?.payments?.mockGateway === true;
    const checkoutOf = (o) => ({ key: o.key, orderId: o.orderId, amount: o.amount, currency: o.currency });

    /** A fresh checkout for a booking whose online advance is still unpaid (the first sheet was closed or failed). */
    const createPaymentOrder = async ({ id, userId }) => {
        const b = await ownBooking(id, userId);
        if (b.paymentMethod !== 'online' || b.paymentStatus !== 'pending') throw ApiError.conflict('There is nothing to pay on this rental.', { code: 'NOTHING_TO_PAY' });
        if (b.status !== S.PENDING) throw ApiError.conflict('This rental is no longer waiting for the advance.', { code: 'NOT_WAITING' });
        let order;
        try { order = await gateway.createCheckoutOrder({ amountPaise: Math.round((b.payableNow || 0) * 100), receipt: `rnt-${b._id}` }); } catch (err) { throw ApiError.unavailable('Online payment is not available right now.'); }
        await TaxiRentalBooking.updateOne({ _id: b._id, paymentStatus: 'pending' }, { $set: { 'payment.orderId': order.orderId, 'payment.status': 'created' } });
        return { booking: bookingView({ ...b, payment: { ...b.payment, orderId: order.orderId } }), checkout: checkoutOf(order) };
    };

    /** The advance was paid at the gateway for this order: mark the booking paid, once. A booking that was cancelled meanwhile gets the money back in the wallet. */
    const markAdvancePaid = async ({ orderId, paymentId, paidPaise, by }) => {
        const b = await TaxiRentalBooking.findOne({ 'payment.orderId': orderId, paymentMethod: 'online' }).lean();
        if (!b) return { ignored: 'not a rental order' };
        if (b.paymentStatus === 'paid') return { duplicate: true, booking: b };
        const expected = Math.round((b.payableNow || 0) * 100);
        if (Number(paidPaise) !== expected) { log.error(`rental payment ${orderId}: gateway amount ${paidPaise} != ${expected}`); throw ApiError.badRequest('The paid amount does not match. Please contact support.'); }
        const won = await TaxiRentalBooking.findOneAndUpdate(
            { _id: b._id, paymentStatus: 'pending', status: { $in: [S.PENDING, S.CONFIRMED] } },
            { $set: { paymentStatus: 'paid', advancePaid: b.payableNow, 'payment.status': 'paid', 'payment.paymentId': paymentId, 'payment.paidAt': at() }, $push: { statusHistory: note(b.status, b.status, 'user', b.contactName, `advance paid online (${by})`) } },
            { new: true },
        ).lean();
        if (won) return { duplicate: false, booking: won };
        // The booking was cancelled or expired while the customer paid: the money goes back to their wallet, once.
        await TaxiRentalBooking.updateOne({ _id: b._id, paymentStatus: 'pending' }, { $set: { paymentStatus: 'refunded', refundedAmount: b.payableNow, 'payment.status': 'paid', 'payment.paymentId': paymentId, 'payment.paidAt': at() } });
        await creditWallet(String(b.userId), b.payableNow, { referenceKey: `rental:${b._id}:late-advance`, type: 'refund', title: 'Rental advance returned', description: 'The rental was cancelled before the payment arrived', metadata: { source: 'taxi_rental', bookingId: String(b._id) } });
        return { duplicate: false, refunded: true, booking: await TaxiRentalBooking.findById(b._id).lean() };
    };

    /** The app's "I paid": checked with the gateway (signature, then the payment itself: its status and its amount), never taken on the app's word. */
    const verifyPayment = async ({ id, userId, body = {} }) => {
        const b = await ownBooking(id, userId);
        const orderId = clean(body.razorpay_order_id || body.orderId, 80); const paymentId = clean(body.razorpay_payment_id || body.paymentId, 80); const signature = clean(body.razorpay_signature || body.signature, 500);
        if (!orderId || !paymentId || !signature) throw ApiError.badRequest('Payment details are missing');
        if (orderId !== b.payment?.orderId) throw ApiError.badRequest('Payment does not belong to this rental');
        if (b.paymentStatus === 'paid') return { booking: bookingView(b), duplicate: true };
        if (!(await gateway.verifySignature(orderId, paymentId, signature))) throw ApiError.badRequest('Payment verification failed');
        let paid = Math.round((b.payableNow || 0) * 100);
        if (!(mockOn() && paymentId.startsWith('mock_'))) {
            let remote;
            try { remote = await gateway.fetchPayment(paymentId); } catch { throw ApiError.unavailable('Could not confirm the payment with the gateway. If money was deducted it will be reconciled automatically.'); }
            if (remote?.order_id !== orderId) throw ApiError.badRequest('Payment does not belong to this order');
            if (remote?.status !== 'captured') throw ApiError.badRequest('Payment has not been completed');
            paid = Number(remote.amount);
        }
        const r = await markAdvancePaid({ orderId, paymentId, paidPaise: paid, by: 'verify' });
        return { booking: bookingView(r.booking || b), duplicate: Boolean(r.duplicate) };
    };

    /** Razorpay's own event for an order of ours (called from the Taxi payment webhook): the same outcome as the app's "I paid", for a customer whose app closed. */
    const handleWebhookOrder = async ({ orderId, type, paymentEntity }) => {
        if (!orderId) return null;
        const b = await TaxiRentalBooking.findOne({ 'payment.orderId': orderId, paymentMethod: 'online' }).select('_id paymentStatus').lean();
        if (!b) return null;
        if (type === 'payment.failed') { await TaxiRentalBooking.updateOne({ _id: b._id, paymentStatus: 'pending' }, { $set: { 'payment.status': 'failed' } }); return { status: 'failed' }; }
        if (type !== 'payment.captured' && type !== 'order.paid') return { ignored: type };
        if (!paymentEntity?.id || (paymentEntity.status && paymentEntity.status !== 'captured')) return { ignored: 'not captured' };
        const r = await markAdvancePaid({ orderId, paymentId: String(paymentEntity.id), paidPaise: paymentEntity.amount, by: 'webhook' });
        return { status: 'paid', duplicate: Boolean(r.duplicate) };
    };

    /** Online bookings whose advance never arrived are cancelled (nothing was taken, so nothing to give back). */
    const expireUnpaid = async () => {
        const cutoff = new Date(now() - UNPAID_ONLINE_MINUTES * 60_000);
        const r = await TaxiRentalBooking.updateMany(
            { status: S.PENDING, paymentMethod: 'online', paymentStatus: 'pending', createdAt: { $lte: cutoff } },
            { $set: { status: S.CANCELLED, cancelledAt: at(), cancelledBy: 'system', cancelReason: 'The advance was not paid in time', paymentStatus: 'failed' }, $push: { statusHistory: note(S.PENDING, S.CANCELLED, 'system', '', 'advance not paid in time') } },
        );
        return { expired: r.modifiedCount };
    };

    // ------------------------------------------------------------------------------------------ the store and the admin
    const loadBooking = async (id) => {
        if (!isHex(id)) throw ApiError.notFound('Rental not found');
        const b = await TaxiRentalBooking.findById(id).lean();
        if (!b) throw ApiError.notFound('Rental not found');
        return b;
    };
    const moveTo = async (b, to, { set = {}, actor, text = '', extraFilter = {} }) => {
        if (!canMove(b.status, to)) throw ApiError.conflict(`A rental that is ${b.status.replace('_', ' ')} cannot be moved to ${to.replace('_', ' ')}.`, { code: 'ILLEGAL_TRANSITION' });
        const won = await TaxiRentalBooking.findOneAndUpdate(
            { _id: b._id, status: b.status, ...extraFilter },
            { $set: { status: to, ...set }, $push: { statusHistory: note(b.status, to, actor.role, actor.name, text) } },
            { new: true },
        ).lean();
        if (!won) throw ApiError.conflict('This rental changed while you were working on it. Reload and try again.', { code: 'CONFLICT' });
        return won;
    };

    const confirm = async ({ id, actor, storeId = null }) => {
        const b = await loadBooking(id);
        if (storeId && String(b.serviceStoreId) !== String(storeId)) throw ApiError.notFound('Rental not found');
        if (b.status === S.CONFIRMED) return { booking: bookingView(b, { audience: actor.role }), changed: false };
        if (b.paymentMethod === 'online' && b.paymentStatus === 'pending') throw ApiError.conflict('The customer has not paid the advance yet.', { code: 'ADVANCE_NOT_PAID' });
        return { booking: bookingView(await moveTo(b, S.CONFIRMED, { actor, text: 'confirmed', set: { confirmedAt: at() } }), { audience: actor.role }), changed: true };
    };

    const saveInspectionPhotos = async (bookingId, photos = []) => {
        const out = [];
        for (const p of (photos || []).slice(0, 8)) {
            const stored = await storage.put({ buffer: p, folder: photoFolder(bookingId), visibility: 'private', allow: IMAGE_TYPES });
            out.push({ key: stored.key, url: '', at: at() });
        }
        return out;
    };
    const readMeter = (v) => { if (v === undefined || v === null || v === '') return null; const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > 10_000_000) throw ApiError.badRequest('The meter reading must be a number of km.'); return n; };

    /** The store hands the vehicle over: the customer's papers have been seen, the meter and fuel are noted, the clock starts. */
    const handover = async ({ id, actor, storeId = null, registration = '', meterReading, fuelLevel = '', notes = '', photos = [] }) => {
        const b = await loadBooking(id);
        if (storeId && String(b.serviceStoreId) !== String(storeId)) throw ApiError.notFound('Rental not found');
        if (b.status === S.ASSIGNED) return { booking: bookingView(b, { audience: actor.role }), changed: false };
        if (!b.kycCompleted) throw ApiError.conflict('The customer has not uploaded the documents.', { code: 'KYC_MISSING' });
        const reg = clean(registration, 30).toUpperCase();
        if (!reg) throw ApiError.badRequest('Enter the registration number of the vehicle you are handing over.');
        const meter = readMeter(meterReading);
        if (meter === null) throw ApiError.badRequest('Enter the meter reading in km.');
        const saved = await saveInspectionPhotos(String(b._id), photos);
        const t = at();
        const won = await moveTo(b, S.ASSIGNED, { actor, text: `handed over ${reg}`, set: {
            assignedAt: t, 'assignedVehicle.registration': reg, 'assignedVehicle.name': b.vehicleName, 'assignedVehicle.vehicleCategory': b.vehicleCategory, 'assignedVehicle.image': b.vehicleImage, 'assignedVehicle.vehicleId': b.vehicleTypeId,
            handover: { at: t, byName: actor.name || '', byPhone: actor.phone || '', meterReading: meter, fuelLevel: clean(fuelLevel, 30), notes: clean(notes, 500), photos: saved },
        } });
        return { booking: bookingView(won, { audience: actor.role }), changed: true };
    };

    /** The vehicle is back: the meter and fuel are noted, the final charge is worked out, what the store collected is recorded. */
    const takeReturn = async ({ id, actor, storeId = null, meterReading, fuelLevel = '', notes = '', photos = [], collectedAmount = 0, collectMethod = 'cash' }) => {
        const b = await loadBooking(id);
        if (storeId && String(b.serviceStoreId) !== String(storeId)) throw ApiError.notFound('Rental not found');
        if (b.status === S.COMPLETED) return { booking: bookingView(b, { audience: actor.role }), changed: false };
        if (![S.ASSIGNED, S.END_REQUESTED].includes(b.status)) throw ApiError.conflict('This rental has not been handed over yet.', { code: 'NOT_ACTIVE' });
        const meter = readMeter(meterReading);
        if (meter === null) throw ApiError.badRequest('Enter the meter reading in km.');
        if (b.handover?.meterReading !== null && b.handover?.meterReading !== undefined && meter < b.handover.meterReading) throw ApiError.badRequest(`The meter cannot be below ${b.handover.meterReading} km, where it was when the vehicle went out.`);
        const t = at();
        const f = computeFinalCharge({ pkg: b.selectedPackage, handoverAt: b.handover?.at || b.assignedAt, returnedAt: t, meterStart: b.handover?.meterReading ?? null, meterEnd: meter });
        const due = round2(Math.max(0, f.total - (b.advancePaid || 0)));
        const collected = round2(Math.max(0, Number(collectedAmount) || 0));
        if (collected > due + 1e-9 && collected > 0) throw ApiError.badRequest(`The customer owes ${due}. Enter what was collected, not more.`);
        const saved = await saveInspectionPhotos(String(b._id), photos);
        const won = await moveTo(b, S.COMPLETED, { actor, text: `returned, charge ${f.total}`, set: {
            completedAt: t, finalCharge: f.total, finalElapsedMinutes: f.elapsedMinutes, amountDue: round2(due - collected),
            finalBreakdown: { base: f.base, extraHours: f.extraHours, extraHourCharge: f.extraHourCharge, kmDriven: f.kmDriven, extraKm: f.extraKm, extraKmCharge: f.extraKmCharge, elapsedMinutes: f.elapsedMinutes },
            returnInspection: { at: t, byName: actor.name || '', byPhone: actor.phone || '', meterReading: meter, fuelLevel: clean(fuelLevel, 30), notes: clean(notes, 500), photos: saved },
            collected: { amount: collected, method: clean(collectMethod, 20) || 'cash', at: collected > 0 ? t : null, byName: actor.name || '' },
            'rentalTracking.trackingStatus': 'inactive',
        } });
        return { booking: bookingView(won, { audience: actor.role }), changed: true, charge: f, due };
    };

    /** What the return would come to right now with this meter reading (nothing is saved): the store sees how much to collect before it completes the return. */
    const previewReturn = async ({ id, storeId = null, meterReading }) => {
        const b = await loadBooking(id);
        if (storeId && String(b.serviceStoreId) !== String(storeId)) throw ApiError.notFound('Rental not found');
        if (![S.ASSIGNED, S.END_REQUESTED].includes(b.status)) throw ApiError.conflict('This rental is not out.', { code: 'NOT_ACTIVE' });
        const meter = readMeter(meterReading);
        if (meter === null) throw ApiError.badRequest('Enter the meter reading in km.');
        if (b.handover?.meterReading !== null && b.handover?.meterReading !== undefined && meter < b.handover.meterReading) throw ApiError.badRequest(`The meter cannot be below ${b.handover.meterReading} km, where it was when the vehicle went out.`);
        const f = computeFinalCharge({ pkg: b.selectedPackage, handoverAt: b.handover?.at || b.assignedAt, returnedAt: at(), meterStart: b.handover?.meterReading ?? null, meterEnd: meter });
        return { total: f.total, base: f.base, extraHours: f.extraHours, extraHourCharge: f.extraHourCharge, kmDriven: f.kmDriven, extraKm: f.extraKm, extraKmCharge: f.extraKmCharge, advancePaid: b.advancePaid || 0, due: round2(Math.max(0, f.total - (b.advancePaid || 0))) };
    };

    /** The admin (or the store) cancels a rental that has not gone out; the advance goes back in full (the store's doing, not the customer's). */
    const cancelByStaff = async ({ id, actor, storeId = null, reason = '' }) => {
        const b = await loadBooking(id);
        if (storeId && String(b.serviceStoreId) !== String(storeId)) throw ApiError.notFound('Rental not found');
        if (b.status === S.CANCELLED) return { booking: bookingView(b, { audience: actor.role }), changed: false };
        const won = await moveTo(b, S.CANCELLED, { actor, text: clean(reason, 300) || 'cancelled', set: { cancelledAt: at(), cancelledBy: actor.role, cancelReason: clean(reason, 300) || 'Cancelled by the store', refundedAmount: b.advancePaid || 0, paymentStatus: b.advancePaid > 0 ? 'refunded' : b.paymentStatus } });
        if (b.advancePaid > 0) await creditWallet(String(b.userId), b.advancePaid, { referenceKey: `rental:${b._id}:refund`, type: 'refund', title: 'Rental cancelled by the store', metadata: { source: 'taxi_rental', bookingId: String(b._id) } });
        return { booking: bookingView(won, { audience: actor.role }), changed: true };
    };

    /** One status when asked; otherwise everything still open, then what was finished or cancelled in the last 30 days (the store's "Done" tab). */
    const listForStore = async ({ storeId, status = '' }) => {
        const find = (filter, sort, limit) => TaxiRentalBooking.find({ serviceStoreId: oid(storeId), ...filter }).sort(sort).limit(limit).lean();
        const rows = status
            ? await find({ status }, { pickupDateTime: 1 }, 200)
            : (await Promise.all([
                find({ status: { $in: [S.PENDING, S.CONFIRMED, S.ASSIGNED, S.END_REQUESTED] } }, { pickupDateTime: 1 }, 200),
                find({ status: { $in: [S.COMPLETED, S.CANCELLED] }, updatedAt: { $gte: new Date(now() - 30 * 24 * 3600e3) } }, { updatedAt: -1 }, 50),
            ])).flat();
        return rows.map((b) => bookingView(b, { audience: 'staff' }));
    };
    const getForStore = async ({ id, storeId }) => {
        const b = await loadBooking(id);
        if (String(b.serviceStoreId) !== String(storeId)) throw ApiError.notFound('Rental not found');
        return bookingView(b, { audience: 'staff' });
    };

    const listForAdmin = async ({ status = '', q = '', page = 1, limit = 50 } = {}) => {
        const filter = {};
        if (status) filter.status = status;
        if (q) { const re = new RegExp(String(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); filter.$or = [{ bookingReference: re }, { contactName: re }, { contactPhone: re }, { vehicleName: re }]; }
        const [rows, total] = await Promise.all([
            TaxiRentalBooking.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
            TaxiRentalBooking.countDocuments(filter),
        ]);
        return { rows: rows.map((b) => bookingView(b, { audience: 'admin' })), total };
    };
    const getForAdmin = async (id) => bookingView(await loadBooking(id), { audience: 'admin' });
    const trackingDashboard = async () => {
        const rows = await TaxiRentalBooking.find({ status: { $in: [S.ASSIGNED, S.END_REQUESTED] } }).sort({ assignedAt: -1 }).limit(300).lean();
        const views = rows.map((b) => bookingView(b, { audience: 'admin' }));
        const count = (f) => views.filter(f).length;
        // The shape the admin tracking page reads: the bookings as `results`, the counters as `stats`.
        return {
            results: views,
            stats: { total: views.length, live: count((v) => v.rentalTracking.trackingStatus === 'active'), locationOff: count((v) => v.rentalTracking.trackingStatus === 'location_off'),
                outsideZone: count((v) => v.rentalTracking.zoneStatus === 'outside'), alerts: views.reduce((n, v) => n + v.rentalTracking.alerts.length, 0) },
        };
    };

    // ------------------------------------------------------------------------------------------ quotes
    const createQuote = async ({ userId = null, body = {} }) => {
        const user = userId ? await Customer.findById(userId).select('name phone email').lean() : null;
        const phone = clean(body.contactPhone || user?.phone, 20);
        if (!phone) throw ApiError.badRequest('Enter a phone number we can reach you on.');
        const vehicle = isHex(body.vehicleTypeId) ? await TaxiRentalVehicleType.findById(body.vehicleTypeId).select('name vehicleCategory').lean() : null;
        const doc = await TaxiRentalQuote.create({
            userId: userId ? oid(userId) : null, vehicleTypeId: vehicle?._id || null, vehicleName: vehicle?.name || clean(body.vehicleName, 80), vehicleCategory: vehicle?.vehicleCategory || '',
            contactName: clean(body.contactName || user?.name, 80), contactPhone: phone, contactEmail: clean(body.contactEmail || user?.email, 120),
            requestedHours: Math.max(0, Number(body.requestedHours) || 0), pickupDateTime: body.pickupDateTime ? new Date(body.pickupDateTime) : null, returnDateTime: body.returnDateTime ? new Date(body.returnDateTime) : null,
            seatsNeeded: Math.max(1, Math.min(60, Number(body.seatsNeeded) || 1)), luggageNeeded: Math.max(0, Math.min(60, Number(body.luggageNeeded) || 0)), specialRequirements: clean(body.specialRequirements, 500),
        });
        return quoteView(doc.toObject());
    };

    /** The customer's own quote requests, newest first, with what the admin answered (the amount and the note). */
    const listMyQuotes = async ({ userId }) => (await TaxiRentalQuote.find({ userId: oid(userId) }).sort({ createdAt: -1 }).limit(30).lean()).map(quoteView);

    return { catalog, saveKyc, book, listMine, activeMine, getMine, cancelMine, endMine, updateLocation, confirm, handover, takeReturn, previewReturn, listMyQuotes, createPaymentOrder, verifyPayment, handleWebhookOrder, expireUnpaid, cancelByStaff, listForStore, getForStore, listForAdmin, getForAdmin, trackingDashboard, createQuote };
};
