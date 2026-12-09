import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { normalizePhone } from '../../../../../core/otp/otp.js';
import { sessions as defaultSessions } from '../../../../../core/auth/sessions.js';
import { Customer } from '../../../../../core/customers/customer.model.js';
import { CustomerWallet } from '../../../../../core/wallet/wallet.model.js';
import { credit, debit, getBalance, listMoves } from '../../../../../core/wallet/customerWallet.js';
import { postEntries, toPaise } from '../../../../../core/ledger/ledger.js';
import { notify } from '../../../../../core/notifications/inbox.js';
import { FoodOrder } from '../../../../../engines/commerce/orders/order.model.js';
import { TERMINAL_STATUSES } from '../../../../../engines/commerce/orders/orderStatus.js';
import { toAdminUser } from './passenger.serializers.js';
import { passengerRides } from './passengerRides.hooks.js';
import { requireName, normalizeGender, isInactive, ownPhoto } from './passenger.kit.js';

/**
 * Admin side of the Taxi passengers. Passengers are the platform's customers (collection `users`), so everyone who ever
 * signed up in any app is listed, each with a `taxi` block (rides, last ride; zeros until Slice 3 supplies rides).
 *
 * Rules:
 *   - never a hard delete: deleting anonymises the account and releases the phone (same as the customer deleting
 *     themselves), refused while a Food order or a taxi ride is live or money is left in the wallet;
 *   - deactivating ends every session at once; a deactivated account cannot sign in or refresh;
 *   - wallets move only through the customer wallet's keyed credit/debit (and the ledger), never by editing a balance;
 *   - flags the old taxi backend wrote (`active`, `deletionRequest`) are written natively, because the shared customer schema
 *     does not declare them.
 */
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const oid = (id, label = 'id') => {
    if (typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id)) throw ApiError.badRequest(`Invalid ${label}`);
    return new mongoose.Types.ObjectId(id);
};
const newReferralCode = () => crypto.randomBytes(5).toString('hex').toUpperCase().slice(0, 8);
const MAX_ADJUST_RUPEES = 100_000;
const MAX_IMPORT_ROWS = 500;

