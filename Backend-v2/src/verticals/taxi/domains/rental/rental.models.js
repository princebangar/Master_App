import mongoose from 'mongoose';

/**
 * Self-drive rental. Model names and collections are the old backend's (taxiservicestores, taxirentalvehicletypes, taxirentalpackagetypes,
 * taxirentalbookingrequests, taxirentalquoterequests), so data already there keeps working.
 *
 *   Service store          where a vehicle is collected and returned, with the people who work there (staff sign in to the delivery app by phone)
 *   Rental vehicle type    what a customer can rent: photos, seats, packages with prices, the advance and the cancellation terms
 *   Package type           the admin's list of package names (cosmetic)
 *   Booking                one customer's rental, from the request to the vehicle coming back
 *   Quote request          a customer who wants a price for something that is not on the list
 */
const { ObjectId } = mongoose.Schema.Types;
const text = (def = '') => ({ type: String, default: def, trim: true });
const num = (def = 0, min = 0) => ({ type: Number, default: def, min });

const staffSchema = new mongoose.Schema({
    name: text(), phone: text(), active: { type: Boolean, default: true },
}, { _id: true, timestamps: false });

const serviceStoreSchema = new mongoose.Schema({
    name: { type: String, required: true, trim: true },
    zone_id: { type: ObjectId, ref: 'TaxiZone', default: null },
    service_location_id: { type: ObjectId, ref: 'TaxiServiceLocation', default: null },
    address: text(), owner_name: text(), owner_phone: text(),
    latitude: { type: Number, default: null }, longitude: { type: Number, default: null },
    location: { type: { type: String, enum: ['Point'], default: 'Point' }, coordinates: { type: [Number], default: undefined } },
    // How far from the store a rented vehicle may go before the admin sees it as outside (metres).
    geofenceRadiusMeters: { type: Number, default: 25_000, min: 100 },
    staff: { type: [staffSchema], default: [] },
    status: { type: String, enum: ['active', 'inactive'], default: 'active' },
    active: { type: Boolean, default: true },
}, { timestamps: true });
serviceStoreSchema.index({ location: '2dsphere' }, { sparse: true });
serviceStoreSchema.index({ 'staff.phone': 1 });
serviceStoreSchema.index({ status: 1, service_location_id: 1 });

const packageSchema = new mongoose.Schema({
    id: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    durationHours: { type: Number, required: true, min: 1 },
    price: { type: Number, required: true, min: 0 },
    includedKm: num(), extraHourPrice: num(), extraKmPrice: num(),
    active: { type: Boolean, default: true },
}, { _id: false });

const rentalVehicleSchema = new mongoose.Schema({
    transport_type: text('rental'),
    name: { type: String, required: true, trim: true },
    short_description: text(), description: text(),
    vehicleCategory: text('Car'),
    image: text(), coverImage: text(), galleryImages: { type: [String], default: [] }, map_icon: text(),
    capacity: { type: Number, default: 4, min: 1 }, luggageCapacity: num(),
    // The seat layout the admin picked (kept as the admin page sends it; the apps only use `capacity`).
    blueprint: { type: mongoose.Schema.Types.Mixed, default: null },
    amenities: { type: [String], default: [] },
    serviceStoreIds: { type: [ObjectId], ref: 'TaxiServiceStore', default: [] },
    pricing: { type: [packageSchema], default: [] },
    advancePayment: {
        enabled: { type: Boolean, default: false },
        paymentMode: { type: String, enum: ['full', 'percentage', 'fixed'], default: 'percentage' },
        amount: { type: Number, default: 20, min: 0 },
        label: text('Advance booking payment'), notes: text(),
    },
    // Cancelling before pickup: free when this many hours ahead, otherwise this percent of the advance is kept.
    cancellationPolicy: { freeBeforeHours: { type: Number, default: 24, min: 0 }, feePercent: { type: Number, default: 20, min: 0, max: 100 } },
    status: { type: String, enum: ['active', 'inactive'], default: 'active' },
    active: { type: Boolean, default: true },
}, { timestamps: true });
rentalVehicleSchema.index({ status: 1, active: 1 });

const packageTypeSchema = new mongoose.Schema({
    transport_type: text('taxi'), name: { type: String, required: true, trim: true }, short_description: text(), description: text(),
    status: { type: String, enum: ['active', 'inactive'], default: 'active' }, active: { type: Boolean, default: true },
}, { timestamps: true });
packageTypeSchema.index({ name: 1, transport_type: 1 });

const photoSchema = new mongoose.Schema({ key: text(), url: text(), at: { type: Date, default: Date.now } }, { _id: false });
const inspectionSchema = new mongoose.Schema({
    at: { type: Date, default: null }, byName: text(), byPhone: text(),
    meterReading: { type: Number, default: null }, fuelLevel: text(), notes: text(),
    photos: { type: [photoSchema], default: [] },
}, { _id: false });
const kycDoc = { imageKey: text(), imageUrl: text(), fileName: text(), uploadedAt: { type: Date, default: null } };
const historySchema = new mongoose.Schema({ from: text(), to: text(), at: { type: Date, default: Date.now }, byRole: text(), byName: text(), note: text() }, { _id: false });

