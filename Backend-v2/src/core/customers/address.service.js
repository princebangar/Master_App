import mongoose from 'mongoose';
import { ApiError } from '../../platform/errors/ApiError.js';
import { Customer } from './customer.model.js';

/**
 * A customer's saved addresses. They live inside the customer document (one array, at most
 * one entry per label: Home, Office, Other).
 *
 * EVERY WRITE HERE IS ONE ATOMIC MONGODB UPDATE. There is no load-modify-save.
 *
 * The old backend loaded the customer, edited the array in memory and called save(). Two
 * taps in flight (add + delete, or two set-defaults) then both started from the same array,
 * and the second save overwrote the first. Tests against a real database showed three ways
 * it went wrong, none of which Mongoose's version check catches:
 *   - a delete (a $pull) combined with a default change makes Mongoose write the WHOLE
 *     array back, erasing an address added a moment earlier;
 *   - two set-defaults each cleared "the others" from a stale copy, leaving two defaults;
 *   - the same label added twice at once pushed two entries (a plain push is unconditional).
 * Retrying on a version error does not fix these, because the stale write raises no error.
 *
 * So instead: "push unless this label exists" is a conditional update; "make X the default
 * and everything else not" is a pipeline update that computes the whole array in one step,
 * so MongoDB applies it as a unit; field edits address the element by id.
 *
 * Error statuses match the old API (400 for a bad or unknown address), because the apps
 * were written against them.
 */

const MAX_ADD_ATTEMPTS = 5;

const toId = (value, label) => {
    const raw = String(value ?? '').trim();
    if (!mongoose.Types.ObjectId.isValid(raw)) throw ApiError.badRequest(`Invalid ${label}`);
    return new mongoose.Types.ObjectId(raw);
};

