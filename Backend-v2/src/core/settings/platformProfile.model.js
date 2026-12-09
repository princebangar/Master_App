import mongoose from 'mongoose';

/**
 * The platform's one set of shared settings: brand, contact, legal pages and the integrations every service
 * uses (Master > Platform settings). A SINGLE document (`_id: 'platform'`, collection `platform_profile`).
 *
 * Every field starts empty, and EMPTY MEANS "NOT MANAGED HERE": readers keep what they used before (a service's
 * own record, or .env for integrations). A value saved here wins everywhere.
 *
 * Secrets are `select: false` and never leave the server whole; the admin API returns only their last four
 * characters. This file declares the integration part the payment code reads; the rest is added with the admin.
 */
const secret = { type: String, default: '', select: false };

const schema = new mongoose.Schema(
    {
        _id: { type: String, default: 'platform' },
        brand: {
            name: { type: String, default: '', trim: true },
            logoUrl: { type: String, default: '', trim: true },
            faviconUrl: { type: String, default: '', trim: true },
            restaurantLogoUrl: { type: String, default: '', trim: true },
            deliveryPartnerLogoUrl: { type: String, default: '', trim: true },
        },
        contact: {
            email: { type: String, default: '', trim: true },
            phoneCountryCode: { type: String, default: '', trim: true },
            phone: { type: String, default: '', trim: true },
            whatsapp: { type: String, default: '', trim: true },
            address: { type: String, default: '', trim: true },
            city: { type: String, default: '', trim: true },
            state: { type: String, default: '', trim: true },
            pincode: { type: String, default: '', trim: true },
        },
        business: {
            legalName: { type: String, default: '', trim: true },
            gstin: { type: String, default: '', trim: true },
            pan: { type: String, default: '', trim: true },
            currencyCode: { type: String, default: '', trim: true },
            currencySymbol: { type: String, default: '', trim: true },
            region: { type: String, default: '', trim: true },
        },
        legal: {
            terms: { type: String, default: '' },
            privacy: { type: String, default: '' },
            refund: { type: String, default: '' },
            cancellation: { type: String, default: '' },
            shipping: { type: String, default: '' },
        },
        integrations: {
            razorpay: { keyId: { type: String, default: '', trim: true }, keySecret: secret, webhookSecret: secret },
            // The Firebase service account (JSON text) for push, one for the whole platform. See core/settings/firebaseAccount.js.
            firebase: { serviceAccount: secret },
            // OTP by SMS (SMS India Hub). `enabled` is the toggle: off = the mock (no SMS leaves the server), on = a real random code is sent
            // with the fields below. `templateId` is the DLT template id; `templateText` is the DLT-approved text with ##var## where the app name
            // and the code go. `url`, `gwid` and `dltParam` (the name the gateway wants the DLT id under) are empty = the defaults in core/otp/smsSender.js.
            sms: {
                enabled: { type: Boolean, default: false },
                // Fingerprint of the exact settings a REAL test SMS succeeded with (see credentials.smsFingerprint). The toggle can only be on while the
                // settings in force still match it: change anything and the test must be sent again.
                verifiedHash: { type: String, default: '', select: false },
                verifiedAt: { type: Date, default: null },
                verifiedTo: { type: String, default: '' },
                url: { type: String, default: '', trim: true },
                gwid: { type: String, default: '', trim: true },
                dltParam: { type: String, default: '', trim: true },
                apiKey: secret,
                senderId: { type: String, default: '', trim: true },
                templateId: { type: String, default: '', trim: true },
                templateText: { type: String, default: '' },
            },
            email: {
                host: { type: String, default: '', trim: true },
                port: { type: Number, default: null },
                secure: { type: Boolean, default: null },
                user: { type: String, default: '', trim: true },
                pass: secret,
                from: { type: String, default: '', trim: true },
            },
        },
        // What the partner app (restaurant / grocery) shows before sign-in: the login and verify pictures and the accent colour (#RRGGBB).
        // Empty means the app keeps its built-in look.
        partnerApp: {
            loginImageUrl: { type: String, default: '', trim: true },
            verifyImageUrl: { type: String, default: '', trim: true },
            welcomeImageUrl: { type: String, default: '', trim: true },
            primaryColor: { type: String, default: '', trim: true },
            // The two ends of the gradient behind the app's top bar (#RRGGBB). Empty = the app's built-in navy.
            headerColorFrom: { type: String, default: '', trim: true },
            headerColorTo: { type: String, default: '', trim: true },
            // The line under the restaurant's name on the home screen, and the promo banner below the Taking Orders card.
            // An empty banner title means "no banner from the admin": the app then shows the restaurant's own best coupon, if it has one.
            tagline: { type: String, default: '', trim: true },
            promoTitle: { type: String, default: '', trim: true },
            promoSubtitle: { type: String, default: '', trim: true },
            promoButton: { type: String, default: '', trim: true },
            promoImageUrl: { type: String, default: '', trim: true },
            // Alert sounds the admin uploads (mp3/wav/ogg). Empty = the app keeps its built-in ring.
            // orderSoundUrl rings the restaurant / store app for a new order; rideSoundUrl rings the taxi driver app for a ride request.
            orderSoundUrl: { type: String, default: '', trim: true },
            rideSoundUrl: { type: String, default: '', trim: true },
        },
        // Same idea for the delivery partner app (Food + Quick Commerce riders): sign-in pictures, brand colour, top bar gradient.
        // Empty means the app keeps its built-in look.
        deliveryApp: {
            loginImageUrl: { type: String, default: '', trim: true },
            verifyImageUrl: { type: String, default: '', trim: true },
            welcomeImageUrl: { type: String, default: '', trim: true },
            primaryColor: { type: String, default: '', trim: true },
            headerColorFrom: { type: String, default: '', trim: true },
            headerColorTo: { type: String, default: '', trim: true },
            tagline: { type: String, default: '', trim: true },
            mapsApiKey: { type: String, default: '', trim: true },
            requestSoundUrl: { type: String, default: '', trim: true },
            welcomeTitle: { type: String, default: '', trim: true },
            welcomeSubtitle: { type: String, default: '', trim: true },
            welcomePerk1: { type: String, default: '', trim: true },
            welcomePerk2: { type: String, default: '', trim: true },
            welcomePerk3: { type: String, default: '', trim: true },
        },
        // The customer app's home screen: the picture behind the top of the Food, Rides and Dailyneeds tabs. Empty = the app shows a plain colour gradient.
        customerApp: {
            foodHeroUrl: { type: String, default: '', trim: true },
            ridesHeroUrl: { type: String, default: '', trim: true },
            // Which whole services the customer app offers. false hides that service from the app (default: all on).
            enabledServices: {
                food: { type: Boolean, default: true },
                rides: { type: Boolean, default: true },
                dailyneeds: { type: Boolean, default: true },
                services: { type: Boolean, default: true },
            },
            // The four service tiles at the top of the Rides tab; false hides that tile. Outstation and rental open a coming-soon note for now.
            rideServices: {
                bikeTaxi: { type: Boolean, default: true },
                parcel: { type: Boolean, default: true },
                outstation: { type: Boolean, default: true },
                rental: { type: Boolean, default: true },
            },
            dailyneedsHeroUrl: { type: String, default: '', trim: true },
            // The line at the very end of the Food and Dailyneeds home pages: the brand name in large faint letters and a tagline under it.
            // Empty = the built-in words (see /app-config). footerEnabled false hides it.
            footerEnabled: { type: Boolean, default: true },
            footerRidesTagline: { type: String, default: '', trim: true, maxlength: 80 },
            footerBrand: { type: String, default: '', trim: true, maxlength: 24 },
            footerFoodTagline: { type: String, default: '', trim: true, maxlength: 80 },
            footerDailyneedsTagline: { type: String, default: '', trim: true, maxlength: 80 },
            // Words on the Grocery list screen. Empty = the built-in words.
            grocerySearchHint: { type: String, default: '', trim: true, maxlength: 40 },
            groceryListHeading: { type: String, default: '', trim: true, maxlength: 40 },
            // The customer app's log in and sign up screens: the picture behind the top (sign up falls back to the log in picture), the
            // brand colour (#RRGGBB: links, focus ring, highlights) and the two ends of the button gradient. Empty = the app's built-in look.
            loginImageUrl: { type: String, default: '', trim: true },
            signupImageUrl: { type: String, default: '', trim: true },
            // the "enter the code" screen after either; empty = the log in / sign up picture it came from
            verifyImageUrl: { type: String, default: '', trim: true },
            authPrimaryColor: { type: String, default: '', trim: true },
            authButtonFrom: { type: String, default: '', trim: true },
            authButtonTo: { type: String, default: '', trim: true },
        },
        updatedBy: { type: String, default: '' },
    },
    { collection: 'platform_profile', timestamps: true, minimize: false },
);

export const PlatformProfile = mongoose.models.PlatformProfile || mongoose.model('PlatformProfile', schema);
