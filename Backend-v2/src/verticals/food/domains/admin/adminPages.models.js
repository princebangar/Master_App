import mongoose from 'mongoose';

/**
 * Models behind the admin pages that used to be screens only: cashback offers, wallet top-up bonuses, page SEO meta.
 *
 * Cashback keeps the OLD collection and field names (`food_cashback_settings`: isEnabled, cashbackType, cashbackValue,
 * minOrderValue, maxCashback, firstOrderOnly, perUserLimit, isActive). The old backend read one active document; the
 * panel lists several offers, so `title`, `startDate` and `endDate` are added. The offer that applies to an order is the
 * newest enabled one whose dates cover the time the order was placed (an old single document, with no dates, still works).
 * `isActive: false` is a deleted offer, kept so a past credit can still name it.
 */
const cashbackSchema = new mongoose.Schema(
    {
        title: { type: String, trim: true, default: '', maxlength: 120 },
        isEnabled: { type: Boolean, default: false },
        cashbackType: { type: String, enum: ['percentage', 'flat'], default: 'percentage' },
        cashbackValue: { type: Number, min: 0, default: 0 }, // percent, or rupees when flat
        minOrderValue: { type: Number, min: 0, default: 0 },
        maxCashback: { type: Number, min: 0, default: 0 }, // rupees, 0 = no cap (percentage only)
        firstOrderOnly: { type: Boolean, default: false },
        perUserLimit: { type: Number, min: 0, default: 0 }, // 0 = unlimited
        startDate: { type: Date, default: null },
        endDate: { type: Date, default: null },
        isActive: { type: Boolean, default: true, index: true },
        createdBy: { type: String, default: '' },
    },
    { collection: 'food_cashback_settings', timestamps: true },
);
cashbackSchema.index({ isActive: 1, createdAt: -1 });

/** Extra wallet money for a top-up: "add Rs 500 or more, get 10% (at most Rs 100)". */
const walletBonusSchema = new mongoose.Schema(
    {
        bonusTitle: { type: String, trim: true, required: true, maxlength: 120 },
        shortDescription: { type: String, trim: true, default: '', maxlength: 300 },
        bonusType: { type: String, enum: ['percentage', 'flat'], default: 'percentage' },
        bonusAmount: { type: Number, min: 0, default: 0 }, // percent, or rupees when flat
        minAddMoney: { type: Number, min: 0, default: 0 },
        maxBonus: { type: Number, min: 0, default: 0 }, // rupees, 0 = no cap (percentage only)
        startDate: { type: Date, default: null },
        expireDate: { type: Date, default: null },
        isEnabled: { type: Boolean, default: true },
        isActive: { type: Boolean, default: true, index: true },
        createdBy: { type: String, default: '' },
    },
    { collection: 'payment_food_wallet_bonuses', timestamps: true },
);
walletBonusSchema.index({ isActive: 1, isEnabled: 1, createdAt: -1 });

/** SEO words for one public page of the website. */
export const PAGE_META_KEYS = Object.freeze([
    'restaurant_list', 'category_list', 'campaign', 'cuisine_list', 'home', 'contact_us', 'about_us', 'restaurant_join', 'deliveryman_join',
    'terms', 'privacy', 'refund', 'cancellation', 'shipping',
]);
const pageMetaSchema = new mongoose.Schema(
    {
        pageKey: { type: String, enum: PAGE_META_KEYS, required: true, unique: true },
        title: { type: String, trim: true, default: '', maxlength: 120 },
        description: { type: String, trim: true, default: '', maxlength: 500 },
        keywords: { type: String, trim: true, default: '', maxlength: 500 },
        metaTitle: { type: String, trim: true, default: '', maxlength: 120 },
        metaDescription: { type: String, trim: true, default: '', maxlength: 320 },
        ogTitle: { type: String, trim: true, default: '', maxlength: 120 },
        ogDescription: { type: String, trim: true, default: '', maxlength: 320 },
        ogImage: { type: String, trim: true, default: '', maxlength: 1000 },
        updatedBy: { type: String, default: '' },
    },
    { collection: 'food_page_meta', timestamps: true },
);

export const FoodCashbackSettings = mongoose.models.FoodCashbackSettings || mongoose.model('FoodCashbackSettings', cashbackSchema, 'food_cashback_settings');
export const FoodWalletBonus = mongoose.models.FoodWalletBonus || mongoose.model('FoodWalletBonus', walletBonusSchema, 'payment_food_wallet_bonuses');
export const FoodPageMeta = mongoose.models.FoodPageMeta || mongoose.model('FoodPageMeta', pageMetaSchema, 'food_page_meta');
