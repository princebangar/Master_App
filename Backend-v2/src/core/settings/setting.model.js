import mongoose from 'mongoose';
import { SCOPE_LEVELS } from './scope.js';

/**
 * One row per (level, scope, key) in `platform_settings`: the collection that replaces about
 * twenty-four per-vertical settings models.
 *
 * A generic key/value store is normally the wrong answer because it throws away the schema.
 * It is right HERE because what is being modelled is not the values but the OVERRIDE
 * RELATIONSHIP between them ("2000 everywhere, 2500 for taxi, 1500 for this driver"), which a
 * typed document per vertical cannot express. Validation lives in the registry, where each key
 * declares its own type and bounds.
 */
const settingSchema = new mongoose.Schema(
    {
        level: { type: String, enum: SCOPE_LEVELS, required: true },
        // What it is scoped TO: a partner id, a zone id, a vertical name, or '*' for global.
        scopeId: { type: String, required: true, default: '*' },
        key: { type: String, required: true },
        value: { type: mongoose.Schema.Types.Mixed },
        // A configuration change can stop a whole city's riders earning, so it is exactly as
        // auditable as a wallet adjustment.
        updatedBy: { type: String, default: '' },
        reason: { type: String, default: '' },
    },
    { collection: 'platform_settings', timestamps: true },
);

// One value per key per scope. Without it, two admins saving the same screen produce two rows
// and the winner is whichever the query returns first: a setting that changes on refresh.
settingSchema.index({ level: 1, scopeId: 1, key: 1 }, { unique: true });
settingSchema.index({ key: 1 });

export const PlatformSetting = mongoose.models.PlatformSetting || mongoose.model('PlatformSetting', settingSchema);
