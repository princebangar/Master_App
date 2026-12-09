import mongoose from 'mongoose';

/**
 * Models of Slice 5C (promos, referrals, banners, admin notifications). Model names and collections are the OLD backend's
 * (`TaxiPromoCode`, `TaxiPromoRedemption`, `TaxiPromoUserCounter`, `TaxiBanner`, `TaxiNotification`), so existing data keeps
 * working; the new fields are optional with defaults that mean what the old documents already meant.
 */
const { ObjectId, Mixed } = mongoose.Schema.Types;

// ----------------------------------------------------------------------------------------------------- promo codes
const promoSchema = new mongoose.Schema(
    {
        code: { type: String, required: true, trim: true, uppercase: true },
        service_location_id: { type: ObjectId, ref: 'TaxiServiceLocation', default: null }, // first of service_location_ids (the old single field)
        service_location_ids: { type: [ObjectId], default: [] }, // empty = every service location
        service_location_name: { type: String, default: '', trim: true },
        service_location_names: { type: [String], default: [] },
        zone_ids: { type: [ObjectId], default: [] }, // empty = every zone
        vehicle_type_ids: { type: [ObjectId], default: [] }, // empty = every vehicle
        payment_methods: { type: [String], default: [] }, // 'cash' | 'online'; empty = both
        transport_type: { type: String, default: 'all', trim: true },
        audience_type: { type: String, enum: ['all', 'specific_user', 'new_users'], default: 'all' }, // new_users = first ride only
        user_specific: { type: Boolean, default: false },
        user_id: { type: String, default: '', trim: true },
        user_name: { type: String, default: '', trim: true },
        discount_type: { type: String, enum: ['percentage', 'flat'], default: 'percentage' }, // old documents have only discount_percentage
        discount_percentage: { type: Number, default: 0, min: 0, max: 100 },
        discount_amount: { type: Number, default: 0, min: 0 }, // flat rupees
        minimum_trip_amount: { type: Number, default: 0, min: 0 },
        maximum_discount_amount: { type: Number, default: 0, min: 0 }, // 0 = no cap
        cumulative_max_discount_amount: { type: Number, default: 0, min: 0 }, // per passenger, over all their rides; 0 = none
        from_date: { type: Date, required: true },
        to_date: { type: Date, required: true },
        uses_per_user: { type: Number, default: 1, min: 0 },
        max_uses_total: { type: Number, default: 0, min: 0 }, // 0 = unlimited
        usage_count: { type: Number, default: 0, min: 0 }, // reserved + applied uses
        active: { type: Boolean, default: true },
    },
    { timestamps: true },
);
promoSchema.index({ code: 1 }, { unique: true });
promoSchema.index({ active: 1, from_date: 1, to_date: 1 });
promoSchema.index({ service_location_ids: 1, active: 1 });
export const PromoCode = mongoose.models.TaxiPromoCode || mongoose.model('TaxiPromoCode', promoSchema);

/**
 * One use of a code by one ride. `reserved` at booking (the use is counted then, so two bookings cannot take the last one),
 * `applied` once the ride completed (also what the old backend wrote at booking), `cancelled` when the ride never completed.
 */
const redemptionSchema = new mongoose.Schema(
    {
        promo_id: { type: ObjectId, ref: 'TaxiPromoCode', required: true },
        code: { type: String, required: true, trim: true, uppercase: true },
        user_id: { type: ObjectId, required: true },
        ride_id: { type: ObjectId, required: true },
        service_location_id: { type: ObjectId, default: null },
        transport_type: { type: String, default: 'taxi' },
        fare_before_discount: { type: Number, required: true, min: 0 },
        discount_amount: { type: Number, required: true, min: 0 },
        fare_after_discount: { type: Number, required: true, min: 0 },
        discount_percentage_snapshot: { type: Number, default: 0 },
        maximum_discount_amount_snapshot: { type: Number, default: 0 },
        cumulative_max_discount_amount_snapshot: { type: Number, default: 0 },
        uses_per_user_snapshot: { type: Number, default: 1 },
        max_uses_total_snapshot: { type: Number, default: 0 },
        status: { type: String, enum: ['reserved', 'applied', 'cancelled', 'refunded'], default: 'reserved' },
        idempotency_key: { type: String, default: '', trim: true },
    },
    { timestamps: true },
);
redemptionSchema.index({ promo_id: 1, ride_id: 1 }, { unique: true });
redemptionSchema.index({ ride_id: 1 });
redemptionSchema.index({ status: 1, createdAt: 1 });
redemptionSchema.index({ promo_id: 1, user_id: 1, status: 1 });
export const PromoRedemption = mongoose.models.TaxiPromoRedemption || mongoose.model('TaxiPromoRedemption', redemptionSchema);

