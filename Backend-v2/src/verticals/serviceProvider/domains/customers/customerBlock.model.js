import mongoose from 'mongoose';

/**
 * A customer the admin has stopped from booking HOME SERVICES (collection `sv_customer_blocks`). One row per blocked
 * customer; unblocking deletes it. It does not touch the customer's account, Food, Rides or anything else: the same
 * person can still order food. A blocked customer can still see their bookings and raise a support ticket.
 */
const schema = new mongoose.Schema(
    {
        customerId: { type: mongoose.Schema.Types.ObjectId, required: true },
        reason: { type: String, required: true, trim: true, maxlength: 300 },
        by: { type: String, default: '' }, // admin id
        at: { type: Date, required: true },
    },
    { collection: 'sv_customer_blocks', timestamps: false },
);
schema.index({ customerId: 1 }, { unique: true });

export const SVCustomerBlock = mongoose.models.SVCustomerBlock || mongoose.model('SVCustomerBlock', schema);

export const isBlocked = async (customerId) => Boolean(await SVCustomerBlock.exists({ customerId: new mongoose.Types.ObjectId(String(customerId)) }));
