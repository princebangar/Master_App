import { ApiError } from '../../platform/errors/ApiError.js';
import { config } from '../../platform/config/env.js';
import { AdminAccount } from './admin.model.js';
import { verifyPassword } from './password.js';

const MAX_FAILED = 5;
const LOCK_MS = 15 * 60_000;

export const GENERIC_LOGIN_ERROR = 'Invalid email or password';

/**
 * The email + password check shared by the admin and developer sign-ins. A wrong password and an unknown email give the same
 * answer in the same time; five wrong passwords lock the account for 15 minutes. Returns the account (or throws).
 */
export const checkAdminCredentials = async (email, password, { now = () => new Date() } = {}) => {
    const admin = await AdminAccount.findOne({ email }).select('+passwordHash');
    if (!config.otp?.relaxedLimits && admin?.lockedUntil && admin.lockedUntil > now()) {
        // Still spend the hashing time so a locked account is not distinguishable by speed.
        await verifyPassword(password, null);
        throw ApiError.tooMany('Too many failed attempts. Try again in a few minutes.');
    }
    const good = await verifyPassword(password, admin?.passwordHash);
    if (!admin || !good) {
        if (admin && !config.otp?.relaxedLimits) {
            const bumped = await AdminAccount.findOneAndUpdate({ _id: admin._id }, { $inc: { failedLogins: 1 } }, { new: true });
            if (bumped.failedLogins >= MAX_FAILED) await AdminAccount.updateOne({ _id: admin._id }, { $set: { lockedUntil: new Date(now().getTime() + LOCK_MS), failedLogins: 0 } });
        }
        throw ApiError.unauthorized(GENERIC_LOGIN_ERROR);
    }
    return admin;
};

/** Clears the failed-attempt counter and stamps the sign-in time. */
export const markSignedIn = (admin, { now = () => new Date() } = {}) =>
    AdminAccount.updateOne({ _id: admin._id }, { $set: { failedLogins: 0, lockedUntil: null, lastLoginAt: now() } });
