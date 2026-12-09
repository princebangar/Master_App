import mongoose from 'mongoose';

/**
 * A Quick Commerce SELLER: one person running one store (collection `qc_sellers`, model `QCSeller`).
 * The field names (restaurantName, ...) are kept on purpose: the admin panel and the partner app call the API with those names, so the API
 * speaks "restaurant" while the data lives in its own seller collection, apart from Food.
 */

const normalizeRatingValue = (value) => {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return 0;
    return Math.max(0, Math.min(5, Number(numeric.toFixed(1))));
};

const hasCoordinates = (loc) =>
    Array.isArray(loc?.coordinates) && loc.coordinates.length === 2
    && loc.coordinates.every((n) => typeof n === 'number' && Number.isFinite(n));

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

const geoPointSchema = new mongoose.Schema(
    {
        type: { type: String, enum: ['Point'], default: 'Point' },
        coordinates: {
            type: [Number], // [lng, lat]
            default: undefined,
            validate: {
                validator: (v) => !v || (Array.isArray(v) && v.length === 2 && v.every(isNum)),
                message: 'location.coordinates must be [lng, lat]',
            },
        },
        // Address fields stored alongside the point so the UI can consume one object.
        latitude: { type: Number },
        longitude: { type: Number },
        formattedAddress: { type: String, trim: true },
        address: { type: String, trim: true },
        addressLine1: { type: String, trim: true },
        addressLine2: { type: String, trim: true },
        area: { type: String, trim: true },
        city: { type: String, trim: true },
        state: { type: String, trim: true },
        pincode: { type: String, trim: true },
        landmark: { type: String, trim: true },
    },
    { _id: false },
);

