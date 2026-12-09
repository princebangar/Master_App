import mongoose from 'mongoose';

const { ObjectId, Mixed } = mongoose.Schema.Types;

/**
 * A taxi ride (collection `taxirides`, model `TaxiRide`: the old backend's names, and the old field names the apps read:
 * pickupLocation / dropLocation as GeoJSON, fare, baseFare, waitingChargeAmount, liveStatus, otp ...).
 *
 *   status      searching | accepted | ongoing | completed | cancelled        (what the apps and admin list by)
 *   liveStatus  searching | accepted | arriving | started | arrived | completed | cancelled
 *               "arriving" is the driver at the pickup waiting for the OTP; "arrived" is the drop reached.
 *   statusHistory   append-only: every move, who made it, when and why. Written in the SAME atomic update as the move.
 *   fareSnapshot    everything the fare was priced with (rule values, trip measure, fare lines, surge, insurance),
 *                   frozen at booking. Later edits to a fare rule never reach an existing ride: completion reads this,
 *                   never the live rule. It also carries what Slice 4 needs to settle (commission values, tax, platform fee).
 *   activeKey       the passenger's id while the ride is live and unset after; a unique sparse index on it is what makes
 *                   "one live ride per passenger" hold even for two simultaneous bookings.
 *   idempotencyKey  the booking's Idempotency-Key; unique per passenger, so a retried request returns the same ride.
 */
const point = new mongoose.Schema({ type: { type: String, enum: ['Point'], default: 'Point' }, coordinates: { type: [Number], default: undefined } }, { _id: false });

const historySchema = new mongoose.Schema({
    from: { type: String, default: '' }, to: { type: String, required: true },
    actorRole: { type: String, default: 'system' }, actorId: { type: ObjectId, default: null },
    at: { type: Date, required: true }, reason: { type: String, default: '' },
}, { _id: false });

