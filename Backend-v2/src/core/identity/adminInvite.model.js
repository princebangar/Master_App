import mongoose from 'mongoose';

/**
 * An invitation to become an admin. An existing admin with account-management rights creates it; the invitee signs up
 * with the one-time code. Only a hash of the code is stored. The invite fixes the level, permissions and zones, so the
 * person signing up cannot choose their own access.
 */
const inviteSchema = new mongoose.Schema(
    {
        email: { type: String, required: true, trim: true, lowercase: true },
        codeHash: { type: String, required: true, unique: true },
        role: { type: String, trim: true, default: 'Operations Subadmin' },
        adminLevel: { type: String, enum: ['food_superadmin', 'taxi_superadmin', 'subadmin'], default: 'subadmin' },
        permissions: { type: [String], default: [] },
        foodZoneIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
        createdBy: { type: mongoose.Schema.Types.ObjectId, required: true },
        expiresAt: { type: Date, required: true },
        usedAt: { type: Date, default: null },
        tries: { type: Number, default: 0 },
    },
    { collection: 'admin_invites', timestamps: true },
);
inviteSchema.index({ email: 1, createdAt: -1 });
inviteSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 86400 });

export const AdminInvite = mongoose.models.AdminInvite || mongoose.model('AdminInvite', inviteSchema);
