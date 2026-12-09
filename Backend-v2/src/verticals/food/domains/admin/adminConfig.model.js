import mongoose from 'mongoose';

/**
 * Small admin-edited settings that are one document each and have no model of their own (rider emergency contacts,
 * referral rules, the restaurant withdrawal minimum). Collection `food_admin_config`, one row per key. The value is
 * validated by the route that writes it; nothing reads this collection except those routes and the code that needs the value.
 */
const schema = new mongoose.Schema(
    {
        key: { type: String, required: true, unique: true },
        value: { type: mongoose.Schema.Types.Mixed, default: {} },
        updatedBy: { type: String, default: '' },
    },
    { collection: 'food_admin_config', timestamps: true, minimize: false },
);

export const AdminConfig = mongoose.models.AdminConfig || mongoose.model('AdminConfig', schema);

export const readConfig = async (key, fallback = {}) => (await AdminConfig.findOne({ key }).lean())?.value ?? fallback;
export const writeConfig = (key, value, updatedBy = '') =>
    AdminConfig.findOneAndUpdate({ key }, { $set: { value, updatedBy } }, { upsert: true, new: true }).lean();
