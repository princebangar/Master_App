import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/** A topic a passenger or driver can pick when raising a ticket ("Payment issue", "Driver behaviour" ...). Managed by admins. */
const titleSchema = new mongoose.Schema(
    {
        title: { type: String, required: true, trim: true, maxlength: 120 },
        userType: { type: String, enum: ['user', 'driver', 'owner'], default: 'user' },
        active: { type: Boolean, default: true },
        order: { type: Number, default: 0 },
    },
    { collection: 'taxisupporttitles', timestamps: true },
);
titleSchema.index({ userType: 1, title: 1 }, { unique: true });
export const TaxiSupportTitle = mongoose.models.TaxiSupportTitle || mongoose.model('TaxiSupportTitle', titleSchema);

/**
 * A Taxi support ticket (its own collection: Food tickets live in `support_tickets` and never mix with these).
 *
 *   status    pending (nobody has it) -> assigned (an admin took it or replied) -> closed
 *   messages  the whole conversation, oldest first. `internal: true` is an admin note the owner never sees.
 *   rideId    set only when the requester was that ride's passenger or driver.
 */
const messageSchema = new mongoose.Schema(
    {
        senderRole: { type: String, enum: ['user', 'driver', 'admin'], required: true },
        senderId: { type: ObjectId, default: null },
        senderName: { type: String, default: '', trim: true, maxlength: 120 },
        message: { type: String, required: true, trim: true, maxlength: 2000 },
        internal: { type: Boolean, default: false },
        createdAt: { type: Date, default: Date.now },
    },
    { _id: true },
);

const ticketSchema = new mongoose.Schema(
    {
        ticketCode: { type: String, required: true, unique: true },
        requesterRole: { type: String, enum: ['USER', 'DRIVER'], required: true },
        requesterId: { type: ObjectId, required: true },
        userType: { type: String, enum: ['user', 'driver'], required: true },
        requesterName: { type: String, default: '', trim: true, maxlength: 120 },
        requesterPhone: { type: String, default: '', trim: true, maxlength: 30 },
        titleId: { type: ObjectId, default: null },
        title: { type: String, required: true, trim: true, maxlength: 160 },
        rideId: { type: ObjectId, default: null },
        status: { type: String, enum: ['pending', 'assigned', 'closed'], default: 'pending', index: true },
        assignedTo: { type: ObjectId, default: null },
        assignedName: { type: String, default: '', trim: true, maxlength: 120 },
        messages: { type: [messageSchema], default: [] },
        fingerprint: { type: String, default: '' },
        slot: { type: Number, default: 0 },
        lastMessageAt: { type: Date, default: Date.now },
        closedAt: { type: Date, default: null },
    },
    { collection: 'taxisupporttickets', timestamps: true },
);
ticketSchema.index({ requesterRole: 1, requesterId: 1, createdAt: -1 });
// A double tap (even a simultaneous one) within the same 10-minute slot is one ticket.
ticketSchema.index({ requesterRole: 1, requesterId: 1, fingerprint: 1, slot: 1 }, { unique: true });
ticketSchema.index({ status: 1, userType: 1, createdAt: -1 });
export const TaxiSupportTicket = mongoose.models.TaxiSupportTicket || mongoose.model('TaxiSupportTicket', ticketSchema);
