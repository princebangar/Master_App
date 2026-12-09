import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { FoodItemBrand } from './itemBrand.model.js';

/** Item brands as the dish forms and the apps read them. Only ACTIVE, not-removed brands are ever offered or shown. */
export const LIVE = Object.freeze({ status: 'active', deletedAt: null });

const isObjectId = (v) => mongoose.Types.ObjectId.isValid(String(v || '')) && String(v).length === 24;

export const brandView = (b, extra = {}) => ({ id: String(b._id), name: b.name, logo: b.logo || '', description: b.description || '', sortOrder: b.sortOrder || 0, ...extra });

/** Every active brand, in the order the dropdown and the customer app show them. */
export const listActiveBrands = async () => (await FoodItemBrand.find(LIVE).sort({ sortOrder: 1, name: 1 }).lean()).map((b) => brandView(b));

/**
 * The brand a dish form chose, checked. '' / null clears it (returns null). A brand that does not exist, was removed or is switched off
 * is refused (`keepId`: the dish's current brand is accepted unchanged even if it was switched off since, so editing other fields of that
 * dish does not fail).
 */
export const usableBrandId = async (value, { keepId = null } = {}) => {
    if (value === '' || value === null || value === undefined) return null;
    if (!isObjectId(value)) throw ApiError.badRequest('Choose a valid brand');
    if (keepId && String(keepId) === String(value)) return new mongoose.Types.ObjectId(String(value));
    const b = await FoodItemBrand.findOne({ _id: value, ...LIVE }).select('_id').lean();
    if (!b) throw ApiError.badRequest('That brand is not available');
    return b._id;
};

/** id -> { id, name, logo } for the active brands among `ids` (a switched-off or removed brand is simply not there). */
export const activeBrandsById = async (ids = []) => {
    const wanted = [...new Set(ids.filter(Boolean).map(String).filter(isObjectId))];
    if (!wanted.length) return new Map();
    const rows = await FoodItemBrand.find({ _id: { $in: wanted }, ...LIVE }).lean();
    return new Map(rows.map((b) => [String(b._id), brandView(b)]));
};
