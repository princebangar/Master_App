import mongoose from 'mongoose';

const { ObjectId, Mixed } = mongoose.Schema.Types;

/**
 * A taxi driver (collection `taxidrivers`, model `TaxiDriver`: the old backend's names, so existing drivers keep working).
 *
 * Account state is two old fields that stay in step:
 *   status   pending | approved | rejected | suspended (older rows may hold `disapproved` / `inactive`: read them through
 *            `canonicalStatus` in driver.shared.js, never directly)
 *   approve  true only while approved
 * `statusHistory` keeps who moved the account and why. `deletedAt` is a soft delete; the phone is released then (see
 * driver.admin.service.js) so the person can register again.
 *
 * Slice 3 (rides) writes `location` / `lastLocationAt` / `isOnRide` / `activeAssignments`; Slice 4 (money) owns `wallet`.
 * `documents` is a map of document key -> { fileKey (a PRIVATE storage key), identifyNumber, expiryDate, status, reviewNote }.
 */
const pointSchema = new mongoose.Schema({ type: { type: String, enum: ['Point'], default: 'Point' }, coordinates: { type: [Number], default: [0, 0] } }, { _id: false });

const assignmentSchema = new mongoose.Schema({
    vertical: { type: String, enum: ['food', 'quickCommerce', 'taxi', 'serviceProvider'] },
    jobType: { type: String, enum: ['foodDelivery', 'quickCommerceDelivery', 'taxiRide', 'serviceBooking'] },
    jobId: { type: ObjectId },
    at: { type: Date },
}, { _id: false });

const driverSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        phone: { type: String, required: true, unique: true, trim: true },
        email: { type: String, default: '', trim: true },
        fcmTokenWeb: { type: String, default: '', trim: true },
        fcmTokenMobile: { type: String, default: '', trim: true },
        owner_id: { type: ObjectId, ref: 'TaxiOwner', default: null, index: true },
        service_location_id: { type: ObjectId, ref: 'TaxiServiceLocation', default: null, index: true },
        country: { type: Mixed, default: null },
        profile_picture: { type: String, default: '', trim: true },
        profileImage: { type: String, default: '', trim: true },
        gender: { type: String, default: '', trim: true },
        password: { type: String, select: false, default: '' }, // scrypt hash; the driver app signs in by OTP, the admin may set one
        isOnline: { type: Boolean, default: false },
        isOnRide: { type: Boolean, default: false },
        serviceCapabilities: { type: [String], enum: ['taxi', 'delivery', 'quickCommerce', 'parcel', 'outstation'], default: ['taxi'] },
        driverClass: { type: String, enum: ['two_wheeler', 'passenger_taxi', 'parcel_vehicle', ''], default: '', index: true },
        serviceIntents: { type: [String], default: [] },
        workMode: { type: String, enum: ['all', 'taxi', 'delivery', 'quickCommerce'], default: 'all' },
        activeAssignments: { type: [assignmentSchema], default: [] },
        vehicleType: { type: String, default: '' },
        vehicleTypeId: { type: ObjectId, ref: 'TaxiVehicle', default: null },
        vehicleIconType: { type: String, default: 'car', trim: true },
        vehicleMake: { type: String, default: '', trim: true },
        vehicleModel: { type: String, default: '', trim: true },
        vehicleYear: { type: String, default: '', trim: true },
        registerFor: { type: String, default: 'taxi', trim: true },
        serviceCategories: { type: [String], default: [] },
        vehicleNumber: { type: String, default: '', trim: true },
        vehicleColor: { type: String, default: '', trim: true },
        vehicleImage: { type: String, default: '', trim: true },
        city: { type: String, default: '', trim: true },
        referralCode: { type: String, default: '', trim: true },
        referredBy: { type: ObjectId, ref: 'TaxiDriver', default: null, index: true },
        approve: { type: Boolean, default: false },
        status: { type: String, default: 'pending', trim: true },
        statusHistory: {
            type: [new mongoose.Schema({ status: String, at: Date, by: { type: ObjectId, default: null }, byType: { type: String, default: 'admin' }, reason: { type: String, default: '' } }, { _id: false })],
            default: [],
        },
        reviewedAt: { type: Date, default: null },
        reviewedBy: { type: ObjectId, default: null },
        rejectionReason: { type: String, default: '', trim: true },
        suspensionReason: { type: String, default: '', trim: true },
        rating: { type: Number, default: 0, min: 0, max: 5 },
        ratingCount: { type: Number, default: 0, min: 0 },
        totalRatingScore: { type: Number, default: 0, min: 0 },
        deletedAt: { type: Date, default: null, index: true },
        deletion_reason: { type: String, default: '', trim: true },
        deletedPhone: { type: String, default: '', trim: true },
        deletionRequest: {
            status: { type: String, enum: ['none', 'pending', 'approved', 'rejected'], default: 'none', index: true },
            reason: { type: String, default: '', trim: true },
            requestedAt: { type: Date, default: null },
            reviewedAt: { type: Date, default: null },
            reviewedBy: { type: ObjectId, default: null },
            adminNote: { type: String, default: '', trim: true },
        },
        wallet: {
            balance: { type: Number, default: 0 },
            cashLimit: { type: Number, default: 500, min: 0 },
            isBlocked: { type: Boolean, default: false },
        },
        zoneId: { type: ObjectId, ref: 'TaxiZone', default: null },
        location: { type: pointSchema, default: () => ({ type: 'Point', coordinates: [0, 0] }) },
        lastLocationAt: { type: Date, default: null },
        // How exact the last position was, in metres (the phone's own figure: smaller is better). null = not known (an older app): treated as good.
        locationAccuracy: { type: Number, default: null },
        documents: { type: Mixed, default: {} },
        emergencyContacts: {
            type: [{ name: { type: String, required: true, trim: true }, phone: { type: String, required: true, trim: true }, source: { type: String, enum: ['manual', 'device'], default: 'manual' } }],
            default: [],
        },
        onboarding: { type: Mixed, default: {} },
    },
    { collection: 'taxidrivers', timestamps: true },
);

