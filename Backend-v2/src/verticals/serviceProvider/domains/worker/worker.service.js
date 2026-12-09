import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { config as defaultConfig } from '../../../../platform/config/env.js';
import { otp as defaultOtp, phoneProofs as defaultProofs, normalizePhone } from '../../../../core/otp/otp.js';
import { sessions as defaultSessions } from '../../../../core/auth/sessions.js';
import { verifyRefreshToken } from '../../../../core/auth/token.js';
import { privateLink } from '../../../../core/files/storage.js';
import { SVWorker } from './worker.model.js';
import { bankSchema } from './bank.schema.js';
import { SVCategory, SVService } from '../catalog/catalog.models.js';
import { getSettings } from '../settings/settings.model.js';
import { images as defaultImages } from './images.js';
import { registrationDrafts, signDraftToken } from '../../../../core/registrationDrafts/registrationDrafts.js';
import { getBalancePaise } from '../../../../core/wallet/wallet.js';
import { PayoutRequest } from '../../../../core/wallet/payout.js';
import { SVBooking, HOLDING } from '../booking/booking.model.js';

/**
 * A worker's own account: sign-in by phone code, sign-up, profile, the services they give, closing the account.
 * The worker id always comes from the token.
 *
 *   request-otp   answers the same whether or not the number has an account
 *   verify-otp    proves the phone, and only THEN says what the number is:
 *                   unknown           -> { needsRegistration: true }                       (a proof is granted so sign-up is allowed once)
 *                   waiting / turned away, or some document turned away
 *                                     -> { pendingApproval: true, ... rejectedDocuments }  (no tokens; a proof is granted when the
 *                                                                                           worker has something to send again)
 *                   approved          -> { accessToken, refreshToken, user }
 *   register      needs that proof; stores the documents privately; the worker is `pending` until an admin approves.
 *   reverify      the same proof lets a turned-away worker (or one with a rejected document) send the form again.
 *
 * Which documents are asked for comes from the admin's settings (Settings > Worker documents), not from this file.
 */
export const PURPOSE = Object.freeze({ login: 'worker-login', register: 'worker-register' });
const MAX_TOKENS = 10;

const PHONE = z.union([z.string(), z.number()]).transform((v) => normalizePhone(v)).refine((v) => v !== null, 'Enter a valid phone number');
const EMAIL = z.union([z.literal(''), z.string().trim().toLowerCase().email().max(254)]);
const commonFields = {
    name: z.string().trim().min(2, 'Enter your name').max(80),
    email: EMAIL.optional(),
    address: z.string().trim().min(3, 'Enter your address').max(300),
    city: z.string().trim().min(2, 'Enter your city').max(100),
};
const registerSchema = z.object({ phone: PHONE, ...commonFields, acceptTerms: z.union([z.literal(true), z.literal('true'), z.literal('1')], { message: 'Accept the terms to continue' }) }).strip();
const updateSchema = z.object({ name: commonFields.name, email: EMAIL, address: commonFields.address, city: commonFields.city }).partial().strip();

/** The bank details of a sign-up form (flat multipart fields bankHolderName, bankAccountNumber, bankIfsc, bankUpiId). Required. */
const readBank = (body = {}) => {
    const r = bankSchema.safeParse({ holderName: body.bankHolderName, accountNumber: body.bankAccountNumber, ifsc: body.bankIfsc, upiId: body.bankUpiId });
    if (!r.success) {
        const i = r.error.issues[0];
        const field = { holderName: 'bankHolderName', accountNumber: 'bankAccountNumber', ifsc: 'bankIfsc', upiId: 'bankUpiId' }[i.path[0]] || 'bank';
        // an absent field says what to do, not that a string was expected
        const msg = i.code === 'invalid_type' ? ({ holderName: 'Enter the account holder name', accountNumber: 'Enter the account number', ifsc: 'Enter the IFSC code' }[i.path[0]] || i.message) : i.message;
        throw ApiError.badRequest(msg, { code: 'BANK_INVALID', details: { field } });
    }
    return r.data;
};

