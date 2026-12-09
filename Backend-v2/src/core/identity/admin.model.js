import mongoose from 'mongoose';

/**
 * An admin-panel account (collection `admins`).
 *
 *   adminLevel   platform_superadmin | food_superadmin | taxi_superadmin | subadmin. Food and taxi super admins can do everything in their own vertical; a
 *                subadmin can do only what `permissions` lists, and only inside `foodZoneIds` (empty = every zone).
 *   passwordHash scrypt, never selected by default.
 *   sessionsValidFrom access tokens issued before it are refused (password change, deactivation); refresh sessions are revoked with it.
 *   lock         failedLogins / lockedUntil slow down password guessing against one account.
 */
const adminSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true, maxlength: 120 },
        email: { type: String, required: true, trim: true, lowercase: true, maxlength: 254 },
        phone: { type: String, trim: true, default: '', maxlength: 20 },
        profileImage: { type: String, trim: true, default: '' },
        passwordHash: { type: String, select: false, default: '' },
        role: { type: String, trim: true, default: 'Operations Subadmin', maxlength: 60 }, // display title
        adminLevel: { type: String, enum: ['platform_superadmin', 'food_superadmin', 'taxi_superadmin', 'subadmin'], default: 'subadmin' },
        permissions: { type: [String], default: [] },
        foodZoneIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
        isActive: { type: Boolean, default: true, index: true },
        // May sign in to the developer panel (aodo.in/developer). Set only by scripts/setDeveloperAdmin.js, never through the API.
        isDeveloper: { type: Boolean, default: false },
        createdBy: { type: mongoose.Schema.Types.ObjectId, default: null },
        lastLoginAt: { type: Date, default: null },
        failedLogins: { type: Number, default: 0 },
        lockedUntil: { type: Date, default: null },
        // Access tokens issued before this moment are refused (password change, deactivation, demotion).
        sessionsValidFrom: { type: Date, default: null },
        passwordChangedAt: { type: Date, default: null },
        // Web / phone push tokens of the panel (the devices this admin is signed in on), so a request waiting for them reaches their phone.
        fcmTokens: { type: [String], default: [] },
        // Forgot-password: a hash of the code, its expiry and the tries used.
        resetCodeHash: { type: String, select: false, default: '' },
        resetCodeExpiresAt: { type: Date, select: false, default: null },
        resetCodeTries: { type: Number, select: false, default: 0 },
    },
    { collection: 'admins', timestamps: true },
);
adminSchema.index({ email: 1 }, { unique: true });

export const AdminAccount = mongoose.models.AdminAccount || mongoose.model('AdminAccount', adminSchema);

/** The shape the panel receives: everything except secrets. */
export const publicAdmin = (a) => {
    const o = a?.toObject ? a.toObject() : a;
    if (!o) return null;
    const isSuper = o.adminLevel !== 'subadmin';
    return {
        id: String(o._id), _id: String(o._id),
        name: o.name, email: o.email, phone: o.phone || '', profileImage: o.profileImage || '',
        role: o.role || (isSuper ? 'Superadmin' : 'Subadmin'),
        adminLevel: o.adminLevel,
        module: o.adminLevel === 'taxi_superadmin' ? 'taxi' : 'food',
        permissions: isSuper ? ['*'] : (o.permissions || []),
        food_zone_ids: (o.foodZoneIds || []).map(String),
        isActive: o.isActive !== false,
        isDeveloper: o.isDeveloper === true,
        lastLoginAt: o.lastLoginAt || null,
        createdAt: o.createdAt, updatedAt: o.updatedAt,
    };
};

/** The JWT role: platform super admins are SUPER_ADMIN, everyone else ADMIN. */
export const tokenRoleOf = (a) => (a.adminLevel === 'platform_superadmin' ? 'SUPER_ADMIN' : 'ADMIN');
