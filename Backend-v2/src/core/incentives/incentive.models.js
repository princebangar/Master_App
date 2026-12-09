import mongoose from 'mongoose';

/**
 * Order-count incentive ladders for riders and drivers (collections `driver_incentive_rules` and
 * `driver_incentive_credits`, the same ones and the same fields the old backend used).
 *
 * A rule is a ladder of tiers ("1-5 orders -> Rs 100, 5-10 -> Rs 150") for one segment, optionally one zone, counted per
 * IST day or IST week, optionally only between two dates. Editing inserts a new active version and turns the previous one
 * off, so history is kept and a reader never sees a half-written rule.
 *
 * A credit row is one tier paid to one rider for one period. Its unique index is the record of "already paid"; the money
 * itself moves through a keyed wallet credit, so a retry can never pay twice either.
 */
const tierSchema = new mongoose.Schema({
    fromOrders: { type: Number, required: true, min: 1 },
    toOrders: { type: Number, required: true, min: 1 },
    rewardAmount: { type: Number, required: true, min: 0 }, // rupees, as the panel enters it
});

export const SEGMENTS = ['foodAndQuick', 'taxiAndPorter', 'heavyParcel'];

const ruleSchema = new mongoose.Schema(
    {
        segment: { type: String, enum: SEGMENTS, required: true, index: true },
        zoneId: { type: mongoose.Schema.Types.ObjectId, default: null, index: true }, // null = the default ladder
        zoneName: { type: String, trim: true, default: '' },
        vehicleTypeId: { type: mongoose.Schema.Types.ObjectId, default: null, index: true }, // taxi / heavy parcel only
        vehicleTypeName: { type: String, trim: true, default: '' },
        title: { type: String, trim: true, default: '' },
        tiers: { type: [tierSchema], required: true, validate: { validator: (a) => Array.isArray(a) && a.length > 0, message: 'At least one tier is required' } },
        windowType: { type: String, enum: ['daily', 'weekly'], default: 'daily' },
        startsAt: { type: Date, default: null },
        endsAt: { type: Date, default: null },
        isActive: { type: Boolean, default: true, index: true },
        createdByAdminId: { type: mongoose.Schema.Types.ObjectId, default: null },
    },
    { collection: 'driver_incentive_rules', timestamps: true },
);
ruleSchema.index({ segment: 1, zoneId: 1, isActive: 1, createdAt: -1 });

const creditSchema = new mongoose.Schema(
    {
        driverKey: { type: String, required: true, index: true }, // `foodPartner:<id>` for a food rider
        ruleId: { type: mongoose.Schema.Types.ObjectId, required: true },
        tierId: { type: mongoose.Schema.Types.ObjectId, required: true },
        segment: { type: String, enum: SEGMENTS, required: true },
        periodKey: { type: String, required: true }, // 2026-10-29 (day) or W2026-10-27 (week of that Monday)
        completedOrders: { type: Number, required: true },
        rewardAmount: { type: Number, required: true },
        creditedVia: { type: String, enum: ['taxi_driver_wallet', 'delivery_bonus_transaction', 'delivery_wallet'], required: true },
    },
    { collection: 'driver_incentive_credits', timestamps: true },
);
creditSchema.index({ driverKey: 1, tierId: 1, periodKey: 1 }, { unique: true });
creditSchema.index({ driverKey: 1, ruleId: 1, periodKey: 1 });

export const DriverIncentiveRule = mongoose.models.DriverIncentiveRule || mongoose.model('DriverIncentiveRule', ruleSchema);
export const DriverIncentiveCredit = mongoose.models.DriverIncentiveCredit || mongoose.model('DriverIncentiveCredit', creditSchema);
