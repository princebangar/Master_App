import mongoose from 'mongoose';

/**
 * A customer. One collection (`users`) for every vertical: food, quick commerce and taxi
 * customers are the same person with the same phone, wallet and addresses, which is why
 * the collection is not prefixed with a vertical.
 *
 * Field names and the collection name match the live data exactly, so the old and the
 * new backend can run against the same database.
 */
const addressSchema = new mongoose.Schema(
    {
        label: { type: String, enum: ['Home', 'Office', 'Other'], default: 'Home', index: true },
        street: { type: String, required: true, trim: true },
        additionalDetails: { type: String, default: '', trim: true },
        city: { type: String, required: true, trim: true },
        state: { type: String, required: true, trim: true },
        zipCode: { type: String, default: '', trim: true },
        phone: { type: String, default: '', trim: true },
        location: {
            type: { type: String, enum: ['Point'], default: 'Point' },
            coordinates: {
                // [lng, lat]
                type: [Number],
                default: undefined,
                validate: {
                    validator: (v) =>
                        v === undefined
                        || (Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && Number.isFinite(n))),
                    message: 'location.coordinates must be [lng, lat]',
                },
            },
        },
        isDefault: { type: Boolean, default: false, index: true },
    },
    { _id: true, timestamps: true },
);

const customerSchema = new mongoose.Schema(
    {
        phone: { type: String, required: true, trim: true },
        countryCode: { type: String, default: '+91' },
        name: { type: String },
        email: { type: String },
        profileImage: { type: String, default: '' },
        fcmTokens: { type: [String], default: [] },
        fcmTokenMobile: { type: [String], default: [] },
        dateOfBirth: { type: Date, default: null },
        anniversary: { type: Date, default: null },
        gender: { type: String, enum: ['male', 'female', 'other', 'prefer-not-to-say', ''], default: '' },
        referralCode: { type: String },
        referredBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', default: null, index: true },
        referralCount: { type: Number, default: 0, min: 0 },
        isVerified: { type: Boolean, default: false },
        isActive: { type: Boolean, default: true, index: true },
        role: { type: String, default: 'USER' },
        addresses: { type: [addressSchema], default: [] },
        isBlockedFromCOD: { type: Boolean, default: false },
        // Set when the customer deletes their own account (the phone is released so the number can sign up again).
        deletedAt: { type: Date, default: null },
    },
    { collection: 'users', timestamps: true },
);

customerSchema.index({ phone: 1 }, { unique: true });
customerSchema.index({ 'addresses.location': '2dsphere' });

export const Customer = mongoose.models.Customer || mongoose.model('Customer', customerSchema);
