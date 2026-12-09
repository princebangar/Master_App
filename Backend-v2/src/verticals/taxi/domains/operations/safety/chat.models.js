import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Support chat: one conversation per passenger / driver with the support team (the admins who hold `taxi_support`).
 * The conversation key is `<role>:support:<personId>`; the middle part is always the word "support" because the inbox is shared.
 * `readAt` is set when the OTHER side read it (for a person's message: an admin read it; for an admin's message: the person did).
 */
const supportMessageSchema = new mongoose.Schema(
    {
        conversationKey: { type: String, required: true },
        peerRole: { type: String, enum: ['user', 'driver'], required: true },
        peerId: { type: ObjectId, required: true },
        senderRole: { type: String, enum: ['user', 'driver', 'admin'], required: true },
        senderId: { type: ObjectId, required: true },
        senderName: { type: String, default: '', trim: true, maxlength: 120 },
        message: { type: String, required: true, trim: true, maxlength: 1000 },
        readAt: { type: Date, default: null },
    },
    { collection: 'taxisupportchatmessages', timestamps: { createdAt: true, updatedAt: false } },
);
supportMessageSchema.index({ conversationKey: 1, createdAt: 1 });
supportMessageSchema.index({ peerRole: 1, peerId: 1, createdAt: -1 });
supportMessageSchema.index({ conversationKey: 1, senderRole: 1, readAt: 1 });
export const TaxiSupportChatMessage = mongoose.models.TaxiSupportChatMessage || mongoose.model('TaxiSupportChatMessage', supportMessageSchema);

/** A message between the passenger and the driver of ONE ride, kept while the ride is live and read back on reconnect (bounded). */
const rideMessageSchema = new mongoose.Schema(
    {
        rideId: { type: ObjectId, required: true },
        senderRole: { type: String, enum: ['user', 'driver'], required: true },
        senderId: { type: ObjectId, required: true },
        // the ride's driver when this was said: a driver who takes the ride over later must not read it
        driverId: { type: ObjectId, default: null },
        message: { type: String, required: true, trim: true, maxlength: 500 },
        // set when the OTHER person read it; the sender's own app uses it to show "seen"
        readAt: { type: Date, default: null },
        // the sending app's own id for this message: a retry of the same tap is stored once
        clientId: { type: String, default: '', maxlength: 64 },
    },
    { collection: 'taxiridemessages', timestamps: { createdAt: true, updatedAt: false } },
);
rideMessageSchema.index({ rideId: 1, createdAt: 1 });
rideMessageSchema.index({ rideId: 1, senderId: 1, clientId: 1 }, { unique: true, partialFilterExpression: { clientId: { $gt: '' } } });
rideMessageSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 }); // ride chat is not an archive: 30 days
export const TaxiRideMessage = mongoose.models.TaxiRideMessage || mongoose.model('TaxiRideMessage', rideMessageSchema);