/** A list sent as an array, a JSON string, a comma list, or a repeated field. */
const listOf = (v) => {
    if (Array.isArray(v)) return v.map(String);
    if (typeof v !== 'string' || !v.trim()) return [];
    try { const p = JSON.parse(v); if (Array.isArray(p)) return p.map(String); } catch { /* not JSON */ }
    return v.split(',').map((x) => x.trim()).filter(Boolean);
};

const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);
const oid = (v) => new mongoose.Types.ObjectId(String(v));

const parse = (schema, input) => {
    const r = schema.safeParse(input ?? {});
    if (!r.success) throw ApiError.badRequest(`${r.error.issues[0].path.length ? `${r.error.issues[0].path.join('.')}: ` : ''}${r.error.issues[0].message}`);
    return r.data;
};

export const ratingOf = (w) => (w.ratingCount > 0 ? Math.round((w.ratingSum / w.ratingCount) * 10) / 10 : null);

/** What the worker's own app sees. Documents show their state, never the file. */
export const toWorkerProfile = (w) => ({
    id: String(w._id), name: w.name, phone: w.phone, email: w.email || '', address: w.address || '', city: w.city || '',
    profilePhoto: w.profilePhoto || '', status: w.status, rejectionReason: w.rejectionReason || '',
    serviceIds: (w.serviceIds || []).map(String), isOnline: !!w.isOnline,
    rating: ratingOf(w), ratingCount: w.ratingCount || 0,
    documents: (w.documents || []).map((d) => ({ key: d.key, label: d.label, status: d.status, rejectionReason: d.rejectionReason || '', uploaded: !!d.file })),
});

export const rejectedDocsOf = (w) => (w.documents || []).filter((d) => d.status === 'rejected').map((d) => ({ key: d.key, label: d.label, reason: d.rejectionReason || '' }));

