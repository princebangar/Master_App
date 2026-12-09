import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

const point = new mongoose.Schema({ type: { type: String, enum: ['Point'], default: 'Point' }, coordinates: { type: [Number], default: undefined } }, { _id: false });

/**
 * A SOS alert raised by a passenger or a driver (collection `taxisosalerts`; the dashboard reads it lazily through
 * `mongoose.models.TaxiSosAlert`).
 *
 *   status        open -> acknowledged -> resolved. Resolving is one conditional update, so two admins cannot both win.
 *   activeKey     "<role>:<personId>:<rideId|none>" while the alert is open or acknowledged, UNSET once resolved. A unique
 *                 partial index on it means a person has at most ONE live alert per ride: pressing the button again while it
 *                 is still live is the same alert (idempotent), pressing it for another ride is another one.
 *   riderPhone / driverPhone  admin-side only; never in the response of the person who raised it.
 */
const sosSchema = new mongoose.Schema(
    {
        status: { type: String, enum: ['open', 'acknowledged', 'resolved'], default: 'open', index: true },
        raisedByRole: { type: String, enum: ['USER', 'DRIVER'], required: true },
        raisedById: { type: ObjectId, required: true },
        activeKey: { type: String, default: undefined },
        rideId: { type: ObjectId, default: null, index: true },
        tripCode: { type: String, default: '', trim: true, maxlength: 60 },
        serviceType: { type: String, default: 'general', trim: true, maxlength: 30 },
        userId: { type: ObjectId, default: null },
        driverId: { type: ObjectId, default: null },
        riderName: { type: String, default: '', trim: true, maxlength: 120 },
        driverName: { type: String, default: '', trim: true, maxlength: 120 },
        riderPhone: { type: String, default: '', trim: true, maxlength: 30 },
        driverPhone: { type: String, default: '', trim: true, maxlength: 30 },
        vehicleLabel: { type: String, default: '', trim: true, maxlength: 120 },
        pickupAddress: { type: String, default: '', trim: true, maxlength: 300 },
        dropAddress: { type: String, default: '', trim: true, maxlength: 300 },
        locationLabel: { type: String, default: '', trim: true, maxlength: 300 },
        location: { type: point, default: undefined },
        message: { type: String, default: '', trim: true, maxlength: 500 },
        logs: { type: [new mongoose.Schema({ at: { type: Date, default: Date.now }, action: String, by: String, note: { type: String, maxlength: 1000 } }, { _id: false })], default: [] },
        acknowledgedAt: { type: Date, default: null },
        acknowledgedBy: { type: ObjectId, default: null },
        resolvedAt: { type: Date, default: null },
        resolvedBy: { type: ObjectId, default: null },
        resolutionNote: { type: String, default: '', maxlength: 1000 },
        escalatedAt: { type: Date, default: null },
    },
    { collection: 'taxisosalerts', timestamps: true },
);
sosSchema.index({ activeKey: 1 }, { unique: true, partialFilterExpression: { activeKey: { $type: 'string' } } });
sosSchema.index({ raisedByRole: 1, raisedById: 1, createdAt: -1 });
sosSchema.index({ status: 1, createdAt: -1 });
sosSchema.index({ location: '2dsphere' }, { sparse: true });
export const TaxiSosAlert = mongoose.models.TaxiSosAlert || mongoose.model('TaxiSosAlert', sosSchema);

/** The one settings document of the Safety Center (`scope: 'default'`). Old field names kept: the settings page posts them. */
const settingSchema = new mongoose.Schema(
    {
        scope: { type: String, default: 'default', unique: true },
        enable_sos: { type: Boolean, default: true },
        enable_ride_check: { type: Boolean, default: true },
        popup_interval_minutes: { type: Number, default: 15, min: 1, max: 240 },
        max_trusted_contacts: { type: Number, default: 5, min: 1, max: 10 },
        emergency_helpline: { type: String, default: '112', trim: true, maxlength: 20 },
        alert_timeout_minutes: { type: Number, default: 5, min: 1, max: 120 },
        notify_trusted_contacts: { type: Boolean, default: true },
    },
    { collection: 'taxisafetysettings', timestamps: true },
);
export const TaxiSafetySetting = mongoose.models.TaxiSafetySetting || mongoose.model('TaxiSafetySetting', settingSchema);

/** A trusted contact of a passenger or a driver. Owned by one person; every read and write filters by (ownerRole, ownerId). */
const contactSchema = new mongoose.Schema(
    {
        ownerRole: { type: String, enum: ['USER', 'DRIVER'], required: true },
        ownerId: { type: ObjectId, required: true },
        name: { type: String, required: true, trim: true, maxlength: 80 },
        relation: { type: String, default: '', trim: true, maxlength: 40 },
        phone: { type: String, required: true, trim: true, maxlength: 20 },
        email: { type: String, default: '', trim: true, lowercase: true, maxlength: 254 },
        isPrimary: { type: Boolean, default: false },
    },
    { collection: 'taxitrustedcontacts', timestamps: true },
);
contactSchema.index({ ownerRole: 1, ownerId: 1, phone: 1 }, { unique: true });
export const TaxiTrustedContact = mongoose.models.TaxiTrustedContact || mongoose.model('TaxiTrustedContact', contactSchema);

/** A trip-share link. Only the SHA-256 of the random token is stored; the token itself is shown once, to the person who made it. */
const shareSchema = new mongoose.Schema(
    {
        tokenHash: { type: String, required: true, unique: true },
        rideId: { type: ObjectId, required: true, index: true },
        userId: { type: ObjectId, required: true },
        expiresAt: { type: Date, required: true },
        revokedAt: { type: Date, default: null },
    },
    { collection: 'taxitripshares', timestamps: true },
);
shareSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 7 * 24 * 3600 });
export const TaxiTripShare = mongoose.models.TaxiTripShare || mongoose.model('TaxiTripShare', shareSchema);

/** A passenger's report about a driver (or a driver's about a passenger): rude behaviour, unsafe driving ... Handled by admins. */
const reportSchema = new mongoose.Schema(
    {
        reportedByRole: { type: String, enum: ['USER', 'DRIVER'], required: true },
        reportedById: { type: ObjectId, required: true },
        rideId: { type: ObjectId, default: null },
        category: { type: String, default: 'other', trim: true, maxlength: 40 },
        description: { type: String, required: true, trim: true, maxlength: 2000 },
        status: { type: String, enum: ['open', 'reviewed', 'dismissed'], default: 'open' },
    },
    { collection: 'taxisafetyreports', timestamps: true },
);
reportSchema.index({ reportedByRole: 1, reportedById: 1, createdAt: -1 });
export const TaxiSafetyReport = mongoose.models.TaxiSafetyReport || mongoose.model('TaxiSafetyReport', reportSchema);