const restaurantSchema = new mongoose.Schema(
    {
        restaurantName: { type: String, required: true, trim: true },
        ownerName: { type: String, required: true, trim: true },
        ownerEmail: { type: String, trim: true },
        ownerPhone: { type: String, trim: true },
        // bcrypt hash for the web-portal login. Never selected by default so it cannot
        // leak through the many places that return the whole document.
        portalPassword: { type: String, select: false },
        portalPasswordSetAt: { type: Date, default: null },
        // Wrong-password counter for the web login; five misses lock the password step for 15 minutes.
        portalFailedAttempts: { type: Number, default: 0 },
        portalLockedUntil: { type: Date, default: null },
        // Normalized fields for fast lookup + uniqueness; derived at write time.
        restaurantNameNormalized: { type: String, trim: true },
        ownerPhoneDigits: { type: String, trim: true },
        ownerPhoneLast10: { type: String, trim: true },
        primaryContactNumber: { type: String, trim: true },
        pureVegRestaurant: { type: Boolean, required: true, default: false },
        addressLine1: { type: String },
        addressLine2: { type: String },
        area: { type: String },
        city: { type: String },
        state: { type: String },
        pincode: { type: String },
        landmark: { type: String },
        cuisines: { type: [String], default: [] },
        openingTime: { type: String },
        closingTime: { type: String },
        openDays: { type: [String], default: [] },
        // Operational toggle from the restaurant dashboard. When false the restaurant is
        // shown offline even within open hours.
        isAcceptingOrders: { type: Boolean, default: true, index: true },
        // The partner app's look (light / dark / follow the phone), saved here so it follows the owner to a new phone.
        themeMode: { type: String, enum: ['light', 'dark', 'system'], default: 'light' },
        // Store-to-store referral (see partner/restaurantReferral.js): the code this owner shares, who brought this store, and how many referrals paid.
        referralCode: { type: String, trim: true, uppercase: true, index: { unique: true, sparse: true } },
        referredBy: { type: mongoose.Schema.Types.ObjectId, ref: 'QCSeller', default: undefined, index: true },
        referralCount: { type: Number, default: 0, min: 0 },
        panNumber: { type: String },
        nameOnPan: { type: String },
        gstRegistered: { type: Boolean, default: false },
        gstNumber: { type: String },
        gstLegalName: { type: String },
        gstAddress: { type: String },
        fssaiNumber: { type: String },
        fssaiExpiry: { type: Date },
        bankName: { type: String, trim: true },
        description: { type: String, trim: true, maxlength: 500 },
        accountNumber: { type: String },
        ifscCode: { type: String },
        accountHolderName: { type: String },
        accountType: { type: String },
        upiId: { type: String, trim: true },
        upiQrImage: { type: String, trim: true },
        menuImages: { type: [String], default: [] },
        coverImages: { type: [String], default: [] },
        // The single main cover image (`/restaurant/media/cover-image`). Separate from the
        // legacy `coverImages` list, whose route also resets `status` to pending.
        coverImage: { type: String, default: '', trim: true },
        // Premises photos: what the rider uses to recognise the pickup point.
        galleryImages: { type: [String], default: [] },
        profileImage: { type: String },
        // The seller's own photo (sign-up) and when they accepted the Terms & Privacy Policy.
        ownerImage: { type: String, trim: true },
        termsAcceptedAt: { type: Date, default: null },
        fcmTokens: { type: [String], default: [] },
        fcmTokenMobile: { type: [String], default: [] },
        // GeoJSON point used for distance queries.
        location: { type: geoPointSchema, default: undefined },
        zoneId: { type: mongoose.Schema.Types.ObjectId, ref: 'QCZone', index: true },
        businessModel: { type: String, trim: true },
        // A change the owner made to this LIVE store (address, pin, hours, photos, delivery time...) that waits for an admin:
        // { status: 'pending' | 'approved' | 'rejected', changes, submittedAt, reviewedAt, reviewedBy, rejectionReason, previous }.
        // The store keeps trading on what is on file until an admin approves it.
        storeReview: { type: mongoose.Schema.Types.Mixed, default: undefined },
        // What kind of shop this is (see shared/storeType.js).
        storeType: { type: String, enum: ['grocery', 'kirana', 'supermarket', 'pet', 'electronics', 'stationery', 'general'], default: 'grocery', index: true },
        // Photos of the shop shown on the sign-up checklist (shared/partnerOnboarding.js lists what is asked).
        storePhotos: { front: { type: String, trim: true, default: '' }, inside: { type: String, trim: true, default: '' }, signboard: { type: String, trim: true, default: '' } },
        applicationSubmittedAt: { type: Date, default: null },
        // A pending change to the compliance documents, kept apart from the ones on file
        // so the outlet keeps trading meanwhile.
        documentReview: { type: mongoose.Schema.Types.Mixed, default: undefined },
        // The admin's check of each document of an application, one by one: { pan | gst | fssai: { status, reason, reviewedAt, reviewedBy } } (core/partners/documentChecks.js)
        documentChecks: { type: mongoose.Schema.Types.Mixed, default: undefined },
        // The documents the admin added to the sign-up list beyond PAN/GST/FSSAI: [{ key, label, file, number, expiry, status, rejectionReason, uploadedAt }] (core/partners/partnerDocuments.js)
        extraDocuments: { type: [mongoose.Schema.Types.Mixed], default: undefined },
        panImage: { type: String },
        gstImage: { type: String },
        fssaiImage: { type: String },
        estimatedDeliveryTime: { type: String },
        // Rush mode: customers are told orders take `extraMinutes` longer until the owner switches it off (the base time is never changed).
        // A timed break (pause for 30 minutes): customers cannot order until this time passes. It ends by itself; going online also clears it.
        pausedUntil: { type: Date, default: null },
        rushMode: {
            active: { type: Boolean, default: false },
            extraMinutes: { type: Number, default: 15, min: 5, max: 60 },
            since: { type: Date },
        },
        // Numeric delivery time in minutes for filtering and sorting.
        estimatedDeliveryTimeMinutes: { type: Number, index: true },
        featuredDish: { type: String },
        featuredPrice: { type: Number },
        offer: { type: String },
        rating: { type: Number, default: 0, min: 0, max: 5, index: true, set: normalizeRatingValue },
        totalRatings: { type: Number, default: 0, min: 0 },
        ratingSum: { type: Number }, // exact total behind `rating` (core/ratings/runningAverage.js)
        diningSettings: {
            isEnabled: { type: Boolean, default: false },
            maxGuests: { type: Number, default: 6 },
            diningType: { type: String, default: 'family-dining' },
            // Which dining categories the restaurant is listed under (admin-managed).
            categoryIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
            primaryCategoryId: { type: mongoose.Schema.Types.ObjectId, default: null },
        },
        menu: { sections: { type: Array, default: [] } },
        petpoojaEnabled: { type: Boolean, default: false },
        petpoojaOutletId: { type: String, trim: true, default: '' },
        status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
        approvedAt: { type: Date },
        rejectedAt: { type: Date },
        rejectionReason: { type: String, trim: true },
        // Whether the menu prices already contain GST. False (the stored price is net, tax
        // is added on top) is what every restaurant did before this existed. Per
        // restaurant rather than per dish: a kitchen prices one way or the other.
        priceIncludesGst: { type: Boolean, default: false },
        // Free delivery for this restaurant. 'inherit' follows the platform rule; 'off'
        // excludes it from a platform promotion; 'custom' runs its own radius and minimum.
        // Admin-only: waiving the fee costs the platform, not the restaurant.
        freeDeliveryRule: {
            mode: { type: String, enum: ['inherit', 'off', 'custom'], default: 'inherit' },
            maxDistanceKm: { type: Number, min: 0, default: 3 },
            minOrderAmount: { type: Number, min: 0, default: 300 },
        },
        // How far this restaurant delivers, in km from its own location. Null means no
        // radius is set and only the zone decides. Written only through the service-radius
        // service, which checks the platform ceiling.
        serviceRadiusKm: { type: Number, min: 0, default: null },
        // Commission the platform takes on this restaurant's food at settlement. Null/0: none. Admin-only.
        commissionPercent: { type: Number, min: 0, max: 100, default: null },
        serviceRadiusUpdatedBy: { type: String, enum: ['restaurant', 'admin', null], default: null },
        serviceRadiusUpdatedAt: { type: Date, default: null },
        // Opening hours day by day: { Monday: { isOpen, openingTime, closingTime }, ... }. openingTime / closingTime / openDays
        // above are kept in step with it (earliest open, latest close, the open days) for the customer-facing readers.
        outletTimings: { type: mongoose.Schema.Types.Mixed, default: undefined },
        // When the payout account was last changed. Withdrawals are held for a day after a change.
        bankUpdatedAt: { type: Date, default: null },
        // The owner closed the account. Kept for orders and accounting; the store cannot sign in or be listed.
        deletedAt: { type: Date, default: null },
    },
    { collection: 'qc_sellers', timestamps: true },
);