/** Per passenger and code: how many uses and how many rupees of discount they hold. The unique index is what makes the per-user limit atomic. */
const counterSchema = new mongoose.Schema(
    {
        promo_id: { type: ObjectId, ref: 'TaxiPromoCode', required: true },
        user_id: { type: ObjectId, required: true },
        uses_count: { type: Number, default: 0, min: 0 },
        cumulative_discount_amount: { type: Number, default: 0, min: 0 },
    },
    { timestamps: true },
);
counterSchema.index({ promo_id: 1, user_id: 1 }, { unique: true });
export const PromoUserCounter = mongoose.models.TaxiPromoUserCounter || mongoose.model('TaxiPromoUserCounter', counterSchema);

// ---------------------------------------------------------------------------------------------------------- banners
const bannerSchema = new mongoose.Schema(
    {
        title: { type: String, required: true, trim: true },
        image: { type: String, required: true, trim: true },
        link_type: { type: String, enum: ['external_link', 'deep_link'], default: 'external_link' },
        external_link: { type: String, default: '', trim: true },
        deep_link: { type: String, default: '', trim: true },
        redirect_url: { type: String, default: '', trim: true },
        service_location_ids: { type: [ObjectId], default: [] }, // empty = everywhere
        audience: { type: String, enum: ['users', 'drivers', 'all'], default: 'all' },
        from_date: { type: Date, default: null }, // schedule window; null = no limit on that side
        to_date: { type: Date, default: null },
        sort_order: { type: Number, default: 0 },
        active: { type: Boolean, default: true },
        push_count: { type: Number, default: 0 },
        last_pushed_at: { type: Date, default: null },
    },
    { timestamps: true },
);
bannerSchema.index({ active: 1, sort_order: 1, createdAt: -1 });
export const Banner = mongoose.models.TaxiBanner || mongoose.model('TaxiBanner', bannerSchema);

// ------------------------------------------------------------------------------------------ admin notifications
/**
 * A broadcast the admin sent. The request only stores it and queues it; a job sends it in bounded batches and keeps the
 * counts here. Old documents (status sent|draft, no counts) read as already sent.
 */
const notificationSchema = new mongoose.Schema(
    {
        service_location_id: { type: ObjectId, default: null }, // null = every service location
        service_location_name: { type: String, default: '', trim: true },
        send_to: { type: String, enum: ['all', 'drivers', 'users'], default: 'all' },
        target_user_id: { type: ObjectId, default: null }, // a single recipient (with target_role)
        target_role: { type: String, enum: ['', 'user', 'driver'], default: '' },
        push_title: { type: String, required: true, trim: true, maxlength: 120 },
        message: { type: String, required: true, trim: true, maxlength: 1000 },
        image: { type: String, default: '', trim: true },
        deep_link: { type: String, default: '', trim: true },
        status: { type: String, enum: ['sent', 'draft', 'scheduled', 'queued', 'sending', 'failed', 'cancelled'], default: 'queued' },
        scheduled_at: { type: Date, default: null },
        sent_at: { type: Date, default: Date.now },
        started_at: { type: Date, default: null },
        finished_at: { type: Date, default: null },
        cursor: { type: Mixed, default: null }, // where the batch job stopped: { phase: 'users'|'drivers', lastId }
        lease_until: { type: Date, default: null }, // the sending job's claim; a job whose worker died is picked up again after it
        counts: { total: { type: Number, default: 0 }, sent: { type: Number, default: 0 }, failed: { type: Number, default: 0 }, skipped: { type: Number, default: 0 } },
        created_by: { type: ObjectId, default: null },
    },
    { timestamps: true },
);
notificationSchema.index({ status: 1, scheduled_at: 1 });
notificationSchema.index({ createdAt: -1 });
export const BroadcastNotification = mongoose.models.TaxiNotification || mongoose.model('TaxiNotification', notificationSchema);

