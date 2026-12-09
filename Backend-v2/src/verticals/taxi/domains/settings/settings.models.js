import mongoose from 'mongoose';

/**
 * The Taxi settings collections. Model names (and so collection names) are the ones the live data already uses, so
 * existing documents keep working:
 *
 *   TaxiAdminBusinessSetting  one doc (scope 'default'): general, customization, transport_ride, bid_ride, ...
 *   TaxiAdminAppSetting       one doc (scope 'default'): wallet_setting, tip_setting, country, ...
 *   Country                   `countries`
 *   TaxiAppLanguage           app languages (active, default_status as 0/1 numbers)
 *   TaxiOnboardingScreen      onboarding slides per audience (user, driver, owner)
 *   TaxiUserPreference        rider preferences (name, icon, active 0/1)
 *   TaxiLandingPageSetting    one doc (scope 'default'): the landing site content (+ header_footer, new)
 *
 * The settings documents hold their sections as Mixed values (values are strings such as '1' and '5' because the
 * panel's inputs and the apps compare strings); every write goes through settings.schemas.js first.
 */
const Mixed = mongoose.Schema.Types.Mixed;

const businessSchema = new mongoose.Schema(
    {
        scope: { type: String, required: true, unique: true, default: 'default' },
        general: { type: Mixed, default: {} },
        customization: { type: Mixed, default: {} },
        transport_ride: { type: Mixed, default: {} },
        bid_ride: { type: Mixed, default: {} },
        instant_pooling: { type: Mixed, default: {} },
        subscription: { type: Mixed, default: { mode: 'commissionOnly' } },
        referral: { type: Mixed, default: {} },
    },
    { timestamps: true, minimize: false },
);
export const BusinessSetting = mongoose.models.TaxiAdminBusinessSetting
    || mongoose.model('TaxiAdminBusinessSetting', businessSchema);

const appSchema = new mongoose.Schema(
    {
        scope: { type: String, required: true, unique: true, default: 'default' },
        wallet_setting: { type: Mixed, default: {} },
        tip_setting: { type: Mixed, default: {} },
        country: { type: Mixed, default: {} },
        onboarding_screens: { type: [Mixed], default: [] },
    },
    { timestamps: true, minimize: false },
);
export const AppSetting = mongoose.models.TaxiAdminAppSetting || mongoose.model('TaxiAdminAppSetting', appSchema);

const countrySchema = new mongoose.Schema(
    {
        name: { type: String, required: true, unique: true, trim: true },
        code: { type: String, required: true, unique: true, trim: true, uppercase: true },
        active: { type: Boolean, default: true },
    },
    { timestamps: true },
);
export const Country = mongoose.models.Country || mongoose.model('Country', countrySchema);

const languageSchema = new mongoose.Schema(
    {
        name: String,
        code: String,
        active: { type: Number, default: 1 },
        default_status: { type: Number, default: 0 },
    },
    { timestamps: true },
);
languageSchema.index({ code: 1 });
export const AppLanguage = mongoose.models.TaxiAppLanguage || mongoose.model('TaxiAppLanguage', languageSchema);

const onboardingSchema = new mongoose.Schema(
    {
        audience: { type: String, enum: ['user', 'driver', 'owner'] },
        screen: { type: String },
        order: { type: Number, default: 0 },
        title: String,
        description: String,
        active: { type: Boolean, default: true },
    },
    { timestamps: true },
);
onboardingSchema.index({ audience: 1, order: 1 });
export const OnboardingScreen = mongoose.models.TaxiOnboardingScreen
    || mongoose.model('TaxiOnboardingScreen', onboardingSchema);

const preferenceSchema = new mongoose.Schema(
    {
        name: String,
        icon: String,
        active: { type: Number, default: 1 },
    },
    { timestamps: true },
);
export const UserPreference = mongoose.models.TaxiUserPreference
    || mongoose.model('TaxiUserPreference', preferenceSchema);

const landingSchema = new mongoose.Schema(
    {
        scope: { type: String, required: true, unique: true, default: 'default' },
        video_url: { type: String, default: '' },
        logo_url: { type: String, default: '' },
        hero_title: { type: String, default: '' },
        hero_description: { type: String, default: '' },
        hero_image_url: { type: String, default: '' },
        why_us_image_url: { type: String, default: '' },
        social_links: {
            facebook: { type: String, default: '' },
            twitter: { type: String, default: '' },
            instagram: { type: String, default: '' },
            linkedin: { type: String, default: '' },
            youtube: { type: String, default: '' },
        },
        contact_email: { type: String, default: '' },
        contact_phone: { type: String, default: '' },
        contact_address: { type: String, default: '' },
        contact_location: { lat: { type: Number, default: 26.7271 }, lng: { type: Number, default: 88.3953 } },
        play_store_url: { type: String, default: '' },
        app_store_url: { type: String, default: '' },
        faqs: [{ question: { type: String, required: true }, answer: { type: String, required: true }, order: { type: Number, default: 0 } }],
        pages: {
            about_us: { type: String, default: '' },
            careers: { type: String, default: '' },
            newsroom: { type: String, default: '' },
            terms_conditions: { type: String, default: '' },
            privacy_policy: { type: String, default: '' },
            refund_policy: { type: String, default: '' },
            cancellation_policy: { type: String, default: '' },
        },
        // New: the landing site's header and footer (the Header-Footer page). Absent on older documents.
        header_footer: { type: Mixed, default: {} },
    },
    { timestamps: true, minimize: false },
);
export const LandingPageSetting = mongoose.models.TaxiLandingPageSetting
    || mongoose.model('TaxiLandingPageSetting', landingSchema);