restaurantSchema.pre('validate', function normalizeDerivedFields(next) {
    const name = typeof this.restaurantName === 'string' ? this.restaurantName : '';
    this.restaurantNameNormalized = name.trim().toLowerCase().replace(/\s+/g, ' ') || undefined;

    const phoneRaw = typeof this.ownerPhone === 'string' || typeof this.ownerPhone === 'number' ? String(this.ownerPhone) : '';
    const digits = phoneRaw.replace(/\D/g, '').slice(-15); // guard against country prefixes
    this.ownerPhoneDigits = digits || undefined;
    this.ownerPhoneLast10 = digits ? digits.slice(-10) : undefined;

    const ADDRESS_FIELDS = ['addressLine1', 'addressLine2', 'area', 'city', 'state', 'pincode', 'landmark'];
    const hasFlatAddress = ADDRESS_FIELDS.some((f) => this[f]);

    if (this.location) {
        const hasLatLng = isNum(this.location.latitude) && isNum(this.location.longitude);
        if (!hasCoordinates(this.location) && !hasLatLng) {
            // A location with no usable point would break the 2dsphere index on write, so
            // keep the address fields and drop the location.
            for (const f of ADDRESS_FIELDS) if (!this[f] && this.location[f]) this[f] = this.location[f];
            this.location = undefined;
        }
    }

    if (this.location) {
        // Sync coordinates <-> latitude/longitude.
        if (!hasCoordinates(this.location) && isNum(this.location.longitude) && isNum(this.location.latitude)) {
            this.location.coordinates = [this.location.longitude, this.location.latitude];
        }
        if (hasCoordinates(this.location)) {
            const [clng, clat] = this.location.coordinates;
            if (!isNum(this.location.latitude)) this.location.latitude = clat;
            if (!isNum(this.location.longitude)) this.location.longitude = clng;
        }
        // Sync flat address -> location where the location's own field is empty.
        if (hasFlatAddress) {
            for (const f of ADDRESS_FIELDS) if (!this.location[f] && this[f]) this.location[f] = this[f];
        }
    }

    // Derive the numeric delivery time from "25-30 mins", "30 mins" or "45" when not set.
    if (this.estimatedDeliveryTimeMinutes === undefined || this.estimatedDeliveryTimeMinutes === null) {
        const raw = typeof this.estimatedDeliveryTime === 'string' ? this.estimatedDeliveryTime : '';
        const match = raw.match(/(\d{1,3})/);
        if (match) {
            const minutes = parseInt(match[1], 10);
            if (Number.isFinite(minutes)) this.estimatedDeliveryTimeMinutes = minutes;
        }
    }
    next();
});

restaurantSchema.index({ ownerPhone: 1 });
restaurantSchema.index({ restaurantName: 1 });
restaurantSchema.index({ restaurantNameNormalized: 1 });
restaurantSchema.index({ city: 1 });
restaurantSchema.index({ 'location.city': 1 });
restaurantSchema.index({ location: '2dsphere' });
restaurantSchema.index({ restaurantName: 1, ownerPhone: 1 });
// Uniqueness at the database level so two simultaneous registrations cannot both succeed.
// Partial, so older documents without the normalized fields do not block it.
restaurantSchema.index(
    { restaurantNameNormalized: 1, ownerPhoneLast10: 1 },
    {
        unique: true,
        partialFilterExpression: {
            restaurantNameNormalized: { $type: 'string' },
            ownerPhoneLast10: { $type: 'string' },
        },
    },
);
// One seller, one store: a phone number can run only one live store. Removed stores drop their number, so they never block a new one.
restaurantSchema.index({ ownerPhoneLast10: 1 }, { unique: true, partialFilterExpression: { ownerPhoneLast10: { $type: 'string' } } });
restaurantSchema.index({ status: 1, createdAt: -1 });

export const QCSeller = mongoose.models.QCSeller || mongoose.model('QCSeller', restaurantSchema);