driverSchema.index({ 'deletionRequest.status': 1, deletedAt: 1 });
driverSchema.index({ deletedAt: 1, createdAt: -1 });
driverSchema.index({ approve: 1, deletedAt: 1, createdAt: -1 });
driverSchema.index({ status: 1, deletedAt: 1 });
driverSchema.index({ phone: 1, deletedAt: 1 });
driverSchema.index({ isOnline: 1, isOnRide: 1 });
driverSchema.index({ location: '2dsphere' });

export const TaxiDriver = mongoose.models.TaxiDriver || mongoose.model('TaxiDriver', driverSchema);

/**
 * Where an applicant is in the sign-up (the app keeps the `registrationId`). The proof of the phone number is the OTP
 * (core/otp); every later step is addressed by the random registrationId, never by the phone alone.
 */
const registrationSchema = new mongoose.Schema(
    {
        registrationId: { type: String, required: true, unique: true, trim: true },
        phone: { type: String, required: true, index: true, trim: true },
        role: { type: String, enum: ['driver', 'owner'], default: 'driver' },
        status: { type: String, enum: ['otp_sent', 'otp_verified', 'personal_saved', 'vehicle_saved', 'documents_saved', 'completed'], default: 'otp_sent' },
        otpVerifiedAt: { type: Date, default: null },
        personal: { fullName: { type: String, default: '' }, email: { type: String, default: '' }, gender: { type: String, default: '' }, passwordHash: { type: String, default: '', select: false } },
        referralCode: { type: String, default: '' },
        vehicle: { type: Mixed, default: {} },
        documents: { type: Mixed, default: {} },
        finalDriverId: { type: ObjectId, ref: 'TaxiDriver', default: null },
        expiresAt: { type: Date, required: true },
    },
    { timestamps: true },
);
registrationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const TaxiDriverRegistrationSession = mongoose.models.TaxiDriverRegistrationSession || mongoose.model('TaxiDriverRegistrationSession', registrationSchema);

/**
 * The catalogue of documents a driver must upload, and of the vehicle form fields (collection `taxidriverneededdocuments`;
 * food rider onboarding reads the same collection directly, so names and fields stay as the old backend had them).
 */
const neededSchema = new mongoose.Schema(
    {
        template_type: { type: String, enum: ['document', 'vehicle_field'], default: 'document', index: true, trim: true },
        name: { type: String, required: true, trim: true },
        slug: { type: String, required: true, trim: true, unique: true, index: true },
        account_type: { type: String, enum: ['individual', 'fleet_drivers', 'both'], default: 'individual', trim: true },
        image_type: { type: String, enum: ['front_back', 'front', 'back', 'image'], default: 'front_back', trim: true },
        has_expiry_date: { type: Boolean, default: false },
        has_identify_number: { type: Boolean, default: false },
        identify_number_key: { type: String, default: '', trim: true },
        is_editable: { type: Boolean, default: false },
        is_required: { type: Boolean, default: false },
        key: { type: String, default: '', trim: true },
        front_key: { type: String, default: '', trim: true },
        back_key: { type: String, default: '', trim: true },
        active: { type: Boolean, default: true },
        applies_to: { type: [String], enum: ['two_wheeler', 'passenger_taxi', 'parcel_vehicle'], default: [], index: true },
        field_key: { type: String, default: '', trim: true, index: true },
        field_type: { type: String, default: 'text', trim: true },
        field_group: { type: String, default: '', trim: true },
        placeholder: { type: String, default: '', trim: true },
        help_text: { type: String, default: '', trim: true },
        sort_order: { type: Number, default: 0 },
        options: { type: [String], default: [] },
    },
    { timestamps: true },
);
neededSchema.index({ name: 1 });
neededSchema.index({ active: 1, image_type: 1 });

export const TaxiDriverNeededDocument = mongoose.models.TaxiDriverNeededDocument || mongoose.model('TaxiDriverNeededDocument', neededSchema);
