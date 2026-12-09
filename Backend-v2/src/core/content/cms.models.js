import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * A CMS page (collection `cms_pages`): terms, privacy, refund, shipping, cancellation, about, help & support, and the
 * per-app variants (privacy_restaurant ...). `content` is HTML, cleaned of scripts before it is saved. `data` holds the
 * structured pages (About: features; Help: categories and FAQs).
 */
const pageSchema = new mongoose.Schema(
    {
        key: { type: String, required: true, unique: true, match: /^[a-z][a-z0-9_]{1,50}$/ },
        title: { type: String, trim: true, default: '', maxlength: 200 },
        content: { type: String, default: '', maxlength: 300_000 },
        data: { type: mongoose.Schema.Types.Mixed, default: {} },
        updatedBy: { type: String, default: '' },
    },
    { collection: 'cms_pages', timestamps: true, minimize: false },
);
export const CmsPage = mongoose.models.CmsPage || mongoose.model('CmsPage', pageSchema);

/** The marketing landing page (collection `landing_settings`, one document with `_id: 'landing'`). */
const faqSchema = new mongoose.Schema({ question: { type: String, trim: true, maxlength: 300 }, answer: { type: String, trim: true, maxlength: 3000 } }, { _id: false });
const landingSchema = new mongoose.Schema(
    {
        _id: { type: String, default: 'landing' },
        video_url: { type: String, default: '' }, logo_url: { type: String, default: '' }, hero_title: { type: String, default: '' }, hero_description: { type: String, default: '' },
        hero_image_url: { type: String, default: '' }, why_us_image_url: { type: String, default: '' },
        social_links: { facebook: { type: String, default: '' }, twitter: { type: String, default: '' }, instagram: { type: String, default: '' }, linkedin: { type: String, default: '' }, youtube: { type: String, default: '' } },
        contact_email: { type: String, default: '' }, contact_phone: { type: String, default: '' }, contact_address: { type: String, default: '' },
        contact_location: { lat: { type: Number, default: null }, lng: { type: Number, default: null } },
        play_store_url: { type: String, default: '' }, app_store_url: { type: String, default: '' },
        faqs: { type: [faqSchema], default: [] },
        // The price ceiling of the value shelf ("Under Rs 99"): a dish on the shelf must cost no more than this.
        ninetyNineStoreMaxPrice: { type: Number, default: 99, min: 1, max: 10000 },
        // The shelf itself: what it is called, its banner and blurb, and whether it is open at all (off hides it and stops new items going on it).
        ninetyNineStoreName: { type: String, default: '99 Store', trim: true, maxlength: 60 },
        ninetyNineStoreBanner: { type: String, default: '', trim: true },
        ninetyNineStoreDescription: { type: String, default: '', trim: true, maxlength: 300 },
        ninetyNineStoreActive: { type: Boolean, default: true },
        pages: {
            about_us: { type: String, default: '' }, careers: { type: String, default: '' }, newsroom: { type: String, default: '' }, terms_conditions: { type: String, default: '' },
            privacy_policy: { type: String, default: '' }, refund_policy: { type: String, default: '' }, cancellation_policy: { type: String, default: '' },
        },
        updatedBy: { type: String, default: '' },
    },
    { collection: 'landing_settings', timestamps: true, minimize: false },
);
export const LandingSettings = mongoose.models.LandingSettings || mongoose.model('LandingSettings', landingSchema);

/**
 * A picture-with-a-link shown in the apps or on the landing page (collection `showcase_items`). `section` says where:
 * banner (home slider), home-promotion, landing-category, explore-more, under-250 and dining (banners), gourmet (featured restaurants).
 */
const showcaseSchema = new mongoose.Schema(
    {
        section: { type: String, enum: ['banner', 'home-promotion', 'landing-category', 'explore-more', 'under-250', 'dining', 'gourmet'], required: true, index: true },
        module: { type: String, default: 'food', index: true },
        title: { type: String, trim: true, default: '', maxlength: 120 },
        label: { type: String, trim: true, default: '', maxlength: 120 },
        imageUrl: { type: String, trim: true, default: '', maxlength: 500 },
        ctaLink: { type: String, trim: true, default: '', maxlength: 500 },
        ctaText: { type: String, trim: true, default: '', maxlength: 60 },
        // How a home banner's words are laid over its picture (title = heading, label = the line under it, ctaText = the button).
        // textPosition: where the block sits; overlay: the wash that keeps the words readable; accentColor: the badge and button colour.
        badge: { type: String, trim: true, default: '', maxlength: 30 },
        textPosition: { type: String, enum: ['top-left', 'top-center', 'top-right', 'center-left', 'center', 'center-right', 'bottom-left', 'bottom-center', 'bottom-right'], default: 'center-left' },
        textColor: { type: String, trim: true, default: '#FFFFFF', match: /^#[0-9a-fA-F]{6}$/ },
        accentColor: { type: String, trim: true, default: '', match: /^(#[0-9a-fA-F]{6})?$/ },
        overlay: { type: String, enum: ['none', 'dark', 'gradient', 'light'], default: 'gradient' },
        showCountdown: { type: Boolean, default: false },
        // gourmet: the restaurant this entry features; services banner: mapped home service
        restaurantId: { type: ObjectId, default: null },
        serviceId: { type: ObjectId, default: null },
        zoneId: { type: ObjectId, default: null },
        linkedRestaurantIds: { type: [ObjectId], default: [] },
        startDate: { type: Date, default: null },
        endDate: { type: Date, default: null },
        order: { type: Number, default: 0 },
        isActive: { type: Boolean, default: true, index: true },
    },
    { collection: 'showcase_items', timestamps: true },
);
showcaseSchema.index({ section: 1, order: 1, createdAt: -1 });
export const ShowcaseItem = mongoose.models.ShowcaseItem || mongoose.model('ShowcaseItem', showcaseSchema);
