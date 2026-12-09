import { isInactive } from './passenger.kit.js';

const NO_SUBSCRIPTION = Object.freeze({ activeCount: 0, hasUnlimitedPlan: false, availableRideCredits: 0, activePlans: [] });

/**
 * The passenger as the taxi app reads it (keys of the old taxi API kept: the app screens read them). Push tokens, address
 * book and internal flags never leave through here. `subscriptionSummary` is empty until passenger subscriptions exist.
 */
export const toPassenger = (c) => ({
    id: String(c._id),
    _id: String(c._id),
    name: c.name || '',
    phone: c.phone || '',
    countryCode: c.countryCode || '+91',
    email: c.email || '',
    gender: c.gender || '',
    profileImage: c.profileImage || '',
    referralCode: c.referralCode || '',
    referralCount: Number(c.referralCount || 0),
    deletionRequestStatus: c.deletionRequest?.status || 'none',
    currentRideId: null,
    pending_cancellation_due: Number(c.pending_cancellation_due || 0),
    subscriptionSummary: NO_SUBSCRIPTION,
    createdAt: c.createdAt || null,
});

/**
 * The passenger as the admin pages read them: `mobile` (the pages' name for the phone), `active`, `wallet_balance`.
 * Everyone in `users` is listed, whichever app they signed up in; `taxi` is what they did in Taxi (empty until rides exist).
 */
export const toAdminUser = (c, { wallet = null, taxi = null } = {}) => ({
    _id: String(c._id),
    id: String(c._id),
    name: c.name || '',
    mobile: c.phone || '',
    phone: c.phone || '',
    countryCode: c.countryCode || '+91',
    email: c.email || '',
    gender: c.gender || '',
    profileImage: c.profileImage || '',
    active: !isInactive(c),
    isVerified: Boolean(c.isVerified),
    referralCode: c.referralCode || '',
    referralCount: Number(c.referralCount || 0),
    wallet_balance: Number(wallet ?? 0),
    deletionRequest: c.deletionRequest?.status && c.deletionRequest.status !== 'none'
        ? {
            status: c.deletionRequest.status, reason: c.deletionRequest.reason || '', requestedAt: c.deletionRequest.requestedAt || null,
            reviewedAt: c.deletionRequest.reviewedAt || null, adminNote: c.deletionRequest.adminNote || '',
        }
        : null,
    taxi: taxi || { total: 0, completed: 0, cancelled: 0, ongoing: 0, lastRideAt: null },
    createdAt: c.createdAt || null,
    updatedAt: c.updatedAt || null,
});