const rideSchema = new mongoose.Schema(
    {
        request_id: { type: String, required: true, trim: true },
        userId: { type: ObjectId, ref: 'User', required: true },
        driverId: { type: ObjectId, ref: 'TaxiDriver', default: null },
        vehicleTypeId: { type: ObjectId, ref: 'TaxiVehicle', default: null },
        vehicleTypeIds: { type: [ObjectId], default: [] },
        vehicleIconType: { type: String, default: '', trim: true },
        vehicleIconUrl: { type: String, default: '', trim: true },
        serviceType: { type: String, default: 'ride' },
        transport_type: { type: String, default: 'taxi' },
        bookingMode: { type: String, default: 'normal' },
        // A ride booked for later: the pickup time the passenger chose. The ride sits in `scheduled` (no driver search, no live-ride slot) until shortly before it.
        scheduledFor: { type: Date, default: null },
        service_location_id: { type: ObjectId, ref: 'TaxiServiceLocation', default: null },
        zoneId: { type: ObjectId, ref: 'TaxiZone', default: null },

        pickupLocation: { type: point, required: true },
        dropLocation: { type: point, required: true },
        pickupAddress: { type: String, default: '', trim: true },
        dropAddress: { type: String, default: '', trim: true },
        stops: { type: [{ lat: Number, lng: Number, address: { type: String, default: '' }, _id: false }], default: [] },
        estimatedDistanceMeters: { type: Number, default: 0 },
        estimatedDurationMinutes: { type: Number, default: 0 },
        distanceSource: { type: String, default: '' },

        // Rupees. `fare` is the booking's agreed fare until completion, then the final bill.
        fare: { type: Number, default: 0 },
        baseFare: { type: Number, default: 0 },
        fareOffer: { type: Number, default: 0 }, // rupees the passenger moved the price at booking (negative = asked for less); already inside `fare` and `baseFare`
        fareBoost: { type: Number, default: 0 }, // rupees the passenger added while the ride was searching (already inside `fare` and `baseFare`)
        bidAmount: { type: Number, default: null }, // the price the passenger took from a driver's counter-offer
        bidDriverId: { type: ObjectId, ref: 'TaxiDriver', default: null },
        waitingChargeAmount: { type: Number, default: 0 },
        timeChargeAmount: { type: Number, default: 0 },
        distanceChargeAmount: { type: Number, default: 0 },
        additionalCharge: { type: Number, default: 0 },
        recovered_cancellation_due: { type: Number, default: 0 },
        insurance_fee: { type: Number, default: 0 },
        fareSnapshot: { type: Mixed, default: null },
        paymentMethod: { type: String, enum: ['cash', 'online'], default: 'cash' },
        // 'wallet' = the passenger chose to pay from the wallet: the balance is checked when booking and the fare is taken when the ride completes.
        paymentVia: { type: String, default: '' },
        paymentStatus: { type: String, default: 'pending' }, // Slice 4 moves this; never from a client claim
        // Slice 4 (money). `payment`: how the final fare was paid { paidVia: cash|razorpay|wallet, paidAt, amountPaise, razorpayOrderId, razorpayPaymentId }.
        // `settlement`: the split recorded when the ride was settled (paise). `settledAt` is the claim that makes settlement run once.
        payment: { type: Mixed, default: null },
        settlement: { type: Mixed, default: null },
        settledAt: { type: Date, default: null },

        status: { type: String, enum: ['scheduled', 'searching', 'accepted', 'ongoing', 'completed', 'cancelled'], default: 'searching' },
        liveStatus: { type: String, enum: ['scheduled', 'searching', 'accepted', 'arriving', 'started', 'arrived', 'completed', 'cancelled'], default: 'searching' },
        statusHistory: { type: [historySchema], default: [] },
        otp: { type: String, default: '' },
        otpAttempts: { type: Number, default: 0 },
        // Parcel delivery (serviceType 'parcel'): who sends and receives, what, who pays. `otp` above is the PICKUP code (the driver
        // enters it to take the parcel); `deliveryOtp` is the DROP code the sender shares with the receiver. See parcel.js.
        parcel: {
            type: new mongoose.Schema({
                senderName: { type: String, default: '' }, senderMobile: { type: String, default: '' },
                receiverName: { type: String, default: '' }, receiverMobile: { type: String, default: '' },
                goodsTypeId: { type: ObjectId, default: null }, category: { type: String, default: '' },
                weightSlotId: { type: ObjectId, default: null }, weight: { type: String, default: '' }, extra: { type: Number, default: 0 },
                description: { type: String, default: '' }, instructions: { type: String, default: '' },
                payer: { type: String, enum: ['sender', 'receiver'], default: 'sender' },
            }, { _id: false }),
            default: undefined,
        },
        // Outstation (serviceType 'outstation'): a trip to another place, one way or there and back over several days. See outstation.js.
        outstation: {
            type: new mongoose.Schema({
                tripType: { type: String, enum: ['one_way', 'round_trip'], default: 'one_way' },
                returnAt: { type: Date, default: null },
                days: { type: Number, default: 1, min: 1 },
                passengers: { type: Number, default: 1, min: 1 },
                fromAddress: { type: String, default: '' }, toAddress: { type: String, default: '' },
            }, { _id: false }),
            default: undefined,
        },
        deliveryOtp: { type: String, default: '' },
        deliveryOtpAttempts: { type: Number, default: 0 },

        acceptedAt: { type: Date, default: null },
        arrivedAt: { type: Date, default: null },
        startedAt: { type: Date, default: null },
        destinationArrivedAt: { type: Date, default: null },
        completedAt: { type: Date, default: null },
        lastDriverLocation: { type: point },
        lastDriverLocationAt: { type: Date, default: null },

        cancelled_by: { type: String, enum: ['', 'user', 'driver', 'admin', 'system'], default: '' },
        cancellation_reason: { type: String, default: '' },
        cancellation_time: { type: Date, default: null },
        cancellation_charge: { type: Number, default: 0 },
        cancellation_status: { type: String, enum: ['', 'no_charge', 'pending'], default: '' },
        driverCancelCount: { type: Number, default: 0 },

        // Other ride types offered to the passenger when none of the chosen type can be found (see alternatives.js). Nothing changes until the passenger agrees.
        alternatives: { type: [{ vehicleTypeId: { type: ObjectId }, name: { type: String, default: '' }, icon: { type: String, default: '' }, image: { type: String, default: '' }, fare: { type: Number, default: 0 }, etaMinutes: { type: Number, default: 0 }, drivers: { type: Number, default: 0 }, _id: false }], default: [] },
        alternativesAt: { type: Date, default: null },
        alternativesCheckedAt: { type: Date, default: null },
        alternativesDismissed: { type: Boolean, default: false },
        vehicleSwitches: { type: [{ from: { type: ObjectId }, to: { type: ObjectId }, fromFare: { type: Number, default: 0 }, toFare: { type: Number, default: 0 }, at: { type: Date }, _id: false }], default: [] },

        dispatch: {
            round: { type: Number, default: 0 },
            lastRoundAt: { type: Date, default: null },
            searchStartedAt: { type: Date, default: null }, // when this search began: the radius grows with the time since (see dispatch.radiusAt)
            searchExpiresAt: { type: Date, default: null },
            mode: { type: String, default: 'one_by_one' },
            radiusKm: { type: Number, default: 0 },
        },
        feedback: { rating: { type: Number, min: 1, max: 5 }, comment: { type: String, default: '' }, at: { type: Date } },
        idempotencyKey: { type: String, default: undefined },
        activeKey: { type: String, default: undefined },
    },
    { collection: 'taxirides', timestamps: true },
);
rideSchema.index({ request_id: 1 }, { unique: true });
rideSchema.index({ userId: 1, status: 1 });
rideSchema.index({ liveStatus: 1, scheduledFor: 1 }); // the release sweep
rideSchema.index({ userId: 1, createdAt: -1 });
rideSchema.index({ driverId: 1, status: 1 });
rideSchema.index({ status: 1, createdAt: -1 });
rideSchema.index({ status: 1, settledAt: 1 }); // the settlement backlog sweep
rideSchema.index({ status: 1, 'dispatch.searchExpiresAt': 1 });
rideSchema.index({ pickupLocation: '2dsphere' });
rideSchema.index({ userId: 1, idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } });
rideSchema.index({ activeKey: 1 }, { unique: true, partialFilterExpression: { activeKey: { $type: 'string' } } });

