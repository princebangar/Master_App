import mongoose from 'mongoose';

/**
 * Food chat: same collections and field names as the old backend (food_chat_messages, food_chat_conversations),
 * so threads written by the live apps keep listing.
 *
 * A "party token" names a participant: USER:<id> | RESTAURANT:<id> | DELIVERY_PARTNER:<id> | ADMIN.
 * ADMIN carries no id: it is a shared support inbox; senderId still records the real admin.
 */
const ROLE_ENUM = ['USER', 'RESTAURANT', 'DELIVERY_PARTNER', 'ADMIN'];

const messageSchema = new mongoose.Schema({
    conversationId: { type: String, required: true, index: true },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodOrder', default: null, index: true },
    senderRole: { type: String, enum: ROLE_ENUM, required: true },
    senderId: { type: mongoose.Schema.Types.ObjectId, required: true },
    senderToken: { type: String, required: true },
    recipientRole: { type: String, enum: ROLE_ENUM, required: true },
    recipientId: { type: mongoose.Schema.Types.ObjectId, default: null },
    recipientToken: { type: String, required: true },
    participants: { type: [String], required: true },
    text: { type: String, required: true, trim: true, maxlength: 2000 },
    readAt: { type: Date, default: null },
    // the sender's own id for one tap: a retry with the same id returns the stored message instead of making a second one
    clientId: { type: String, default: null, maxlength: 64 },
}, { collection: 'food_chat_messages', timestamps: true });
messageSchema.index({ conversationId: 1, createdAt: -1 });
messageSchema.index({ participants: 1, createdAt: -1 });
messageSchema.index({ recipientToken: 1, readAt: 1 });
messageSchema.index({ senderToken: 1, clientId: 1 }, { unique: true, partialFilterExpression: { clientId: { $type: 'string' } } });

const conversationSchema = new mongoose.Schema({
    conversationId: { type: String, required: true, unique: true },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodOrder', default: null, index: true },
    title: { type: String, trim: true, default: '', maxlength: 200 },
    status: { type: String, enum: ['open', 'in_progress', 'closed'], default: 'open', index: true },
    closedAt: { type: Date, default: null },
    peerToken: { type: String, required: true },
    openedByToken: { type: String, required: true },
    participants: { type: [String], required: true },
}, { collection: 'food_chat_conversations', timestamps: true });
conversationSchema.index({ orderId: 1, createdAt: -1 });
conversationSchema.index({ participants: 1, createdAt: -1 });

export const FoodChatMessage = mongoose.models.FoodChatMessage || mongoose.model('FoodChatMessage', messageSchema, 'food_chat_messages');
export const FoodChatConversation = mongoose.models.FoodChatConversation || mongoose.model('FoodChatConversation', conversationSchema, 'food_chat_conversations');