export const createWorkerAccount = ({
    otp = defaultOtp, proofs = defaultProofs, sessions = defaultSessions, config = defaultConfig, images = defaultImages, Worker = SVWorker,
    now = () => new Date(),
} = {}) => {
    const load = async (id) => {
        const w = await Worker.findOne({ _id: oid(id), deletedAt: null });
        if (!w) throw ApiError.notFound('Account not found');
        return w;
    };

    const saveToken = async (id, token) => {
        if (typeof token !== 'string' || !token.trim() || token.length > 4096) return;
        await Worker.updateOne({ _id: id }, { $pull: { fcmTokens: token } });
        await Worker.updateOne({ _id: id }, { $push: { fcmTokens: { $each: [token], $slice: -MAX_TOKENS } } });
    };

    const removeToken = async (id, token) => { if (token) await Worker.updateOne({ _id: id }, { $pull: { fcmTokens: token } }); };

    // ---------------------------------------------------------------- what the sign-up form shows
    /** Public: the documents to ask for and the services to choose from (grouped by category). No account needed. */
    const onboardingConfig = async () => {
        const [settings, categories, services] = await Promise.all([
            getSettings(),
            SVCategory.find({ status: 'active', deletedAt: null }).sort({ sortOrder: 1, name: 1 }).lean(),
            SVService.find({ status: 'active', deletedAt: null }).sort({ sortOrder: 1, name: 1 }).lean(),
        ]);
        const active = new Set(categories.map((c) => String(c._id)));
        return {
            documents: (settings.workerDocuments || []).filter((d) => d.active !== false).map((d) => ({ key: d.key, label: d.label, required: !!d.required })),
            categories: categories.map((c) => ({
                id: String(c._id), name: c.name, image: c.image || '',
                services: services.filter((s) => String(s.categoryId) === String(c._id) && active.has(String(s.categoryId)))
                    .map((s) => ({ id: String(s._id), name: s.name, image: s.image || '', price: s.pricePaise / 100, durationMinutes: s.durationMinutes })),
            })).filter((c) => c.services.length > 0),
        };
    };

    // ---------------------------------------------------------------- sign-in
    const requestOtp = (phone) => otp.request(PURPOSE.login, phone, { length: 6 });

    const verifyOtp = async (rawPhone, code, { fcmToken } = {}) => {
        const { phone } = await otp.verify(PURPOSE.login, rawPhone, code);
        const w = await Worker.findOne({ phone, deletedAt: null }).lean();
        if (!w || w.status === 'deactivated') {
            await proofs.grant(PURPOSE.register, phone);
            return { needsRegistration: true, phone, draftToken: signDraftToken('worker', phone, config) }; // opens the saved half-filled sign-up (core/registrationDrafts)
        }
        if (w.status === 'pending' || w.status === 'rejected') {
            const rejectedDocuments = rejectedDocsOf(w);
            const canSendAgain = w.status === 'rejected' || rejectedDocuments.length > 0;
            if (canSendAgain) await proofs.grant(PURPOSE.register, phone);
            if (fcmToken) await saveToken(w._id, fcmToken).catch(() => {}); // an applicant checking in: the decision on the application can reach this phone
            return {
                pendingApproval: true, isRejected: w.status === 'rejected', phone, rejectionReason: w.rejectionReason || '', rejectedDocuments,
                message: w.status === 'rejected' ? 'Your application was not approved.' : rejectedDocuments.length ? 'Some documents need to be sent again.' : 'Your application is under review. We will let you know once it is approved.',
                worker: toWorkerProfile(w),
            };
        }
        if (w.status === 'suspended') throw ApiError.forbidden('Your account is suspended. Please contact support.');
        const tokens = await sessions.issue({ userId: w._id, role: 'WORKER' });
        if (fcmToken) await saveToken(w._id, fcmToken);
        return { ...tokens, user: toWorkerProfile(w) };
    };

    const accountCheck = async ({ userId, role }) => {
        if (role !== 'WORKER') throw ApiError.unauthorized('Invalid or expired refresh token');
        const w = await Worker.findById(userId).select('status deletedAt').lean();
        if (!w || w.deletedAt || w.status !== 'approved') throw ApiError.unauthorized('This account is no longer active');
    };
    const refresh = (refreshToken) => sessions.refresh(refreshToken, { check: accountCheck }).then(({ accessToken, refreshToken: rt }) => ({ accessToken, refreshToken: rt }));

    const logout = async (refreshToken, { fcmToken } = {}) => {
        const revoked = await sessions.revoke(refreshToken);
        let who = null;
        try { who = verifyRefreshToken(refreshToken, config); } catch { /* an expired token still logs out */ }
        if (revoked && fcmToken && typeof fcmToken === 'string' && who?.userId && String(who.role).toUpperCase() === 'WORKER') {
            await Worker.updateOne({ _id: who.userId }, { $pull: { fcmTokens: fcmToken } });
        }
        // Signing out means "no new jobs": the worker must not stay online (and be offered jobs) with nobody signed in.
        if (revoked && who?.userId && String(who.role).toUpperCase() === 'WORKER') {
            await Worker.updateOne({ _id: who.userId, isOnline: true }, { $set: { isOnline: false } });
        }
    };

    // ---------------------------------------------------------------- sign-up
    /** The services a worker may pick: active, not removed, in an active category. Returns their ids as ObjectIds. */
    const checkServices = async (raw) => {
        const ids = [...new Set(listOf(raw))];
        if (!ids.length) throw ApiError.badRequest('Choose at least one service you give');
        if (ids.length > 100 || ids.some((i) => !isId(i))) throw ApiError.badRequest('One of the chosen services is not valid');
        const found = await SVService.find({ _id: { $in: ids.map(oid) }, status: 'active', deletedAt: null }).select('categoryId').lean();
        const cats = new Set((await SVCategory.find({ _id: { $in: found.map((s) => s.categoryId) }, status: 'active', deletedAt: null }).select('_id').lean()).map((c) => String(c._id)));
        const good = found.filter((s) => cats.has(String(s.categoryId))).map((s) => String(s._id));
        if (good.length !== ids.length) throw ApiError.badRequest('One of the chosen services is no longer available. Please choose again.', { code: 'SERVICE_UNAVAILABLE' });
        return good.map(oid);
    };

    /** Reads every document the admin asked for from the form (a file under `doc_<key>` or a reference under the same name). */
    const readDocuments = async (body, files, askedFor, current = []) => {
        const out = [];
        for (const d of askedFor) {
            const field = `doc_${d.key}`;
            const had = current.find((c) => c.key === d.key);
            const file = await images.one({ files, field, ref: body[field], visibility: 'private', folder: 'worker-docs', current: had?.file ? [had.file] : [] });
            if (file) out.push({ key: d.key, label: d.label, file, status: had && file === had.file ? had.status : 'pending', rejectionReason: had && file === had.file ? had.rejectionReason : '', uploadedAt: had && file === had.file ? had.uploadedAt : now() });
        }
        return out;
    };

    const askedFor = async () => (await getSettings()).workerDocuments.filter((d) => d.active !== false);

    const register = async (rawBody, files = []) => {
        const f = parse(registerSchema, rawBody);
        // where withdrawals go is asked for at sign-up; checked BEFORE the phone proof is used up, so a typo does not cost a new code
        const bank = readBank(rawBody);
        if (!(await proofs.consume(PURPOSE.register, f.phone))) throw ApiError.forbidden('Verify your phone number with the code first.', { code: 'PHONE_NOT_VERIFIED' });
        if (await Worker.exists({ phone: f.phone, deletedAt: null, status: { $ne: 'deactivated' } })) throw ApiError.conflict('This phone number is already registered. Sign in instead.', { code: 'ALREADY_REGISTERED' });
        const asked = await askedFor();
        const serviceIds = await checkServices(rawBody.serviceIds);
        const profilePhoto = await images.one({ files, field: 'profilePhoto', ref: rawBody.profilePhoto, visibility: 'public', folder: 'worker-photo' });
        if (!profilePhoto) throw ApiError.badRequest('A profile photo is required');
        const documents = await readDocuments(rawBody, files, asked);
        const missing = asked.filter((d) => d.required && !documents.some((x) => x.key === d.key));
        if (missing.length) throw ApiError.badRequest(`Please add: ${missing.map((d) => d.label).join(', ')}`, { code: 'DOCUMENTS_MISSING' });
        try {
            // a closed account (deletedAt set) does not count: the unique phone index only covers live accounts
            const w = await Worker.create({ name: f.name, phone: f.phone, email: f.email || '', address: f.address, city: f.city, profilePhoto, documents, serviceIds, bank: { ...bank, updatedAt: now() }, status: 'pending' });
            await registrationDrafts.clear('worker', f.phone).catch(() => {}); // the half-filled form is no longer needed
            // the phone's push address is kept from the application on, so the admin's decision can reach this phone before the first approved sign-in
            if (typeof rawBody.fcmToken === 'string' && rawBody.fcmToken.trim()) await saveToken(w._id, rawBody.fcmToken.trim()).catch(() => {});
            return { worker: toWorkerProfile(w.toObject()) };
        } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('This phone number is already registered. Sign in instead.', { code: 'ALREADY_REGISTERED' });
            throw err;
        }
    };

    /** A turned-away worker (or one with a rejected document) sends the form again. Same phone proof as sign-up. */
    const reverify = async (rawBody, files = []) => {
        const phone = parse(z.object({ phone: PHONE }).strip(), rawBody).phone;
        const w = await Worker.findOne({ phone, deletedAt: null, status: { $in: ['pending', 'rejected'] } });
        if (!w) throw ApiError.notFound('No application found for this number');
        if (!(await proofs.consume(PURPOSE.register, phone))) throw ApiError.forbidden('Verify your phone number with the code first.', { code: 'PHONE_NOT_VERIFIED' });
        const asked = await askedFor();
        const fields = parse(updateSchema, rawBody);
        const incoming = await readDocuments(rawBody, files, asked, w.documents);
        const merged = [...w.documents.filter((d) => !incoming.some((i) => i.key === d.key)), ...incoming];
        const stillRejected = merged.filter((d) => d.status === 'rejected');
        if (stillRejected.length) throw ApiError.badRequest(`Please send again: ${stillRejected.map((d) => d.label || d.key).join(', ')}`, { code: 'DOCUMENTS_REJECTED' });
        const missing = asked.filter((d) => d.required && !merged.some((x) => x.key === d.key));
        if (missing.length) throw ApiError.badRequest(`Please add: ${missing.map((d) => d.label).join(', ')}`, { code: 'DOCUMENTS_MISSING' });
        const set = { ...fields, documents: merged, status: 'pending', rejectionReason: '' };
        if (rawBody.serviceIds !== undefined) set.serviceIds = await checkServices(rawBody.serviceIds);
        const photo = await images.one({ files, field: 'profilePhoto', ref: rawBody.profilePhoto, visibility: 'public', folder: 'worker-photo', current: w.profilePhoto ? [w.profilePhoto] : [] });
        if (photo) set.profilePhoto = photo;
        await Worker.updateOne({ _id: w._id }, { $set: set });
        if (typeof rawBody.fcmToken === 'string' && rawBody.fcmToken.trim()) await saveToken(w._id, rawBody.fcmToken.trim()).catch(() => {});
        return { worker: toWorkerProfile((await Worker.findById(w._id).lean())) };
    };

    // ---------------------------------------------------------------- the signed-in worker
    const profile = async (id) => toWorkerProfile((await load(id)).toObject());

    const update = async (id, rawBody, files = []) => {
        const w = await load(id);
        const set = parse(updateSchema, rawBody);
        const photo = await images.one({ files, field: 'profilePhoto', ref: rawBody.profilePhoto, visibility: 'public', folder: 'worker-photo', current: w.profilePhoto ? [w.profilePhoto] : [] });
        if (photo) set.profilePhoto = photo;
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        await Worker.updateOne({ _id: w._id }, { $set: set });
        return profile(id);
    };

    /** The worker changes the services they give (e.g. adds a service the admin created later). At least one must remain. */
    const setServices = async (id, raw) => {
        const w = await load(id);
        const serviceIds = await checkServices(raw);
        await Worker.updateOne({ _id: w._id }, { $set: { serviceIds } });
        return profile(id);
    };

    /**
     * A worker closes their own account: no more tokens, and the number is free for a new sign-up.
     * Refused (409, `details.code` says why) while anything is still open, so nobody walks away from money or a job by signing up again:
     * a job in hand, a finished job whose payment is not recorded, money owed to the platform, a withdrawal not yet paid, or money left
     * in the wallet (withdraw it first).
     */
    const deleteAccount = async (id) => {
        const w = await load(id);
        const rupees = (p) => `Rs ${(p / 100).toFixed(2).replace(/\.00$/, '')}`;
        const refuse = (code, message) => { throw ApiError.conflict(message, { code, details: { code } }); };
        if (await SVBooking.exists({ workerId: w._id, status: { $in: HOLDING } })) refuse('JOB_IN_HAND', 'Finish or give back the job you have before closing your account.');
        if (await SVBooking.exists({ workerId: w._id, 'payment.status': 'pending', $or: [{ status: 'completed' }, { status: 'cancelled', finalPaise: { $gt: 0 } }] })) {
            refuse('PAYMENT_PENDING', 'A finished job is still waiting for its payment. Record the payment before closing your account.');
        }
        const due = w.duePaise || 0;
        if (due > 0) refuse('DUES_OWED', `You still owe the platform ${rupees(due)}. Clear it before closing your account.`);
        if (await PayoutRequest.exists({ ownerType: 'WORKER', ownerId: w._id, status: { $in: ['pending', 'approved'] } })) {
            refuse('WITHDRAWAL_OPEN', 'A withdrawal is still being processed. Close your account after it is paid.');
        }
        const balance = await getBalancePaise('WORKER', w._id);
        if (balance > 0) refuse('BALANCE_LEFT', `You have ${rupees(balance)} in your wallet. Withdraw it before closing your account.`);
        await Worker.updateOne({ _id: w._id }, { $set: { status: 'deactivated', deletedAt: now(), isOnline: false, fcmTokens: [] } });
        await sessions.revokeAll(w._id, 'WORKER');
        return null;
    };

    return { saveToken, removeToken, onboardingConfig, requestOtp, verifyOtp, refresh, logout, register, reverify, profile, update, setServices, deleteAccount, privateLink };
};
