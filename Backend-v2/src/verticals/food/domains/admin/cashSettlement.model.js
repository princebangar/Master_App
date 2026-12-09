import mongoose from 'mongoose';

/**
 * A rider handing in the cash they collected on cash-on-delivery orders (collection `payment_food_cash_settlements`).
 * The amount is whole paise; recording one lowers the rider's `cashInHand` and posts a balanced ledger entry.
 */
const schema = new mongoose.Schema(
    {
        deliveryPartnerId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodDeliveryPartner', required: true, index: true },
        amountPaise: { type: Number, required: true, min: 1, validate: { validator: Number.isSafeInteger, message: 'amountPaise must be an integer' } },
        method: { type: String, enum: ['cash', 'upi', 'bank'], default: 'cash' },
        reference: { type: String, trim: true, default: '', maxlength: 120 },
        recordedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    },
    { collection: 'payment_food_cash_settlements', timestamps: true },
);
schema.index({ createdAt: -1 });

export const FoodCashSettlement = mongoose.models.FoodCashSettlement || mongoose.model('FoodCashSettlement', schema);
