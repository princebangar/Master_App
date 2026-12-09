import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * A home-services booking (collection `sv_bookings`) and the requests sent to workers for it (`sv_booking_requests`).
 *
 * STATUS  searching -> accepted -> on_the_way -> arrived -> in_progress -> work_done -> completed
 *         side paths: cancelled, no_worker (nobody accepted in time).
 *         This slice creates `searching`, `accepted`, `cancelled` and `no_worker`; the rest are the next slices' (they are listed
 *         here so every query that means "a job this worker is holding" reads one list).
 *
 * The service, price and address are COPIED into the booking: a later change to the catalogue or the customer's saved
 * address must never change what was booked or what was charged. Money is integer paise.
 *
 * TIME  `startsAt`..`endsAt` is the window the worker is busy: an instant booking starts now, a scheduled one at `scheduledFor`;
 *       it lasts the service's time x the units. A worker may not hold two jobs whose windows (plus the admin's gap) overlap.
 *
 * SEARCH  `wave` counts the groups of workers asked so far; `waveStartedAt` is when the latest group was asked;
 *         `searchExpiresAt` is when the search gives up (`no_worker`). The admin's timings are copied in too (`rules`).
 */
export const BOOKING_STATUS = Object.freeze({
    SEARCHING: 'searching', ACCEPTED: 'accepted', ON_THE_WAY: 'on_the_way', ARRIVED: 'arrived', IN_PROGRESS: 'in_progress',
    WORK_DONE: 'work_done', COMPLETED: 'completed', CANCELLED: 'cancelled', NO_WORKER: 'no_worker',
});
/** A worker who has accepted and not finished is holding the time. */
export const HOLDING = Object.freeze(['accepted', 'on_the_way', 'arrived', 'in_progress', 'work_done']);
export const OPEN = Object.freeze(['searching', ...HOLDING]);