export const TaxiRide = mongoose.models.TaxiRide || mongoose.model('TaxiRide', rideSchema);

/**
 * One request to one driver for one ride in one dispatch round. Offers are rows, not timers, so a restart loses nothing:
 * the sweep job expires them by `expiresAt` and starts the next round.
 *   status  offered | accepted | rejected | expired | closed (the ride was taken by someone else, cancelled or matched)
 */
const offerSchema = new mongoose.Schema(
    {
        rideId: { type: ObjectId, ref: 'TaxiRide', required: true },
        driverId: { type: ObjectId, ref: 'TaxiDriver', required: true },
        round: { type: Number, default: 1 },
        status: { type: String, enum: ['offered', 'accepted', 'rejected', 'expired', 'closed', 'countered'], default: 'offered' },
        offeredAt: { type: Date, required: true },
        expiresAt: { type: Date, required: true },
        respondedAt: { type: Date, default: null },
        distanceMeters: { type: Number, default: 0 },
        etaSeconds: { type: Number, default: null }, // the road time to the pickup Google gave when this driver was chosen (null = not asked / not known)
    },
    { collection: 'taxirideoffers', timestamps: true },
);
offerSchema.index({ rideId: 1, driverId: 1, round: 1 }, { unique: true });
offerSchema.index({ rideId: 1, status: 1 });
offerSchema.index({ driverId: 1, status: 1, expiresAt: 1 });
offerSchema.index({ status: 1, expiresAt: 1 });
// Offers are history once answered or lapsed (an unanswered one is expired by the sweep within seconds): they go a week after their last change.
offerSchema.index({ updatedAt: 1 }, { expireAfterSeconds: 7 * 24 * 3600 });

export const TaxiRideOffer = mongoose.models.TaxiRideOffer || mongoose.model('TaxiRideOffer', offerSchema);

/**
 * A driver's counter-offer on a ride whose passenger set a price (bidding vehicles): "I will take this ride for ₹X". The passenger picks one
 * (or none); the ride then goes to that driver at that price. One live bid per driver per ride (a new one replaces the old).
 */
const bidSchema = new mongoose.Schema(
    {
        rideId: { type: ObjectId, ref: 'TaxiRide', required: true },
        driverId: { type: ObjectId, ref: 'TaxiDriver', required: true },
        amount: { type: Number, required: true, min: 0 }, // the whole fare, in rupees, the driver asks for
        status: { type: String, enum: ['pending', 'accepted', 'rejected', 'expired', 'closed'], default: 'pending' },
        expiresAt: { type: Date, required: true },
        respondedAt: { type: Date, default: null },
        distanceMeters: { type: Number, default: 0 },
    },
    { collection: 'taxiridebids', timestamps: true },
);
bidSchema.index({ rideId: 1, driverId: 1 }, { unique: true });
bidSchema.index({ rideId: 1, status: 1 });
bidSchema.index({ updatedAt: 1 }, { expireAfterSeconds: 7 * 24 * 3600 });
export const TaxiRideBid = mongoose.models.TaxiRideBid || mongoose.model('TaxiRideBid', bidSchema);

/**
 * A cancellation fee a passenger still owes (the fee of a cancelled ride). Recorded in Slice 3; Slice 4 collects it.
 * It is added once to the passenger's NEXT completed ride (`recoveredByRideId` marks which).
 */
const dueSchema = new mongoose.Schema(
    {
        userId: { type: ObjectId, required: true },
        rideId: { type: ObjectId, required: true },
        amount: { type: Number, required: true, min: 0 },
        status: { type: String, enum: ['pending', 'recovered'], default: 'pending' },
        recoveredByRideId: { type: ObjectId, default: null },
    },
    { collection: 'taxicancellationdues', timestamps: true },
);
dueSchema.index({ rideId: 1 }, { unique: true });
dueSchema.index({ userId: 1, status: 1 });

export const TaxiCancellationDue = mongoose.models.TaxiCancellationDue || mongoose.model('TaxiCancellationDue', dueSchema);

export const LIVE_STATUSES = Object.freeze(['searching', 'accepted', 'arriving', 'started', 'arrived']);
export const ACTIVE_STATUSES = Object.freeze(['searching', 'accepted', 'ongoing']);