export const createPassengerAdmin = ({ Model = Customer, sessions = defaultSessions, invalidate = () => {}, now = Date.now } = {}) => {
    const notifyBestEffort = async (userId, title, message) => {
        try { await notify('USER', userId, { title, message, category: 'account' }); } catch { /* the action stands; the message is a courtesy */ }
    };

    const walletOf = async (ids) => {
        const rows = await CustomerWallet.find({ userId: { $in: ids } }).select('userId balancePaise').lean();
        return new Map(rows.map((w) => [String(w.userId), (w.balancePaise ?? 0) / 100]));
    };

    const load = async (id, { includeDeleted = false } = {}) => {
        const c = await Model.findOne({ _id: oid(id, 'user id'), ...(includeDeleted ? {} : { deletedAt: null }) }).lean();
        if (!c) throw ApiError.notFound('User not found');
        return c;
    };

    const endSessions = async (userId) => {
        await sessions.revokeAll(String(userId), 'USER');
        invalidate('USER', String(userId));
    };

    // ----------------------------------------------------------------------------------------------- list / read
    const list = async ({ page, limit, skip, search = '', status = '' }) => {
        const filter = { deletedAt: null };
        const q = String(search || '').trim().slice(0, 80);
        if (q) {
            const d = q.replace(/\D/g, '');
            // Digits search the phone from its start (uses the phone index); words search name and email.
            filter.$or = d.length >= 3 && d.length === q.replace(/[\s+-]/g, '').length
                ? [{ phone: { $regex: `^${esc(d.slice(-10))}` } }]
                : [{ name: { $regex: esc(q), $options: 'i' } }, { email: { $regex: esc(q), $options: 'i' } }, { phone: { $regex: `^${esc(q)}` } }];
        }
        if (status === 'active') Object.assign(filter, { isActive: { $ne: false }, active: { $ne: false } });
        else if (status === 'inactive') filter.$and = [{ $or: [{ isActive: false }, { active: false }] }];
        const [rows, total] = await Promise.all([
            Model.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
            Model.countDocuments(filter),
        ]);
        const wallets = await walletOf(rows.map((r) => r._id));
        const taxi = await Promise.all(rows.map((r) => passengerRides.summary(String(r._id))));
        return { results: rows.map((r, i) => toAdminUser(r, { wallet: wallets.get(String(r._id)), taxi: taxi[i] })), total };
    };

    const get = async (id) => {
        const c = await load(id);
        const [wallets, taxi] = await Promise.all([walletOf([c._id]), passengerRides.summary(String(c._id))]);
        return { ...toAdminUser(c, { wallet: wallets.get(String(c._id)), taxi }), reviews: [] };
    };

    // ----------------------------------------------------------------------------------------------- create / edit
    const cleanContact = (b, { partial = false } = {}) => {
        const out = {};
        if (!partial || b.name !== undefined) out.name = requireName(b.name);
        if (!partial || b.phone !== undefined || b.mobile !== undefined) {
            const p = normalizePhone(b.phone ?? b.mobile);
            if (!p) throw ApiError.badRequest('A valid 10-digit phone number is required');
            out.phone = p;
        }
        if (b.email !== undefined) out.email = String(b.email || '').trim().toLowerCase();
        if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(out.email)) throw ApiError.badRequest('A valid email address is required');
        if (b.gender !== undefined) out.gender = normalizeGender(b.gender);
        return out;
    };

    const create = async (body) => {
        const contact = cleanContact(body);
        const profileImage = ownPhoto(body.profileImage);
        if (await Model.exists({ phone: contact.phone, deletedAt: null })) throw ApiError.conflict('Phone number is already registered');
        try {
            const c = await Model.create({
                countryCode: '+91', ...contact, profileImage, isVerified: false, referralCode: newReferralCode(),
                // The person proves the number with a code at their first sign-in; no password is created or accepted.
            });
            if (body.active === false) await Model.collection.updateOne({ _id: c._id }, { $set: { isActive: false, active: false } });
            return get(String(c._id));
        } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('Phone number is already registered');
            throw err;
        }
    };

    const update = async (id, body) => {
        const before = await load(id);
        const set = cleanContact(body, { partial: true });
        if (set.phone && set.phone !== before.phone && await Model.exists({ phone: set.phone, deletedAt: null, _id: { $ne: before._id } })) {
            throw ApiError.conflict('Phone number is already registered');
        }
        if (body.profileImage !== undefined) set.profileImage = ownPhoto(body.profileImage, before.profileImage || '');
        if (Object.keys(set).length) {
            try { await Model.updateOne({ _id: before._id, deletedAt: null }, { $set: set }); } catch (err) {
                if (err?.code === 11000) throw ApiError.conflict('Phone number is already registered');
                throw err;
            }
        }
        return { before, after: await get(id) };
    };

    /** Turn sign-in off or on. Off: every session ends now. */
    const setActive = async (id, active, { reason = '' } = {}) => {
        const before = await load(id);
        const wasActive = !isInactive(before);
        if (wasActive !== Boolean(active)) {
            await Model.collection.updateOne({ _id: before._id }, { $set: { isActive: Boolean(active), active: Boolean(active), updatedAt: new Date(now()) } });
            if (!active) await endSessions(before._id);
            await notifyBestEffort(before._id,
                active ? 'Your account is active again' : 'Your account was deactivated',
                active ? 'You can sign in and book rides again.' : (reason ? `Reason: ${reason}` : 'Please contact support for help.'));
        }
        return { before, after: await get(id), changed: wasActive !== Boolean(active) };
    };

    // ----------------------------------------------------------------------------------------------- delete
    /** Anonymise the account and release the phone. Refuses while something is still in flight or money is left. */
    const anonymise = async (id, { reason, requestStatus = null, adminId = null, adminNote = '' }) => {
        const c = await load(id);
        if (await FoodOrder.exists({ userId: c._id, orderStatus: { $nin: TERMINAL_STATUSES } })) {
            throw ApiError.conflict('This person has a food order in progress. Delete the account once it is complete.', { code: 'ORDER_IN_PROGRESS' });
        }
        if (await passengerRides.hasActive(String(c._id))) {
            throw ApiError.conflict('This person has a ride in progress. Delete the account once it is complete.', { code: 'RIDE_IN_PROGRESS' });
        }
        if ((await getBalance(c._id)) > 0) {
            throw ApiError.conflict('The wallet still has money in it. Refund or use it before deleting the account.', { code: 'WALLET_BALANCE' });
        }
        const at = new Date(now());
        const r = await Model.collection.updateOne({ _id: c._id, deletedAt: null }, {
            $set: {
                deletedAt: at, isActive: false, active: false, deletion_reason: reason, phone: `deleted:${c._id}`, name: '', email: '', profileImage: '',
                referralCode: '', fcmTokens: [], fcmTokenMobile: [], addresses: [], dateOfBirth: null, anniversary: null, gender: '', isVerified: false,
                ...(requestStatus ? { 'deletionRequest.status': requestStatus, 'deletionRequest.reviewedAt': at, 'deletionRequest.reviewedBy': adminId, 'deletionRequest.adminNote': adminNote } : {}),
            },
        });
        if (!r.modifiedCount) throw ApiError.notFound('User not found');
        await endSessions(c._id);
        return { id: String(c._id), phoneLast4: String(c.phone).slice(-4), before: { name: c.name, phone: c.phone } };
    };

    const remove = (id) => anonymise(id, { reason: 'admin_delete' });

    // ----------------------------------------------------------------------------------------------- deletion requests
    const deletionRequests = async ({ page, limit, skip }) => {
        const filter = { deletedAt: null, 'deletionRequest.status': 'pending' };
        const [rows, total] = await Promise.all([
            Model.find(filter).sort({ 'deletionRequest.requestedAt': 1, _id: 1 }).skip(skip).limit(limit).lean(),
            Model.countDocuments(filter),
        ]);
        return { results: rows.map((r) => toAdminUser(r)), total, page, limit };
    };

    const pendingRequest = async (id) => {
        const c = await load(id);
        if (c.deletionRequest?.status !== 'pending') throw ApiError.notFound('Pending user deletion request not found');
        return c;
    };

    const approveDeletion = async (id, adminId) => {
        await pendingRequest(id);
        return anonymise(id, { reason: 'user_delete_request', requestStatus: 'approved', adminId });
    };

    const rejectDeletion = async (id, adminId, adminNote = '') => {
        const c = await pendingRequest(id);
        const note = String(adminNote || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').trim().slice(0, 300);
        const r = await Model.collection.updateOne({ _id: c._id, deletedAt: null, 'deletionRequest.status': 'pending' }, {
            $set: { 'deletionRequest.status': 'rejected', 'deletionRequest.reviewedAt': new Date(now()), 'deletionRequest.reviewedBy': adminId, 'deletionRequest.adminNote': note },
        });
        if (!r.modifiedCount) throw ApiError.notFound('Pending user deletion request not found');
        await notifyBestEffort(c._id, 'Your account stays open', note ? `We did not delete your account. ${note}` : 'We did not delete your account.');
        return { id: String(c._id), adminNote: note };
    };

    // ----------------------------------------------------------------------------------------------- bulk import
    const bulkImport = async (rows) => {
        if (!Array.isArray(rows) || !rows.length) throw ApiError.badRequest('users must be a non-empty list');
        if (rows.length > MAX_IMPORT_ROWS) throw ApiError.badRequest(`At most ${MAX_IMPORT_ROWS} rows can be imported at once`);
        const created = []; const skipped = []; const errors = [];
        const clean = [];
        const seen = new Set();
        rows.forEach((raw, index) => {
            const row = index + 1;
            try {
                if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw ApiError.badRequest('Row is not valid');
                const contact = cleanContact({ name: raw.name, email: raw.email, gender: raw.gender || '', phone: raw.phone ?? raw.mobile });
                const phone = contact.phone;
                if (seen.has(phone)) { skipped.push({ row, phone, reason: 'Duplicate phone number in this file' }); return; }
                seen.add(phone);
                const cc = String(raw.countryCode ?? '').trim();
                clean.push({ row, doc: { ...contact, phone, countryCode: /^\+\d{1,4}$/.test(cc) ? cc : '+91' } });
            } catch (err) {
                if (!(err instanceof ApiError)) throw err;
                errors.push({ row, phone: String(raw?.phone ?? raw?.mobile ?? '').slice(0, 20), message: err.message });
            }
        });
        const existing = new Set((await Model.find({ phone: { $in: clean.map((c) => c.doc.phone) }, deletedAt: null }).select('phone').lean()).map((e) => e.phone));
        const fresh = [];
        for (const c of clean) {
            if (existing.has(c.doc.phone)) skipped.push({ row: c.row, phone: c.doc.phone, reason: 'Phone number is already registered' });
            else fresh.push(c);
        }
        for (const c of fresh) {
            try {
                const doc = await Model.create({ ...c.doc, isVerified: false, referralCode: newReferralCode() });
                created.push(String(doc._id));
            } catch (err) {
                if (err?.code === 11000) skipped.push({ row: c.row, phone: c.doc.phone, reason: 'Phone number is already registered' });
                else errors.push({ row: c.row, phone: c.doc.phone, message: 'Could not save this row' });
            }
        }
        return { created_count: created.length, skipped_count: skipped.length, error_count: errors.length, created, skipped, errors };
    };

    // ----------------------------------------------------------------------------------------------- rides / wallet
    const rides = async (id, { page, limit }) => {
        const c = await load(id, { includeDeleted: true });
        const { results, total } = await passengerRides.list(String(c._id), { page, limit });
        return { results, total };
    };

    const subscriptions = async (id) => { await load(id); return { results: [] }; }; // passenger subscriptions arrive with Promotions

    const walletHistory = async (id, { page, limit, skip }) => {
        const c = await load(id, { includeDeleted: true });
        const [{ rows, total }, balance] = await Promise.all([listMoves(c._id, { skip, limit }), getBalance(c._id)]);
        const results = rows.map((t) => {
            const isCredit = (t.kind || (t.type === 'deduction' ? 'debit' : 'credit')) === 'credit';
            return {
                _id: String(t._id), amount: isCredit ? Number(t.amount) : -Number(t.amount), kind: isCredit ? 'credit' : 'debit',
                transaction_alias: t.metadata?.source === 'admin_adjust' ? (isCredit ? 'ADMIN_CREDIT' : 'ADMIN_DEBIT') : String(t.type || '').toUpperCase(),
                remarks: t.description || t.title || '', status: t.status || 'Completed', createdAt: t.createdAt || null,
            };
        });
        return { results, total, wallet_balance: balance, page, limit };
    };

    /**
     * Credit or debit a passenger's wallet. One keyed move on the wallet plus a balanced ledger posting; a repeat of the same
     * `requestId` does nothing the second time. A debit never takes the balance below zero.
     */
    const adjustWallet = async (id, { amount, type, remarks, requestId }, adminId) => {
        const c = await load(id);
        const paise = toPaise(amount);
        if (!Number.isFinite(Number(amount)) || paise <= 0) throw ApiError.badRequest('Amount must be more than zero');
        if (paise > MAX_ADJUST_RUPEES * 100) throw ApiError.badRequest(`Amount cannot be more than ${MAX_ADJUST_RUPEES} rupees at once`);
        if (type !== 'credit' && type !== 'debit') throw ApiError.badRequest('payment_type must be credit or debit');
        const note = String(remarks || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').trim().slice(0, 200) || `Admin ${type} adjustment`;
        const key = `taxi-admin-adjust:${c._id}:${requestId || crypto.randomUUID()}`;
        const rupees = paise / 100;
        const details = { title: type === 'credit' ? 'Added by support' : 'Deducted by support', description: note, metadata: { source: 'admin_adjust', by: adminId, remarks: note } };
        const moved = type === 'credit'
            ? await credit(c._id, rupees, { referenceKey: key, type: 'addition', ...details })
            : await debit(c._id, rupees, { referenceKey: key, ...details });
        await postEntries(key, 'customer.admin_adjust', type === 'credit'
            ? [{ account: 'platform', accountId: null, direction: 'debit', amountPaise: paise }, { account: 'customer', accountId: c._id, direction: 'credit', amountPaise: paise }]
            : [{ account: 'customer', accountId: c._id, direction: 'debit', amountPaise: paise }, { account: 'platform', accountId: null, direction: 'credit', amountPaise: paise }],
        { meta: { by: adminId, remarks: note } });
        if (moved.applied) await notifyBestEffort(c._id, type === 'credit' ? 'Money added to your wallet' : 'Money deducted from your wallet', `${rupees} rupees. ${note}`);
        return { applied: moved.applied, alreadyApplied: moved.duplicate, balance: moved.balance, amount: rupees, type, key };
    };

    return { list, get, create, update, setActive, remove, deletionRequests, approveDeletion, rejectDeletion, bulkImport, rides, subscriptions, walletHistory, adjustWallet, MAX_IMPORT_ROWS };
};