const toGeoPoint = ({ latitude, longitude }) => {
    if (latitude === undefined || longitude === undefined) return undefined;
    const lat = Number(latitude);
    const lng = Number(longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
    return { type: 'Point', coordinates: [lng, lat] };
};

/**
 * Pipeline stage that leaves EXACTLY ONE default among the addresses.
 *   preferId given  -> that address
 *   otherwise       -> the first one already flagged (so legacy rows with two defaults
 *                      are repaired and a valid state is left alone), else the newest
 * Nothing to do for an empty list.
 */
const oneDefaultStage = (preferId = null) => ({
    $set: {
        addresses: {
            $let: {
                vars: {
                    chosen: preferId || {
                        $ifNull: [
                            {
                                $arrayElemAt: [
                                    { $map: { input: { $filter: { input: '$addresses', cond: '$$this.isDefault' } }, in: '$$this._id' } },
                                    0,
                                ],
                            },
                            { $arrayElemAt: ['$addresses._id', -1] },
                        ],
                    },
                },
                in: {
                    $map: {
                        input: '$addresses',
                        as: 'a',
                        in: { $mergeObjects: ['$$a', { isDefault: { $eq: ['$$a._id', '$$chosen'] } }] },
                    },
                },
            },
        },
    },
});

/** Why an addressed update matched nothing, as the error the old API gave. */
const explainMiss = async (userId, addressId) => {
    const user = await Customer.findById(userId).select('addresses').lean();
    if (!user) return ApiError.badRequest('User not found');
    if (!user.addresses.some((a) => String(a._id) === String(addressId))) return ApiError.badRequest('Address not found');
    return null;
};

const readAddress = async (userId, addressId) => {
    const doc = await Customer.findOne({ _id: userId, 'addresses._id': addressId }, { addresses: { $elemMatch: { _id: addressId } } }).lean();
    return doc?.addresses?.[0] ?? null;
};

export const listAddresses = async (userId) => {
    const id = toId(userId, 'user id');
    const user = await Customer.findById(id).select('addresses').lean();
    return { addresses: user?.addresses || [] };
};

/**
 * One entry per label: adding "Home" again replaces the saved Home in place, which is what
 * the apps expect (they show three slots, not a growing list). The first address saved
 * becomes the default.
 */
export const addAddress = async (userId, dto) => {
    const owner = toId(userId, 'user id');
    const label = dto.label || 'Home';
    const fields = {
        label,
        street: dto.street,
        additionalDetails: dto.additionalDetails || '',
        city: dto.city,
        state: dto.state,
        zipCode: dto.zipCode || '',
        phone: dto.phone || '',
    };
    const location = toGeoPoint(dto);

    for (let attempt = 1; attempt <= MAX_ADD_ATTEMPTS; attempt += 1) {
        const _id = new mongoose.Types.ObjectId();
        const at = new Date();
        const pushed = await Customer.updateOne(
            { _id: owner, 'addresses.label': { $ne: label } },
            { $push: { addresses: { _id, ...fields, ...(location ? { location } : {}), isDefault: false, createdAt: at, updatedAt: at } } },
        );

        if (pushed.modifiedCount === 1) {
            // Default it only if nothing is. The condition is part of the update, so two
            // simultaneous adds cannot both win.
            await Customer.updateOne(
                { _id: owner, addresses: { $not: { $elemMatch: { isDefault: true } } } },
                [oneDefaultStage(_id)],
            );
            return { address: await readAddress(owner, _id) };
        }

        // Nothing pushed: the customer does not exist, or already has this label.
        if (!(await Customer.exists({ _id: owner }))) throw ApiError.badRequest('User not found');

        const set = { 'addresses.$[el].updatedAt': new Date() };
        for (const [k, v] of Object.entries(fields)) set[`addresses.$[el].${k}`] = v;
        if (location) set['addresses.$[el].location'] = location;
        const replaced = await Customer.updateOne(
            { _id: owner, 'addresses.label': label },
            { $set: set },
            { arrayFilters: [{ 'el.label': label }] },
        );
        if (replaced.matchedCount === 1) {
            const doc = await Customer.findOne({ _id: owner }, { addresses: { $elemMatch: { label } } }).lean();
            return { address: doc.addresses[0] };
        }
        // The label was deleted between the two writes: go round and push it fresh.
    }
    throw ApiError.conflict('Your addresses are being updated elsewhere. Please try again.');
};

export const updateAddress = async (userId, addressId, dto) => {
    const owner = toId(userId, 'user id');
    const target = toId(addressId, 'address id');

    const set = { 'addresses.$[el].updatedAt': new Date() };
    if (dto.label !== undefined) set['addresses.$[el].label'] = dto.label;
    if (dto.street !== undefined) set['addresses.$[el].street'] = dto.street;
    if (dto.additionalDetails !== undefined) set['addresses.$[el].additionalDetails'] = dto.additionalDetails || '';
    if (dto.city !== undefined) set['addresses.$[el].city'] = dto.city;
    if (dto.state !== undefined) set['addresses.$[el].state'] = dto.state;
    if (dto.zipCode !== undefined) set['addresses.$[el].zipCode'] = dto.zipCode || '';
    if (dto.phone !== undefined) set['addresses.$[el].phone'] = dto.phone || '';
    const location = toGeoPoint(dto);
    if (location) set['addresses.$[el].location'] = location;

    const filter = { _id: owner, 'addresses._id': target };
    // Moving to a label another address already holds would create two of one label, which
    // the add path never allows. Part of the update's condition, so it cannot race.
    if (dto.label !== undefined) {
        filter.addresses = { $not: { $elemMatch: { label: dto.label, _id: { $ne: target } } } };
    }

    const res = await Customer.updateOne(filter, { $set: set }, { arrayFilters: [{ 'el._id': target }] });
    if (res.matchedCount === 0) {
        const missing = await explainMiss(owner, target);
        if (missing) throw missing;
        throw ApiError.badRequest(`You already have a saved ${dto.label} address. Edit that one instead.`);
    }
    return { address: await readAddress(owner, target) };
};

export const deleteAddress = async (userId, addressId) => {
    const owner = toId(userId, 'user id');
    const target = toId(addressId, 'address id');

    const res = await Customer.updateOne(
        { _id: owner, 'addresses._id': target },
        [
            { $set: { addresses: { $filter: { input: '$addresses', cond: { $ne: ['$$this._id', target] } } } } },
            // Deleting the default promotes the newest remaining address.
            oneDefaultStage(),
        ],
    );
    if (res.matchedCount === 0) throw (await explainMiss(owner, target)) || ApiError.badRequest('Address not found');
    return { success: true };
};

export const setDefaultAddress = async (userId, addressId) => {
    const owner = toId(userId, 'user id');
    const target = toId(addressId, 'address id');

    const res = await Customer.updateOne({ _id: owner, 'addresses._id': target }, [oneDefaultStage(target)]);
    if (res.matchedCount === 0) throw (await explainMiss(owner, target)) || ApiError.badRequest('Address not found');
    return { address: await readAddress(owner, target) };
};

/**
 * The address an order should go to: the one asked for, else the default, else the first.
 * Looked up in THIS customer's own addresses, so an id cannot be used to price against
 * someone else's location. Returns null when the customer has none.
 */
export const resolveSavedAddress = async (userId, wantedId = null) => {
    if (!mongoose.Types.ObjectId.isValid(String(userId || ''))) return null;
    const user = await Customer.findById(userId).select('addresses').lean();
    const list = Array.isArray(user?.addresses) ? user.addresses : [];
    if (!list.length) return null;
    const wanted = String(wantedId || '').trim();
    return (wanted && list.find((a) => String(a._id) === wanted))
        || list.find((a) => a.isDefault)
        || list[0];
};
