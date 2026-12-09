import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { TaxiGoodsType } from '../catalog/models/vehicle.models.js';

/**
 * Parcel delivery on the taxi engine: a parcel rides where a passenger would. Everything that is NOT the same as a taxi
 * trip lives here, so the ride engine stays one engine:
 *
 *   - who: a sender (at the pickup) and a receiver (at the drop), each with a name and a 10-digit mobile number
 *   - what: a goods type and one of its weight bands. The band's price is an EXTRA on the vehicle's delivery fare and is
 *     always read here from the database; the app only sends the band's id (an amount from the app is never read)
 *   - who pays: the sender (cash or online when booking) or the receiver (cash to the driver at the drop)
 *   - proof: the sender gets a PICKUP code (the driver enters it to take the parcel) and a DELIVERY code that the sender
 *     shares with the receiver (the driver enters it to hand the parcel over). Neither code is ever in the driver's view.
 */
export const PARCEL_PAYERS = Object.freeze(['sender', 'receiver']);
export const MAX_DELIVERY_OTP_ATTEMPTS = 5;

const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** A 10-digit Indian mobile number from what the app sent ("+91 98765 43210", "09876543210"); null when it is not one. */
export const mobileOf = (v) => {
    const digits = String(v ?? '').replace(/\D/g, '');
    const ten = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits.length === 11 && digits.startsWith('0') ? digits.slice(1) : digits;
    return /^[6-9]\d{9}$/.test(ten) ? ten : null;
};

export const newCode = () => String(crypto.randomInt(1000, 10000));

const asId = (v) => (mongoose.Types.ObjectId.isValid(String(v || '')) ? new mongoose.Types.ObjectId(String(v)) : null);

/**
 * The goods type and weight band the customer picked, as the database knows them. The price comes from the band, never
 * from the request. A goods type is optional only when none exist (the admin has not set any up): then the booking is
 * refused, because a driver cannot be told what to carry.
 */
export const resolveGoods = async ({ goodsTypeId, weightSlotId }) => {
    const id = asId(goodsTypeId);
    if (!id) throw ApiError.badRequest('Choose what you are sending.');
    const goods = await TaxiGoodsType.findOne({ _id: id, active: { $nin: [0, false] }, status: { $ne: 'inactive' } }).lean();
    if (!goods) throw ApiError.badRequest('That goods type is not available.');
    const slots = (goods.weight_slots || []).filter((s) => s.active !== false);
    let slot = null;
    if (slots.length) {
        slot = slots.find((s) => String(s._id) === String(weightSlotId || ''));
        if (!slot) throw ApiError.badRequest('Choose the weight of your parcel.');
    }
    return {
        goods,
        slot,
        category: goods.goods_type_name || goods.name || 'Parcel',
        weight: slot ? slot.label || `${slot.min_kg}-${slot.max_kg} kg` : '',
        extra: slot ? Math.round(Math.max(0, Number(slot.price) || 0) * 100) / 100 : 0,
    };
};

/**
 * The people and instructions of a booking, checked. Returns what the ride stores; throws a 400 naming the field.
 * `bookerPhone` is only used to default the sender's mobile (the passenger is usually the sender).
 */
export const normalizeParcel = (input = {}, { bookerName = '', bookerPhone = '' } = {}) => {
    const senderName = clean(input.senderName || bookerName, 60);
    const senderMobile = mobileOf(input.senderMobile || bookerPhone);
    const receiverName = clean(input.receiverName, 60);
    const receiverMobile = mobileOf(input.receiverMobile);
    if (senderName.length < 2) throw ApiError.badRequest('Enter the sender\'s name.');
    if (!senderMobile) throw ApiError.badRequest('Enter a valid 10-digit mobile number for the sender.');
    if (receiverName.length < 2) throw ApiError.badRequest('Enter the receiver\'s name.');
    if (!receiverMobile) throw ApiError.badRequest('Enter a valid 10-digit mobile number for the receiver.');
    const payer = String(input.payer || 'sender').trim().toLowerCase();
    if (!PARCEL_PAYERS.includes(payer)) throw ApiError.badRequest('Choose who pays: the sender or the receiver.');
    return {
        senderName, senderMobile, receiverName, receiverMobile, payer,
        description: clean(input.description, 200),
        instructions: clean(input.instructions, 300),
    };
};

/** What the customer's tracking screen and the admin may see of a parcel: everything except the two codes (those are separate fields). */
export const parcelPublic = (p) => (p ? {
    senderName: p.senderName || '', senderMobile: p.senderMobile || '', receiverName: p.receiverName || '', receiverMobile: p.receiverMobile || '',
    category: p.category || '', weight: p.weight || '', description: p.description || '', instructions: p.instructions || '', payer: p.payer || 'sender',
    goodsTypeId: p.goodsTypeId ? String(p.goodsTypeId) : null, extra: Number(p.extra) || 0,
} : null);

/** The offer card: what to carry and who pays, but no names or numbers (a driver learns those on accepting). */
export const parcelOffer = (p) => (p ? { category: p.category || '', weight: p.weight || '', payer: p.payer || 'sender' } : null);
