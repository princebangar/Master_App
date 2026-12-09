import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { logger } from '../../../../../platform/logger/logger.js';
import { sessions as defaultSessions } from '../../../../../core/auth/sessions.js';
import { getPushService } from '../../../../../core/notifications/push.js';
import { TaxiDriver } from './driver.model.js';
import { STATUS, canonicalStatus } from './driver.shared.js';

/**
 * The one place a driver's account state changes: approve, reject, suspend, reactivate, delete. Used by the admin routes
 * (and the driver's own deletion), so every change is checked the same way, recorded in `statusHistory`, takes effect on the
 * driver's very next request (the auth cache is dropped; suspension also signs the driver out everywhere) and tells the
 * driver (inbox + push, best effort).
 */
const ALLOWED = {
    [STATUS.PENDING]: [STATUS.APPROVED, STATUS.REJECTED],
    [STATUS.APPROVED]: [STATUS.SUSPENDED, STATUS.REJECTED],
    [STATUS.REJECTED]: [STATUS.APPROVED, STATUS.PENDING],
    [STATUS.SUSPENDED]: [STATUS.APPROVED, STATUS.REJECTED],
};
const NEEDS_REASON = new Set([STATUS.REJECTED, STATUS.SUSPENDED]);

const TELL = {
    [STATUS.APPROVED]: (r, from) => ({ title: from === STATUS.SUSPENDED ? 'Your account is active again' : 'You are approved!', message: 'You can now go online and start taking rides.' }),
    [STATUS.REJECTED]: (r) => ({ title: 'Application not approved', message: r ? `Reason: ${r}` : 'Please contact support.' }),
    [STATUS.SUSPENDED]: (r) => ({ title: 'Your account is suspended', message: r ? `Reason: ${r}` : 'Please contact support.' }),
    [STATUS.PENDING]: () => ({ title: 'Your application is back in review', message: 'Our team will check your details again.' }),
};

export const createDriverLifecycle = ({ invalidate = () => {}, sessions = defaultSessions, push = getPushService, now = Date.now, log = logger } = {}) => {
    const tell = async (driverId, spec) => {
        try { await push().deliver({ type: 'DRIVER', id: driverId }, { ...spec, link: '/taxi/driver/registration-status', category: 'account' }); } catch (err) { log.warn(`driver notification failed: ${err.message}`); }
    };

    /**
     * Move a driver to `target`. `by` = { id, type: 'admin' }. Returns { driver, from, changed }.
     * Rejecting or suspending needs a reason (the driver is shown it).
     */
    const setStatus = async (driverId, target, { reason = '', by = null } = {}) => {
        const driver = await TaxiDriver.findOne({ _id: driverId, deletedAt: null });
        if (!driver) throw ApiError.notFound('Driver not found');
        const from = canonicalStatus(driver);
        const why = String(reason || '').trim().slice(0, 500);
        if (from === target) return { driver, from, changed: false };
        if (!ALLOWED[from]?.includes(target)) throw ApiError.conflict(`A ${from} driver cannot be moved to ${target}`);
        if (NEEDS_REASON.has(target) && why.length < 3) throw ApiError.badRequest(`A reason is required to ${target === STATUS.REJECTED ? 'reject' : 'suspend'} a driver`);

        const at = new Date(now());
        const set = {
            status: target, approve: target === STATUS.APPROVED || target === STATUS.SUSPENDED, reviewedAt: at, reviewedBy: by?.id || null,
            rejectionReason: target === STATUS.REJECTED ? why : '', suspensionReason: target === STATUS.SUSPENDED ? why : '',
            ...(target === STATUS.APPROVED || target === STATUS.PENDING ? {} : { isOnline: false }),
        };
        // Conditional on the state we read, so two admins acting at once cannot both win.
        const updated = await TaxiDriver.findOneAndUpdate(
            { _id: driver._id, deletedAt: null, status: driver.status, approve: driver.approve },
            { $set: set, $push: { statusHistory: { $each: [{ status: target, at, by: by?.id || null, byType: by?.type || 'admin', reason: why }], $slice: -100 } } },
            { new: true },
        );
        if (!updated) throw ApiError.conflict('This driver was changed by someone else. Reload and try again.');
        invalidate('DRIVER', String(driver._id));
        if (target === STATUS.SUSPENDED || target === STATUS.REJECTED) await sessions.revokeAll(driver._id, 'DRIVER').catch(() => {});
        await tell(driver._id, TELL[target](why, from));
        return { driver: updated, from, changed: true };
    };

    /**
     * Soft delete: the row stays (rides and money refer to it) but the person is gone: signed out, offline, and the phone is
     * released so they can register again. Refused while the driver has a job in hand.
     */
    const softDelete = async (driverId, { reason = '', by = null } = {}) => {
        const driver = await TaxiDriver.findOne({ _id: driverId, deletedAt: null });
        if (!driver) throw ApiError.notFound('Driver not found');
        if (driver.isOnRide || driver.activeAssignments?.length) throw ApiError.conflict('This driver has a ride in progress');
        const at = new Date(now());
        const done = await TaxiDriver.findOneAndUpdate(
            { _id: driver._id, deletedAt: null, isOnRide: { $ne: true } },
            {
                $set: {
                    deletedAt: at, deletion_reason: String(reason || '').trim().slice(0, 300), deletedPhone: driver.phone, phone: `del-${driver._id}`, isOnline: false, fcmTokenWeb: '', fcmTokenMobile: '',
                    ...(driver.deletionRequest?.status === 'pending' ? { 'deletionRequest.status': 'approved', 'deletionRequest.reviewedAt': at, 'deletionRequest.reviewedBy': by?.id || null } : {}),
                },
                $push: { statusHistory: { $each: [{ status: 'deleted', at, by: by?.id || null, byType: by?.type || 'admin', reason: String(reason || '') }], $slice: -100 } },
            },
            { new: true },
        );
        if (!done) throw ApiError.conflict('This driver has a ride in progress');
        invalidate('DRIVER', String(driver._id));
        await sessions.revokeAll(driver._id, 'DRIVER').catch(() => {});
        return done;
    };

    return { setStatus, softDelete };
};