const bookingSchema = new mongoose.Schema(
    {
        number: { type: String, required: true },
        customerId: { type: ObjectId, required: true, index: true },
        customer: { name: { type: String, default: '' }, phone: { type: String, default: '' } },
        service: {
            id: { type: ObjectId, required: true }, name: { type: String, required: true }, categoryName: { type: String, default: '' },
            image: { type: String, default: '' }, unitPricePaise: { type: Number, required: true, min: 0 }, durationMinutes: { type: Number, required: true, min: 1 },
        },
        quantity: { type: Number, required: true, min: 1 },
        totalPaise: { type: Number, required: true, min: 0 },
        address: {
            text: { type: String, required: true, trim: true },
            lat: { type: Number, required: true }, lng: { type: Number, required: true },
            location: { type: { type: String, enum: ['Point'], default: 'Point' }, coordinates: { type: [Number], default: undefined } },
        },
        zoneId: { type: ObjectId, default: null },

        instant: { type: Boolean, default: true }, // false = scheduled: workers are asked at once but silently
        scheduledFor: { type: Date, default: null },
        scheduledUntil: { type: Date, default: null }, // end of the arrival window the customer picked ("1:00 pm - 3:00 pm"); null for an instant booking
        startsAt: { type: Date, required: true },
        endsAt: { type: Date, required: true },
        paymentMethod: { type: String, enum: ['cash'], default: 'cash' }, // online payment arrives with the payment slice

        status: { type: String, enum: Object.values(BOOKING_STATUS), default: 'searching', index: true },
        workerId: { type: ObjectId, default: null },
        acceptedAt: { type: Date, default: null },

        wave: { type: Number, default: 0, min: 0 },
        waveStartedAt: { type: Date, default: null },
        searchExpiresAt: { type: Date, required: true },
        // the admin's rules when it was booked: a later change never changes what this booking was promised
        rules: {
            waveSeconds: Number, slotBufferMinutes: Number, commissionPercent: { type: Number, default: 0 },
            cancelCharges: { type: mongoose.Schema.Types.Mixed, default: undefined }, // { accepted|onTheWay|arrived: { type: 'flat'|'percent', value } } (flat value in paise)
        },

        // The two 4-digit codes the customer gives the worker: `start` when the worker arrives, `completion` when the work is done.
        // Never sent to the worker, the admin or the list; only the customer's own booking page shows the one that is due (select: false).
        codes: { type: new mongoose.Schema({ start: String, completion: String }, { _id: false }), select: false, default: undefined },
        otpFails: { start: { type: Number, default: 0 }, completion: { type: Number, default: 0 } },
        otpLockedUntil: { type: Date, default: null },
        onTheWayAt: { type: Date, default: null },
        arrivedAt: { type: Date, default: null },
        startedAt: { type: Date, default: null },
        workDoneAt: { type: Date, default: null },
        completedAt: { type: Date, default: null },
        // Extra work found on the job. The worker adds it, the customer approves or turns it down; only approved ones are charged.
        extras: { type: [new mongoose.Schema({ title: { type: String, required: true, trim: true }, amountPaise: { type: Number, required: true, min: 1 }, status: { type: String, enum: ['pending', 'approved', 'rejected', 'withdrawn'], default: 'pending' }, at: { type: Date, default: Date.now }, respondedAt: { type: Date, default: null } })], default: [] },
        finalPaise: { type: Number, default: null }, // what is charged: the final price when completed, or the cancellation fee when a customer cancelled late
        cancelFee: { type: new mongoose.Schema({ stage: String, amountPaise: Number }, { _id: false }), default: undefined },
        // The customer's rating of the worker, once, after the job is completed.
        rating: { stars: { type: Number, min: 1, max: 5 }, comment: { type: String, default: '' }, at: { type: Date, default: null } },
        // Paid AFTER the job: online (the customer pays in the app) or cash (the worker says they were paid). One of them, once.
        payment: {
            status: { type: String, enum: ['pending', 'paid'], default: 'pending' },
            method: { type: String, enum: ['', 'cash', 'online', 'waived'], default: '' }, // waived: the admin forgave a cancellation fee
            orderId: { type: String, default: '' }, paymentId: { type: String, default: '' }, // the gateway's, for online
            amountPaise: { type: Number, default: null }, paidAt: { type: Date, default: null },
            commissionPaise: { type: Number, default: null }, workerPaise: { type: Number, default: null }, settledAt: { type: Date, default: null },
        },

        cancelledBy: { type: String, enum: ['', 'customer', 'admin', 'system'], default: '' },
        cancelReason: { type: String, default: '' },
        cancelledAt: { type: Date, default: null },
        history: { type: [new mongoose.Schema({ status: String, at: { type: Date, default: Date.now }, by: { type: String, default: '' }, note: { type: String, default: '' } }, { _id: false })], default: [] },
    },
    { collection: 'sv_bookings', timestamps: true },
);
bookingSchema.index({ number: 1 }, { unique: true });
bookingSchema.index({ customerId: 1, createdAt: -1 });
bookingSchema.index({ workerId: 1, status: 1, startsAt: 1 });
bookingSchema.index({ status: 1, searchExpiresAt: 1 });
bookingSchema.index({ 'address.location': '2dsphere' }, { sparse: true });

const requestSchema = new mongoose.Schema(
    {
        bookingId: { type: ObjectId, required: true },
        workerId: { type: ObjectId, required: true },
        wave: { type: Number, required: true },
        ring: { type: Boolean, default: false }, // an instant booking rings; a scheduled one is silent
        status: { type: String, enum: ['sent', 'declined', 'accepted', 'lost', 'cancelled'], default: 'sent' },
        distanceKm: { type: Number, default: null },
        sentAt: { type: Date, default: Date.now },
        respondedAt: { type: Date, default: null },
    },
    { collection: 'sv_booking_requests', timestamps: true },
);
// One request per worker per booking: a second wave never asks the same worker again.
requestSchema.index({ bookingId: 1, workerId: 1 }, { unique: true });
requestSchema.index({ workerId: 1, status: 1, sentAt: -1 });

export const SVBooking = mongoose.models.SVBooking || mongoose.model('SVBooking', bookingSchema);
export const SVBookingRequest = mongoose.models.SVBookingRequest || mongoose.model('SVBookingRequest', requestSchema);
