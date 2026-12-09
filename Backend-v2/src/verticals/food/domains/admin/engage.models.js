import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/** A message or rating sent from the public "contact us" / feedback form (collection `food_contact_messages`). */
const contactSchema = new mongoose.Schema(
    {
        name: { type: String, trim: true, default: '', maxlength: 120 },
        email: { type: String, trim: true, default: '', maxlength: 254 },
        phone: { type: String, trim: true, default: '', maxlength: 20 },
        message: { type: String, trim: true, required: true, maxlength: 4000 },
        rating: { type: Number, min: 1, max: 5, default: null },
        status: { type: String, enum: ['new', 'read', 'resolved'], default: 'new', index: true },
        ip: { type: String, default: '' },
    },
    { collection: 'food_contact_messages', timestamps: true },
);
contactSchema.index({ createdAt: -1 });
export const ContactMessage = mongoose.models.ContactMessage || mongoose.model('ContactMessage', contactSchema);

/**
 * How an app user rated the app itself (not an order), with an optional comment (collection `food_feedback_experiences`).
 * `module` says which app it came from; rating is 1-5 (the admin report shows it on a 1-10 scale).
 */
const feedbackExperienceSchema = new mongoose.Schema(
    {
        userId: { type: ObjectId, required: true, index: true },
        userModel: { type: String, default: 'Customer' }, // older rows say FoodUser; the module decides who the user is
        restaurantId: { type: ObjectId, ref: 'FoodRestaurant', index: true },
        rating: { type: Number, required: true, min: 1, max: 5 },
        comment: { type: String, trim: true, default: '', maxlength: 2000 },
        // What the partner was rating ("Order Processing", "Payout & Settlement"...): a short label the partner app sends, empty for the other apps.
        category: { type: String, trim: true, default: '', maxlength: 60 },
        module: { type: String, enum: ['user', 'restaurant', 'delivery'], required: true, index: true },
    },
    { collection: 'food_feedback_experiences', timestamps: true },
);
feedbackExperienceSchema.index({ module: 1, createdAt: -1 });
export const FeedbackExperience = mongoose.models.FeedbackExperience || mongoose.model('FeedbackExperience', feedbackExperienceSchema);

/** An emergency / safety report raised from an app, triaged by an admin (collection `food_safety_reports`). */
const safetySchema = new mongoose.Schema(
    {
        reporterType: { type: String, enum: ['USER', 'RESTAURANT', 'DELIVERY_PARTNER'], required: true },
        reporterId: { type: ObjectId, required: true },
        orderRef: { type: String, trim: true, default: '', maxlength: 60 },
        category: { type: String, trim: true, default: 'other', maxlength: 40 },
        description: { type: String, trim: true, default: '', maxlength: 4000 },
        location: { type: { type: String, enum: ['Point'] }, coordinates: { type: [Number], default: undefined } },
        status: { type: String, enum: ['open', 'in_progress', 'resolved'], default: 'open', index: true },
        priority: { type: String, enum: ['low', 'medium', 'high', 'critical'], default: 'medium', index: true },
    },
    { collection: 'food_safety_reports', timestamps: true },
);
safetySchema.index({ createdAt: -1 });
export const SafetyReport = mongoose.models.SafetyReport || mongoose.model('SafetyReport', safetySchema);

/** A push/in-app announcement an admin sent (collection `food_broadcasts`). Recipients get a row in `notifications`. */
const broadcastSchema = new mongoose.Schema(
    {
        title: { type: String, required: true, trim: true, maxlength: 200 },
        message: { type: String, required: true, trim: true, maxlength: 2000 },
        targetType: { type: String, enum: ['ALL', 'CUSTOMERS', 'RESTAURANTS', 'DELIVERY', 'CUSTOM'], required: true },
        targets: { type: [new mongoose.Schema({ ownerType: String, ownerId: ObjectId, label: String, subLabel: String }, { _id: false })], default: [] },
        recipientCount: { type: Number, default: 0 },
        createdBy: { type: ObjectId, default: null },
        createdByName: { type: String, default: '' },
        deletedAt: { type: Date, default: null },
    },
    { collection: 'food_broadcasts', timestamps: true },
);
broadcastSchema.index({ createdAt: -1 });
export const Broadcast = mongoose.models.Broadcast || mongoose.model('Broadcast', broadcastSchema);

/** A dining category such as "Fine dining" or "Cafe" (collection `food_dining_categories`). */
const diningCategorySchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true, maxlength: 80 },
        nameKey: { type: String, required: true, unique: true },
        imageUrl: { type: String, trim: true, default: '', maxlength: 500 },
        sortOrder: { type: Number, default: 0 },
        isActive: { type: Boolean, default: true },
    },
    { collection: 'food_dining_categories', timestamps: true },
);
export const DiningCategory = mongoose.models.DiningCategory || mongoose.model('DiningCategory', diningCategorySchema);
