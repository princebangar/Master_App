import mongoose from 'mongoose';

/**
 * A food delivery rider (collection `food_delivery_partners`). Only what dispatch and the money path need:
 * who they are, whether an admin approved them, whether they are on duty and where they last were.
 * Onboarding documents, bank details and the like belong to the rider-onboarding domain.
 */
const partnerSchema = new mongoose.Schema(
    {
        name: { type: String, trim: true, default: '' },
        phone: { type: String, trim: true, required: true },
        vertical: { type: String, default: 'food' },
        status: { type: String, enum: ['pending', 'approved', 'rejected', 'deactivated'], default: 'pending', index: true },
        // customer ratings of finished deliveries (core/ratings/runningAverage.js)
        rating: { type: Number },
        totalRatings: { type: Number },
        ratingSum: { type: Number },
        isOnline: { type: Boolean, default: false, index: true },
        // GeoJSON [lng, lat] of the last ping while online.
        location: {
            type: { type: String, enum: ['Point'], default: 'Point' },
            coordinates: { type: [Number], default: undefined },
        },
        lastLocationAt: { type: Date, default: null }, // when that position was TAKEN
        locationAccuracy: { type: Number, default: null }, // metres; null = not said
        // Cash collected on cash-on-delivery orders and not yet handed in, in rupees.
        cashInHand: { type: Number, default: 0, min: 0 },
        fcmTokens: { type: [String], default: [] },

        // --- onboarding and profile (partner slice). Identity documents are stored as PRIVATE file keys, never links. ---
        email: { type: String, trim: true, default: '' },
        countryCode: { type: String, trim: true, default: '+91' },
        address: { type: String, trim: true, default: '' },
        city: { type: String, trim: true, default: '' },
        state: { type: String, trim: true, default: '' },
        vehicleType: { type: String, trim: true, default: 'bike' },
        vehicleBrand: { type: String, trim: true, default: '' },
        vehicleNumber: { type: String, trim: true, default: '' },
        profilePhoto: { type: String, default: '' }, // public file key (the app shows it)
        aadharNumber: { type: String, trim: true, default: '' },
        aadharPhoto: { type: String, default: '' }, // private key
        panNumber: { type: String, trim: true, default: '' },
        panPhoto: { type: String, default: '' },
        drivingLicenseNumber: { type: String, trim: true, default: '' },
        drivingLicensePhoto: { type: String, default: '' },
        drivingLicenseExpiry: { type: Date, default: null },
        // Personal and vehicle details asked at sign-up.
        dob: { type: Date, default: null },
        gender: { type: String, enum: ['', 'male', 'female', 'other'], default: '' },
        emergencyContact: { name: { type: String, trim: true, default: '' }, phone: { type: String, trim: true, default: '' } },
        vehicleColor: { type: String, trim: true, default: '' },
        rcPhoto: { type: String, default: '' }, // private keys
        vehicleFrontPhoto: { type: String, default: '' },
        vehicleBackPhoto: { type: String, default: '' },
        // Which business(es) the rider asked for: 'food' | 'qc' | 'both'. Vehicle type never limits this.
        deliveryType: { type: String, enum: ['food', 'qc', 'both'], default: 'both' },
        termsAcceptedAt: { type: Date, default: null },
        backgroundConsentAt: { type: Date, default: null },
        // Photos the admin turned away one by one ([] = the whole application was turned away, any photo may be replaced).
        rejectedDocs: { type: [new mongoose.Schema({ key: { type: String, required: true }, reason: { type: String, default: '' } }, { _id: false })], default: [] },
        bank: {
            accountHolderName: { type: String, trim: true, default: '' },
            accountNumber: { type: String, trim: true, default: '' },
            ifscCode: { type: String, trim: true, default: '' },
            bankName: { type: String, trim: true, default: '' },
            upiId: { type: String, trim: true, default: '' },
            upiQrKey: { type: String, default: '' },
        },
        bankUpdatedAt: { type: Date, default: null },
        referralCode: { type: String, trim: true, default: undefined },
        referredBy: { type: mongoose.Schema.Types.ObjectId, default: null },
        referralCount: { type: Number, default: 0, min: 0 }, // riders this one referred who were rewarded (the cap counts these)
        appliedAt: { type: Date, default: null },
        approvedAt: { type: Date, default: null },
        rejectedAt: { type: Date, default: null },
        rejectionReason: { type: String, trim: true, default: '' },
        deletedAt: { type: Date, default: null },
    },
    { collection: 'food_delivery_partners', timestamps: true },
);
partnerSchema.index({ phone: 1 }, { unique: true });
partnerSchema.index({ location: '2dsphere' }, { sparse: true });
partnerSchema.index({ referralCode: 1 }, { unique: true, partialFilterExpression: { referralCode: { $type: 'string' } } });

partnerSchema.pre('save', function dropBadPoint(next) {
    const c = this.location?.coordinates;
    if (!Array.isArray(c) || c.length !== 2 || !c.every((n) => Number.isFinite(n))) this.location = undefined;
    next();
});

export const FoodDeliveryPartner = mongoose.models.FoodDeliveryPartner || mongoose.model('FoodDeliveryPartner', partnerSchema);
