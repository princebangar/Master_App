import mongoose from 'mongoose';

/**
 * Every change to a stock count (collection `qc_stock_movements`): a sale, a cancel, a return, a store's or admin's edit. It answers
 * "where did my 20 units go" without anyone reading order logs. Written after the count itself has changed, so a failed write here
 * never blocks an order.
 */
const schema = new mongoose.Schema(
    {
        restaurantId: { type: mongoose.Schema.Types.ObjectId, ref: 'QCSeller', index: true },
        itemId: { type: mongoose.Schema.Types.ObjectId, ref: 'QCItem', required: true },
        variantId: { type: String, default: '' },
        itemName: { type: String, default: '' },
        variantName: { type: String, default: '' },
        delta: { type: Number, required: true },
        after: { type: Number, default: null },
        reason: { type: String, enum: ['sale', 'cancel', 'return', 'manual', 'bulk', 'import', 'tracking'], required: true },
        orderId: { type: mongoose.Schema.Types.ObjectId, default: null },
        note: { type: String, default: '' },
        actor: { role: { type: String, default: 'system' }, id: { type: String, default: '' }, name: { type: String, default: '' } },
    },
    { collection: 'qc_stock_movements', timestamps: { createdAt: true, updatedAt: false } },
);
schema.index({ itemId: 1, variantId: 1, createdAt: -1 });
schema.index({ restaurantId: 1, createdAt: -1 });

export const QCStockMovement = mongoose.models.QCStockMovement || mongoose.model('QCStockMovement', schema);
