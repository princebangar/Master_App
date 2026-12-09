import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * A home-services worker (collection `sv_workers`): the person who goes to the customer's address. There are no vendors, so the
 * worker signs up in the Partner app, picks the services they give, and an admin approves.
 *
 *   status      pending (waiting for review) | approved | rejected | suspended | deactivated (closed by the worker)
 *   documents   what the admin's settings asked for. Each one is accepted or turned away on its own (`status`), so a worker with
 *               one bad photo only sends that one again. The file is a PRIVATE storage key; it leaves the server as a short-lived link.
 *   serviceIds  the services this worker gives (from the admin's catalogue). They are the ONLY thing used to decide who is asked
 *               for a booking, so the admin and the worker can both edit them.
 *   isOnline / location / lastSeenAt   used by dispatch (slice 4); stored here so the shape does not change later.
 *
 * The phone is stored as the last 10 digits and is unique among accounts that are not closed.
 */
const documentSchema = new mongoose.Schema(
    {
        key: { type: String, required: true, trim: true, lowercase: true },
        label: { type: String, trim: true, default: '' },
        file: { type: String, default: '' }, // private storage key
        status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
        rejectionReason: { type: String, trim: true, default: '' },
        uploadedAt: { type: Date, default: Date.now },
    },
    { _id: false },
);

const workerSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        phone: { type: String, required: true, trim: true },
        email: { type: String, trim: true, lowercase: true, default: '' },
        address: { type: String, trim: true, default: '' },
        city: { type: String, trim: true, default: '' },
        profilePhoto: { type: String, default: '' }, // public link
        documents: { type: [documentSchema], default: [] },
        serviceIds: { type: [{ type: ObjectId, ref: 'SVService' }], default: [] },

        status: { type: String, enum: ['pending', 'approved', 'rejected', 'suspended', 'deactivated'], default: 'pending', index: true },
        rejectionReason: { type: String, trim: true, default: '' },
        suspendedReason: { type: String, trim: true, default: '' },
        approvedAt: { type: Date, default: null },
        reviewedBy: { type: ObjectId, default: null },

        isOnline: { type: Boolean, default: false },
        location: { type: { type: String, enum: ['Point'] }, coordinates: { type: [Number], default: undefined } },
        lastSeenAt: { type: Date, default: null }, // the app was heard from
        locationAt: { type: Date, default: null }, // when `location` was TAKEN
        locationAccuracy: { type: Number, default: null },

        // What the worker owes the platform: the commission on jobs paid in CASH (they kept the customer's money). It is paid down from
        // earnings automatically, or by a cash deposit the admin records. At or over the admin's cash limit the worker gets no new jobs.
        duePaise: { type: Number, default: 0, min: 0, validate: { validator: Number.isSafeInteger, message: 'duePaise must be whole paise' } },
        // Booking events already counted into `duePaise` (keeps a replayed settlement from counting twice); only the latest are kept.
        dueApplied: { type: [String], default: [], select: false },
        // Where withdrawals go. Copied onto each withdrawal request when it is made.
        bank: { type: new mongoose.Schema({ holderName: String, accountNumber: String, ifsc: String, bankName: String, upiId: String, updatedAt: Date }, { _id: false }), default: undefined, select: false },

        // Counters the admin reads; the booking slices keep them up to date.
        cancelCount: { type: Number, default: 0, min: 0 },
        ratingSum: { type: Number, default: 0, min: 0 },
        ratingCount: { type: Number, default: 0, min: 0 },

        fcmTokens: { type: [String], default: [] },
        deletedAt: { type: Date, default: null },
    },
    { collection: 'sv_workers', timestamps: true },
);

// One live account per phone. A closed (deleted) account frees the number.
workerSchema.index({ phone: 1 }, { unique: true, partialFilterExpression: { deletedAt: { $type: 'null' } } });
workerSchema.index({ location: '2dsphere' }, { sparse: true });
workerSchema.index({ status: 1, createdAt: -1 });
workerSchema.index({ serviceIds: 1, status: 1, isOnline: 1 });

export const SVWorker = mongoose.models.SVWorker || mongoose.model('SVWorker', workerSchema);
