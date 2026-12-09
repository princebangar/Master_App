import mongoose from 'mongoose';

/**
 * A checkout chip option ("Don't ring bell", "Leave at door") the admin manages and the customer app lists on the cart
 * screen (collection `food_delivery_instructions`).
 *
 * The customer picks text off this list and the order stores the picked strings themselves (order.deliveryInstructions),
 * not a reference to these rows, so renaming or removing an option never rewrites an order already placed with it.
 */
const instructionSchema = new mongoose.Schema(
    {
        label: { type: String, required: true, trim: true },
        isActive: { type: Boolean, default: true },
        sortOrder: { type: Number, default: 0 },
    },
    { collection: 'food_delivery_instructions', timestamps: true },
);

export const FoodDeliveryInstruction = mongoose.models.FoodDeliveryInstruction || mongoose.model('FoodDeliveryInstruction', instructionSchema);

export const instructionView = (doc) => ({ id: String(doc._id), label: doc.label, isActive: doc.isActive !== false, sortOrder: doc.sortOrder || 0 });