// ---------------------------------------------------------------------------------------------------------- referrals
/** One document per audience (`user` or `driver`): what the Referral Settings pages edit. */
const referralSettingSchema = new mongoose.Schema(
    {
        audience: { type: String, enum: ['user', 'driver'], required: true },
        enabled: { type: Boolean, default: false },
        type: { type: String, enum: ['instant_referrer', 'instant_referrer_new', 'conditional_referrer', 'conditional_referrer_new'], default: 'instant_referrer' },
        amount: { type: Number, default: 0, min: 0 },
        ride_count: { type: Number, default: 0, min: 0 },
        max_rewards_per_referrer: { type: Number, default: 0, min: 0 }, // 0 = unlimited
        // Stored as the panel sends them; not paid out (see referral.service.js).
        milestone_programs: { type: [Mixed], default: [] },
        reward_features: { type: [Mixed], default: [] },
    },
    { timestamps: true },
);
referralSettingSchema.index({ audience: 1 }, { unique: true });
export const ReferralSetting = mongoose.models.TaxiReferralSetting || mongoose.model('TaxiReferralSetting', referralSettingSchema);

/**
 * The reward owed for one referee, ONCE: the unique index on (audience, referee_id) is the claim. `pending` until paid,
 * so a crash between the claim and the payment is finished by the catch-up job (the payments are keyed, so never twice).
 */
const referralRewardSchema = new mongoose.Schema(
    {
        audience: { type: String, enum: ['user', 'driver'], required: true },
        referee_id: { type: ObjectId, required: true },
        referrer_id: { type: ObjectId, required: true },
        amount_paise: { type: Number, required: true, min: 1 },
        pay_new: { type: Boolean, default: false }, // the new person gets the same amount
        status: { type: String, enum: ['pending', 'paid'], default: 'pending' },
        referrer_paid_at: { type: Date, default: null },
        referee_paid_at: { type: Date, default: null },
        ride_id: { type: ObjectId, default: null },
    },
    { timestamps: true },
);
referralRewardSchema.index({ audience: 1, referee_id: 1 }, { unique: true });
referralRewardSchema.index({ audience: 1, referrer_id: 1, status: 1 });
referralRewardSchema.index({ status: 1, createdAt: 1 });
export const ReferralReward = mongoose.models.TaxiReferralReward || mongoose.model('TaxiReferralReward', referralRewardSchema);

/** How many rewards a referrer has been given: the unique (audience, referrer) counter that makes the per-referrer cap atomic. */
const referrerCountSchema = new mongoose.Schema(
    { audience: { type: String, enum: ['user', 'driver'], required: true }, referrer_id: { type: ObjectId, required: true }, count: { type: Number, default: 0, min: 0 } },
    { timestamps: true },
);
referrerCountSchema.index({ audience: 1, referrer_id: 1 }, { unique: true });
export const ReferrerCount = mongoose.models.TaxiReferrerCount || mongoose.model('TaxiReferrerCount', referrerCountSchema);

/** What the apps show about the referral programme, per language. */
const referralTranslationSchema = new mongoose.Schema(
    {
        language_code: { type: String, required: true, trim: true, lowercase: true },
        language_name: { type: String, default: '', trim: true },
        user_referral: { type: Mixed, default: {} },
        driver_referral: { type: Mixed, default: {} },
    },
    { timestamps: true },
);
referralTranslationSchema.index({ language_code: 1 }, { unique: true });
export const ReferralTranslation = mongoose.models.TaxiReferralTranslation || mongoose.model('TaxiReferralTranslation', referralTranslationSchema);

export const initPromoModels = () => Promise.all([PromoCode, PromoRedemption, PromoUserCounter, Banner, BroadcastNotification, ReferralSetting, ReferralReward, ReferrerCount, ReferralTranslation].map((m) => m.init()));