const bookingSchema = new mongoose.Schema({
    userId: { type: ObjectId, ref: 'Customer', required: true, index: true },
    bookingReference: { type: String, required: true, trim: true },
    vehicleTypeId: { type: ObjectId, ref: 'TaxiRentalVehicleType', required: true },
    vehicleName: text(), vehicleCategory: text(), vehicleImage: text(),
    serviceStoreId: { type: ObjectId, ref: 'TaxiServiceStore', required: true },
    // Frozen at booking: a later edit of the store or the package never changes this rental.
    serviceLocation: { locationId: text(), name: text(), address: text(), city: text(), latitude: { type: Number, default: null }, longitude: { type: Number, default: null }, distanceKm: { type: Number, default: null } },
    serviceCenterIds: { type: [ObjectId], default: [] },
    selectedPackage: { packageId: text(), label: text(), durationHours: num(), price: num(), includedKm: num(), extraHourPrice: num(), extraKmPrice: num() },
    pickupDateTime: { type: Date, required: true }, returnDateTime: { type: Date, required: true }, requestedHours: num(),
    totalCost: num(), payableNow: num(), advancePaymentLabel: text(),
    paymentStatus: { type: String, enum: ['pending', 'paid', 'not_required', 'failed', 'refunded', 'partly_refunded'], default: 'pending' },
    paymentMethod: text(), paymentMethodLabel: text(),
    payment: { provider: text(), status: text(), amount: num(), currency: text('INR'), orderId: text(), paymentId: text(), signature: text(), paidAt: { type: Date, default: null } },
    advancePaid: num(), refundedAmount: num(), cancellationFee: num(),
    contactName: text(), contactPhone: text(), contactEmail: text(),
    kycCompleted: { type: Boolean, default: false },
    kycDocuments: { drivingLicense: kycDoc, aadhaarCard: kycDoc },
    assignedVehicle: { vehicleId: { type: ObjectId, default: null }, name: text(), vehicleCategory: text(), image: text(), registration: text() },
    status: { type: String, enum: ['pending', 'confirmed', 'assigned', 'end_requested', 'completed', 'cancelled'], default: 'pending', index: true },
    adminNote: text(), cancelReason: text(), cancelledAt: { type: Date, default: null }, cancelledBy: text(),
    confirmedAt: { type: Date, default: null }, assignedAt: { type: Date, default: null },
    handover: { type: inspectionSchema, default: () => ({}) },
    returnInspection: { type: inspectionSchema, default: () => ({}) },
    completionRequestedAt: { type: Date, default: null }, completedAt: { type: Date, default: null },
    finalCharge: num(), finalElapsedMinutes: num(),
    finalBreakdown: { type: new mongoose.Schema({ base: num(), extraHours: num(), extraHourCharge: num(), kmDriven: { type: Number, default: null }, extraKm: num(), extraKmCharge: num(), elapsedMinutes: num() }, { _id: false }), default: undefined },
    amountDue: num(), // what the customer still owes the store after the advance
    collected: { amount: num(), method: text(), at: { type: Date, default: null }, byName: text() },
    reviewedAt: { type: Date, default: null }, reviewedBy: { type: ObjectId, default: null },
    rentalTracking: {
        trackingStatus: { type: String, enum: ['inactive', 'active', 'location_off', 'tracking_stopped'], default: 'inactive' },
        zoneStatus: { type: String, enum: ['inside', 'outside', 'unknown'], default: 'unknown' },
        currentLocation: { type: { type: String, enum: ['Point'], default: 'Point' }, coordinates: { type: [Number], default: undefined } },
        lastLocationAt: { type: Date, default: null }, heading: { type: Number, default: null }, speed: { type: Number, default: null },
        alerts: { type: [new mongoose.Schema({ code: text(), message: text(), at: { type: Date, default: Date.now }, resolvedAt: { type: Date, default: null } }, { _id: false })], default: [] },
    },
    statusHistory: { type: [historySchema], default: [] },
    idempotencyKey: text(),
}, { timestamps: true });
bookingSchema.index({ userId: 1, bookingReference: 1 }, { unique: true });
bookingSchema.index({ serviceStoreId: 1, status: 1, pickupDateTime: 1 });
bookingSchema.index({ userId: 1, idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $gt: '' } } });

const quoteSchema = new mongoose.Schema({
    userId: { type: ObjectId, ref: 'Customer', default: null }, vehicleTypeId: { type: ObjectId, ref: 'TaxiRentalVehicleType', default: null },
    vehicleName: text(), vehicleCategory: text(), contactName: text(), contactPhone: text(), contactEmail: text(),
    requestedHours: num(), pickupDateTime: { type: Date, default: null }, returnDateTime: { type: Date, default: null },
    seatsNeeded: num(1), luggageNeeded: num(), specialRequirements: text(),
    status: { type: String, enum: ['pending', 'reviewing', 'quoted', 'rejected', 'closed'], default: 'pending' },
    adminQuotedAmount: num(), adminNote: text(), reviewedAt: { type: Date, default: null }, reviewedBy: { type: ObjectId, default: null },
}, { timestamps: true });

export const TaxiServiceStore = mongoose.models.TaxiServiceStore || mongoose.model('TaxiServiceStore', serviceStoreSchema);
export const TaxiRentalVehicleType = mongoose.models.TaxiRentalVehicleType || mongoose.model('TaxiRentalVehicleType', rentalVehicleSchema);
export const TaxiRentalPackageType = mongoose.models.TaxiRentalPackageType || mongoose.model('TaxiRentalPackageType', packageTypeSchema);
export const TaxiRentalBooking = mongoose.models.TaxiRentalBookingRequest || mongoose.model('TaxiRentalBookingRequest', bookingSchema);
export const TaxiRentalQuote = mongoose.models.TaxiRentalQuoteRequest || mongoose.model('TaxiRentalQuoteRequest', quoteSchema);
