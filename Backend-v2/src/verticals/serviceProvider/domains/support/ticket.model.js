import mongoose from 'mongoose';

/**
 * Home-services support tickets (collection `sv_tickets`), kept apart from the Food inbox (`support_tickets`) so a services
 * complaint is never answered by the food team and the two counts never mix.
 *
 * A ticket belongs to ONE person: a customer or a worker (`raisedBy.type` + `raisedBy.id`). Every read by that person is
 * filtered by their token's id, so another person's ticket id answers 404. It may point at one of their own bookings.
 * The conversation is `messages`: the person, then the admin, back and forth, until the admin closes it.
 * A refund request is a ticket with category `refund`.
 */
export const MAX_ATTACHMENTS = 3;
export const TICKET_STATUS = Object.freeze(['open', 'in_progress', 'closed']);
export const TICKET_PRIORITY = Object.freeze(['low', 'medium', 'high', 'urgent']);
export const TICKET_CATEGORY = Object.freeze(['booking', 'payment', 'refund', 'worker', 'customer', 'app', 'other']);

const ObjectId = mongoose.Schema.Types.ObjectId;

const messageSchema = new mongoose.Schema(
    {
        by: { type: String, enum: ['customer', 'worker', 'admin'], required: true },
        name: { type: String, default: '' },
        text: { type: String, default: '', trim: true, maxlength: 2000 }, // may be empty when the message is only a photo
        attachments: { type: [String], default: [] }, // image urls (uploaded through /uploads/image), at most MAX_ATTACHMENTS
        at: { type: Date, required: true },
    },
    { _id: true },
);

const ticketSchema = new mongoose.Schema(
    {
        number: { type: String, required: true },
        raisedBy: {
            type: { type: String, enum: ['customer', 'worker'], required: true },
            id: { type: ObjectId, required: true },
            name: { type: String, default: '' },
            phone: { type: String, default: '' },
        },
        category: { type: String, enum: TICKET_CATEGORY, default: 'other', index: true },
        subject: { type: String, required: true, trim: true, maxlength: 150 },
        bookingId: { type: ObjectId, default: null },
        bookingNumber: { type: String, default: '' },
        priority: { type: String, enum: TICKET_PRIORITY, default: 'medium' },
        status: { type: String, enum: TICKET_STATUS, default: 'open', index: true },
        messages: { type: [messageSchema], default: [] },
        // who spoke last: the inbox shows tickets waiting for the admin's answer
        lastBy: { type: String, enum: ['customer', 'worker', 'admin'], required: true },
        lastAt: { type: Date, required: true },
        closedAt: { type: Date, default: null },
        // the admin who looks after this ticket (null = nobody yet); set by any admin who can write support
        assignedTo: { type: { id: { type: ObjectId, required: true }, name: { type: String, default: '' }, at: { type: Date, required: true } }, default: null, _id: false },
        // subject + first message, and the 10-minute slot it was sent in: a double tap (even a simultaneous one) makes one ticket
        fingerprint: { type: String, required: true },
        slot: { type: Number, required: true },
    },
    { collection: 'sv_tickets', timestamps: true },
);
ticketSchema.index({ number: 1 }, { unique: true });
ticketSchema.index({ 'raisedBy.type': 1, 'raisedBy.id': 1, createdAt: -1 });
ticketSchema.index({ 'raisedBy.type': 1, 'raisedBy.id': 1, fingerprint: 1, slot: 1 }, { unique: true });
ticketSchema.index({ status: 1, lastAt: -1 });
ticketSchema.index({ 'assignedTo.id': 1, status: 1, lastAt: -1 });

export const SVTicket = mongoose.models.SVTicket || mongoose.model('SVTicket', ticketSchema);
