import jwt from 'jsonwebtoken';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { config as defaultConfig } from '../../../../platform/config/env.js';
import { detectZoneId } from '../../../../core/zones/geo.js';
import { QCSeller } from '../restaurants/restaurant.model.js';
import { QCZone } from '../admin/pricingConfig.models.js';
import { AUTH_PURPOSE } from '../auth/foodAuth.service.js';
import { DEFAULT_STORE_TYPE, normalizeStoreTypeInput, sellsFood } from '../shared/storeType.js';
import { getDocumentSettings, askedDocuments, readExtraDocuments, missingDocument, isBuiltin, whatToFix, extraDocumentsView, extrasToSend } from '../../../../core/partners/partnerDocuments.js';
import { findReferrer } from './restaurantReferral.js';
import { keyFromReference, privateLink } from '../../../../core/files/storage.js';
import { tellAdmins } from '../admin/lib/adminNotice.js';
import { registrationDrafts, signDraftToken } from '../../../../core/registrationDrafts/registrationDrafts.js';
import { DOC_GROUPS, GROUPS, groupOfField, rejectedGroups, checksView, resetGroups } from '../../../../core/partners/documentChecks.js';
import { normalizePartnerType, partnerTypeOfSeller, partnerStateOf, evaluateApplication, assertApplicationComplete } from '../shared/partnerOnboarding.js';

/**
 * Partner sign-up for Quick Commerce stores: one phone check that says where the partner stands, then the application.
 *
 *   new       no store on this number         -> fill in the application
 *   pending   applied, waiting for review     -> see what is still missing, update it
 *   rejected  turned down, with a reason      -> fix and resubmit
 *   approved  live                            -> signed in as normal (tokens)
 *
 * Every state except approved gets an ONBOARDING token instead of a session. It is signed with a secret derived from, but different to, the
 * access-token secret, so it cannot be presented anywhere a store session is accepted: it opens the application endpoints and nothing else.
 * The phone inside it is the one the code proved, which is why the application never trusts a phone number from the request body.
 */
const ONBOARDING_TTL = '6h';
const last10Of = (phone) => String(phone || '').replace(/\D/g, '').slice(-10);
const TYPE_LABEL = { store: 'store' };
const bad = (m) => ApiError.badRequest(m);
const str = (v) => (v === undefined || v === null ? undefined : String(v).trim());

export const createPartnerOnboarding = ({ foodAuth, config = defaultConfig, Restaurant = QCSeller, Zone = QCZone } = {}) => {
    const secret = () => `${config.auth?.accessSecret || config.jwtAccessSecret || config.auth?.refreshSecret}:partner-onboarding`;
    const signToken = ({ phone, type }) => jwt.sign({ purpose: 'partner_onboarding', phone: last10Of(phone), type }, secret(), { expiresIn: ONBOARDING_TTL });
    const readToken = (token) => {
        try {
            const d = jwt.verify(String(token || ''), secret());
            if (d?.purpose !== 'partner_onboarding' || !d.phone) throw new Error('wrong purpose');
            return { phone: d.phone, type: normalizePartnerType(d.type) };
        } catch { throw ApiError.unauthorized('Your sign-up session has expired. Verify your phone number again.'); }
    };

    const typeOrThrow = (raw) => {
        const type = normalizePartnerType(raw);
        if (!type) throw bad('Choose Store.');
        if (type === 'restaurant') throw bad('Restaurants sign up through the restaurant partner login.');
        return type;
    };
    const sellerByPhone = async (phone) => {
        const rows = await Restaurant.find({ ownerPhoneLast10: last10Of(phone), deletedAt: null }).sort({ createdAt: -1 }).lean();
        return rows.find((r) => r.status === 'approved') || rows[0] || null;
    };

    /** 'login' is for a number that already has a store, 'register' for one that does not; checked BEFORE a code is sent, so nobody spends one on the wrong page. */
    const assertPurposeFits = async (phone, type, rawPurpose) => {
        const purpose = ['login', 'register'].includes(String(rawPurpose || '').toLowerCase()) ? String(rawPurpose).toLowerCase() : '';
        if (!purpose) return;
        const seller = await sellerByPhone(phone);
        if (purpose === 'register' && seller) {
            const actual = partnerTypeOfSeller(seller);
            throw bad(actual === type ? `This number is already registered as a ${TYPE_LABEL[type]}. Sign in instead.` : `This number is already registered as a ${TYPE_LABEL[actual] || 'partner'}. Use a different number.`);
        }
        if (purpose === 'login' && !seller) throw bad(`No ${TYPE_LABEL[type]} is registered on this number. Register first.`);
    };

    /** What the partner sees about their own application, for the form and the status page. */
    /** The admin's document list for a turned-down store (what it has to send again); nothing for any other. */
    const askedFor = async (seller) => (seller?.status === 'rejected' ? askedDocuments(await getDocumentSettings('qc'), { sellsFood: sellsFood(seller.storeType) }) : []);

    const describe = (seller, type, asked = []) => {
        const s = seller || null;
        const checklist = evaluateApplication(type, s || {});
        if (!s) return { application: null, checklist };
        const fix = whatToFix(rejectedGroups(s.documentChecks), s.extraDocuments, GROUPS);
        const { groups: toFix, explicit } = fix;
        const extrasToFix = explicit ? extrasToSend(fix, asked, s.extraDocuments) : fix.extras; // a document the admin made required after this applied is asked too
        const loc = s.location || {};
        const coords = Array.isArray(loc.coordinates) ? loc.coordinates : [];
        return {
            application: {
                documentChecks: checksView(s.documentChecks), toFix, explicit,
                extraDocuments: extraDocumentsView(s.extraDocuments, privateLink), extrasToFix, // the documents the admin added to the sign-up list
                id: String(s._id), status: s.status, rejectionReason: s.status === 'rejected' ? (s.rejectionReason || '') : '', submittedAt: s.applicationSubmittedAt || s.createdAt || null,
                storeType: s.storeType, restaurantName: s.restaurantName || '', ownerName: s.ownerName || '', ownerEmail: s.ownerEmail || '', ownerPhone: s.ownerPhone || '',
                addressLine1: loc.addressLine1 || s.addressLine1 || '', addressLine2: loc.addressLine2 || s.addressLine2 || '', area: loc.area || s.area || '', city: loc.city || s.city || '',
                state: loc.state || s.state || '', pincode: loc.pincode || s.pincode || '', landmark: loc.landmark || s.landmark || '', formattedAddress: loc.formattedAddress || '',
                latitude: coords.length === 2 ? coords[1] : null, longitude: coords.length === 2 ? coords[0] : null, zoneId: s.zoneId ? String(s.zoneId) : '',
                panNumber: s.panNumber || '', nameOnPan: s.nameOnPan || '', panImage: privateLink(s.panImage) || '', gstRegistered: s.gstRegistered === true, gstNumber: s.gstNumber || '', gstImage: privateLink(s.gstImage) || '',
                fssaiNumber: s.fssaiNumber || '', fssaiExpiry: s.fssaiExpiry ? new Date(s.fssaiExpiry).toISOString().slice(0, 10) : '', fssaiImage: privateLink(s.fssaiImage) || '',
                description: s.description || '', profileImage: s.profileImage || '', primaryContactNumber: s.primaryContactNumber || '', bankName: s.bankName || '', accountType: s.accountType || '',
                storeFrontImage: s.storePhotos?.front || '',
                storeInsideImage: s.storePhotos?.inside || '', storeSignboardImage: s.storePhotos?.signboard || '', accountHolderName: s.accountHolderName || '', accountNumber: s.accountNumber || '',
                ifscCode: s.ifscCode || '', upiId: s.upiId || '',
                openingTime: s.openingTime || '', closingTime: s.closingTime || '', estimatedDeliveryTime: s.estimatedDeliveryTime || '', pureVegRestaurant: s.pureVegRestaurant === true,
                ownerImage: s.ownerImage || '', coverImage: s.coverImage || '', galleryImages: Array.isArray(s.galleryImages) ? s.galleryImages : [], gstLegalName: s.gstLegalName || '',
            },
            checklist,
        };
    };

    // ------------------------------------------------------------------ phone check
    const requestOtp = async ({ phone, type: rawType, purpose } = {}) => {
        const type = typeOrThrow(rawType);
        if (last10Of(phone).length !== 10) throw bad('Enter a valid 10-digit mobile number.');
        await assertPurposeFits(phone, type, purpose);
        return { phone: last10Of(phone), ...(await foodAuth.restaurantRequestOtp(phone)) };
    };

    const verifyOtp = async ({ phone, otp, type: rawType, purpose, fcmToken, platform } = {}) => {
        const type = typeOrThrow(rawType);
        await assertPurposeFits(phone, type, purpose);
        // The same one-time code as the store sign-in: it is verified (and used up) here, once.
        const out = await foodAuth.restaurantVerifyOtp(phone, otp, { fcmToken, platform });
        const seller = await sellerByPhone(phone);
        if (seller && partnerTypeOfSeller(seller) !== type) {
            const actual = partnerTypeOfSeller(seller);
            return { state: 'other_type', type, existingType: actual, restaurantName: seller.restaurantName || '', message: `This number is already registered as a ${TYPE_LABEL[actual]} ("${seller.restaurantName}"). Choose that option, or use a different number.` };
        }
        const state = partnerStateOf(seller);
        const base = { state, type, phone: last10Of(phone), ...describe(seller, type, await askedFor(seller)) };
        if (state === 'approved' && out.accessToken) return { ...base, session: out };
        // draftToken (a brand-new applicant only): opens the saved half-filled sign-up form (core/registrationDrafts)
        return { ...base, onboardingToken: signToken({ phone, type }), ...(seller ? {} : { draftToken: signDraftToken('seller', last10Of(phone)) }) };
    };

    // ------------------------------------------------------------------ web login: the same email + password + code as a store, narrowed to the type
    const assertCanSignIn = (seller, type) => {
        const actual = partnerTypeOfSeller(seller);
        if (actual !== type) throw bad(`This account is a ${TYPE_LABEL[actual]}. Sign in from the ${TYPE_LABEL[actual]} login.`);
    };
    const webLoginRequestOtp = async ({ email, password, type: rawType } = {}) => {
        const type = typeOrThrow(rawType);
        const mail = String(email || '').trim().toLowerCase();
        const seller = mail ? await Restaurant.findOne({ ownerEmail: new RegExp(`^${mail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), deletedAt: null }).select('storeType').lean() : null;
        if (seller) assertCanSignIn(seller, type); // the type is only revealed to someone who also knows the email; the password is still checked below
        return foodAuth.webLoginRequestOtp(email, password);
    };
    const webLoginResendOtp = async ({ ticket, email } = {}) => foodAuth.webLoginResendOtp(ticket, email);
    const webLoginVerifyOtp = async ({ ticket, email, otp, type: rawType, fcmToken, platform } = {}) => {
        const type = typeOrThrow(rawType);
        const session = await foodAuth.webLoginVerifyOtp(ticket, email, otp, { fcmToken, platform });
        const seller = await Restaurant.findById(session.restaurant?._id || session.user?._id || session.restaurant?.id).select('storeType').lean();
        if (seller) assertCanSignIn(seller, type);
        return { state: 'approved', type, session };
    };

    // ------------------------------------------------------------------ application
    const getApplication = async (token) => {
        const { phone, type } = readToken(token);
        const seller = await sellerByPhone(phone);
        return { state: partnerStateOf(seller), type, phone, ...describe(seller, type, await askedFor(seller)) };
    };

    /** Fields an applicant may set, mapped to where they are stored. Status, commission, zone and everything an admin owns are deliberately absent. */
    const applicationUpdate = (body = {}) => {
        const set = {};
        const map = {
            restaurantName: 'restaurantName', ownerName: 'ownerName', ownerEmail: 'ownerEmail', panNumber: 'panNumber', nameOnPan: 'nameOnPan', panImage: 'panImage',
            gstNumber: 'gstNumber', gstImage: 'gstImage', fssaiNumber: 'fssaiNumber', fssaiImage: 'fssaiImage',
            storeFrontImage: 'storePhotos.front', storeInsideImage: 'storePhotos.inside', storeSignboardImage: 'storePhotos.signboard',
            accountHolderName: 'accountHolderName', accountNumber: 'accountNumber', ifscCode: 'ifscCode', upiId: 'upiId',
            description: 'description', profileImage: 'profileImage', bankName: 'bankName', accountType: 'accountType',
            ownerImage: 'ownerImage', coverImage: 'coverImage', estimatedDeliveryTime: 'estimatedDeliveryTime', gstLegalName: 'gstLegalName',
            addressLine1: 'location.addressLine1', addressLine2: 'location.addressLine2', area: 'location.area', city: 'location.city', state: 'location.state',
            pincode: 'location.pincode', landmark: 'location.landmark', formattedAddress: 'location.formattedAddress',
        };
        for (const [from, to] of Object.entries(map)) {
            const value = str(body[from]);
            if (value !== undefined) set[to] = (from === 'panNumber' || from === 'ifscCode' ? value.toUpperCase() : value).slice(0, 500);
        }
        // A document photo is kept as our own private file key (never the expiring link the upload handed out, never an outside address);
        // it is shown again as a fresh signed link.
        for (const f of ['panImage', 'gstImage', 'fssaiImage']) {
            if (body[f] === undefined || body[f] === null || body[f] === '') { delete set[f]; continue; }
            const key = keyFromReference(body[f]);
            if (!key || !key.startsWith('private/')) throw bad('Upload the document photo again.');
            set[f] = key;
        }
        const contact = last10Of(body.primaryContactNumber);
        if (body.primaryContactNumber !== undefined && body.primaryContactNumber !== '') {
            if (contact.length !== 10) throw bad('Enter a valid 10-digit contact number.');
            set.primaryContactNumber = contact;
        }
        const expiry = str(body.fssaiExpiry);
        if (expiry) {
            const d = new Date(expiry);
            if (Number.isNaN(d.getTime()) || d.getTime() <= Date.now()) throw bad('FSSAI licence has expired.');
            set.fssaiExpiry = d;
        }
        if (body.gstRegistered !== undefined) set.gstRegistered = body.gstRegistered === true || body.gstRegistered === 'true';
        if (body.pureVegRestaurant !== undefined) set.pureVegRestaurant = body.pureVegRestaurant === true || body.pureVegRestaurant === 'true';
        // Opening hours: HH:mm, and opening can't equal closing.
        for (const f of ['openingTime', 'closingTime']) {
            const v = str(body[f]);
            if (v === undefined || v === '') continue;
            if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw bad('Use 24-hour time like 09:30 for the opening and closing time.');
            set[f] = v;
        }
        if (set.openingTime && set.openingTime === set.closingTime) throw bad('Closing time cannot be the same as opening time.');
        if (Array.isArray(body.galleryImages)) set.galleryImages = body.galleryImages.map((v) => String(v || '').trim()).filter(Boolean).slice(0, 6);
        if (body.termsAccepted === true || body.termsAccepted === 'true') set.termsAcceptedAt = new Date();
        if (body.latitude !== undefined && body.longitude !== undefined) {
            const lat = Number(body.latitude); const lng = Number(body.longitude);
            if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw bad('Pick the store location on the map.');
            Object.assign(set, { 'location.type': 'Point', 'location.coordinates': [lng, lat], 'location.latitude': lat, 'location.longitude': lng });
        }
        return set;
    };
    /** Dotted $set paths applied onto a plain copy, so the checklist sees the outcome. */
    const applied = (doc, set) => {
        const out = JSON.parse(JSON.stringify(doc));
        for (const [path, value] of Object.entries(set)) {
            const parts = path.split('.');
            let cur = out;
            for (const part of parts.slice(0, -1)) { cur[part] = cur[part] && typeof cur[part] === 'object' ? cur[part] : {}; cur = cur[part]; }
            cur[parts.at(-1)] = value;
        }
        return out;
    };

    /** The zone a sign-up lands in: the one chosen, else the one containing the pin. A store outside every zone is refused: no customer could see it. */
    const zoneFor = async ({ zoneId, latitude, longitude }) => {
        if (zoneId) {
            const z = await Zone.findOne({ _id: String(zoneId), isActive: true }).select('_id').lean();
            if (!z) throw bad('That zone is not available.');
            return z._id;
        }
        const lat = Number(latitude); const lng = Number(longitude);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
            const found = detectZoneId(await Zone.find({ isActive: true }).lean(), [lng, lat]);
            if (found) return found;
        }
        throw bad('Select your zone, or pin the store inside one of our service areas.');
    };

    const submitApplication = async (token, body = {}) => {
        const { phone, type } = readToken(token);
        const seller = await sellerByPhone(phone);
        const storeType = normalizeStoreTypeInput(body.storeType) || DEFAULT_STORE_TYPE;
        const set = applicationUpdate(body);
        // the documents the admin added to the list (Settings > Partner documents): each photo is our own private file key, like PAN/GST/FSSAI
        const asked = askedDocuments(await getDocumentSettings('qc'), { sellsFood: sellsFood(seller?.storeType || storeType) });
        const privateFile = async (field) => {
            const v = body[field];
            if (v === undefined || v === null || v === '') return null;
            const key = keyFromReference(v);
            if (!key || !key.startsWith('private/')) throw bad('Upload the document photo again.');
            return key;
        };
        // a turned-down store may change only what the admin turned down (and add a document it never sent); an accepted one stays
        const fix = seller?.status === 'rejected' ? whatToFix(rejectedGroups(seller.documentChecks), seller.extraDocuments, GROUPS) : null;
        const had = seller?.extraDocuments || [];
        const open = asked.filter((d) => !fix || !fix.explicit || fix.extras.includes(d.key) || !had.some((x) => x.key === d.key));
        const read = await readExtraDocuments(body, open, privateFile, had);
        if (fix?.explicit) {
            for (const key of fix.extras) {
                const before = had.find((x) => x.key === key);
                const now = read.find((x) => x.key === key);
                if (before && (!now || now === before)) throw ApiError.badRequest(`Send the corrected ${before.label} first. It was not approved${before.rejectionReason ? `: ${before.rejectionReason}` : '.'}`, { code: 'DOCUMENT_NOT_FIXED' });
            }
        }
        const extraDocuments = [...had.filter((x) => !read.some((e) => e.key === x.key)), ...read];
        if (read.length) set.extraDocuments = extraDocuments;
        const docMissing = missingDocument(asked.filter((d) => !isBuiltin(d.key)), { extraDocuments });
        if (docMissing) throw bad(`${docMissing}.`);

        if (!seller) {
            const name = str(body.restaurantName); const owner = str(body.ownerName);
            if (!name || name.length < 2) throw bad('Enter the store name.');
            if (!owner || owner.length < 2) throw bad('Enter the owner name.');
            if (!set.termsAcceptedAt) throw bad('Accept the Terms & Conditions and Privacy Policy to register.');
            const draft = applied({ storeType, ownerPhone: phone, primaryContactNumber: phone }, { restaurantName: name, ownerName: owner, ...set });
            // What is missing is reported before the zone, so the applicant hears everything to fix first; then the store must land in a zone.
            assertApplicationComplete(type, draft);
            // Where the store is (address, pin, zone) belongs to its outlet, filled in after sign-up; a pin or zone sent now is still honoured.
            const hasPlace = body.zoneId || (body.latitude !== undefined && body.longitude !== undefined);
            const zoneId = hasPlace ? await zoneFor({ zoneId: body.zoneId, latitude: body.latitude, longitude: body.longitude }) : undefined;
            // An unknown referral code is refused (a typo would cost the friend their reward); the code is stored and paid when an admin approves.
            let referredBy;
            const code = str(body.referralCode);
            if (code) {
                const ref = await findReferrer(code, { Restaurant });
                if (!ref) throw ApiError.badRequest('That referral code is not valid. Check it, or leave it empty.', { code: 'INVALID_REFERRAL' });
                referredBy = ref._id;
            }
            const doc = { ...(referredBy ? { referredBy } : {}), restaurantName: name, ownerName: owner, ownerPhone: phone, primaryContactNumber: phone, storeType, ...(zoneId ? { zoneId } : {}), status: 'pending', applicationSubmittedAt: new Date(), pureVegRestaurant: false };
            for (const [path, value] of Object.entries(set)) {
                const parts = path.split('.'); let cur = doc;
                for (const part of parts.slice(0, -1)) { cur[part] = cur[part] && typeof cur[part] === 'object' ? cur[part] : {}; cur = cur[part]; }
                cur[parts.at(-1)] = value;
            }
            if (!doc.accountHolderName) doc.accountHolderName = owner;
            let created;
            try { created = await Restaurant.create(doc); } catch (err) {
                if (err?.code === 11000) throw ApiError.conflict('A store with this name and phone number is already registered.', { code: 'ALREADY_REGISTERED' });
                throw err;
            }
            // the phone's push address is kept from the application on, so the admin's decision reaches it before the first approved sign-in
            if (typeof body?.fcmToken === 'string' && body.fcmToken.trim()) {
                await Restaurant.updateOne({ _id: created._id }, { $addToSet: { fcmTokenMobile: body.fcmToken.trim().slice(0, 4096) } }).catch(() => {});
            }
            await tellAdmins('store', { name: created.restaurantName, zoneId: created.zoneId, entityId: created._id });
            await registrationDrafts.clear('seller', last10Of(phone)).catch(() => {}); // the half-filled form is no longer needed
            return getApplication(token);
        }

        if (partnerTypeOfSeller(seller) !== type) throw bad('This number is registered for a different kind of store.');
        if (seller.status === 'approved') throw bad('This store is already approved. Update its details from the partner app.');

        if (body.zoneId !== undefined || set['location.coordinates']) {
            const coords = set['location.coordinates'] || seller.location?.coordinates || [];
            set.zoneId = await zoneFor({ zoneId: body.zoneId, latitude: coords[1], longitude: coords[0] });
        }
        // A resubmitting applicant may still add the code that brought them, once (never replaced, never for themselves).
        const code = str(body.referralCode);
        if (code) {
            const ref = await findReferrer(code, { Restaurant });
            if (!ref) throw ApiError.badRequest('That referral code is not valid. Check it, or leave it empty.', { code: 'INVALID_REFERRAL' });
            if (!seller.referredBy && String(ref._id) !== String(seller._id)) set.referredBy = ref._id;
        }
        // Only the documents the admin turned down can change: one the admin accepted is never touched, whatever is sent. A named document must really be corrected.
        const { groups: fixGroups, explicit } = fix || whatToFix(rejectedGroups(seller.documentChecks), seller.extraDocuments, GROUPS);
        let checks = seller.documentChecks;
        if (seller.status === 'rejected') {
            for (const key of Object.keys(set)) { const g = groupOfField(key); if (g && !fixGroups.includes(g)) delete set[key]; }
            const same = (key) => (key === 'fssaiExpiry' ? (seller[key] ? new Date(seller[key]).toISOString().slice(0, 10) : '') === new Date(set[key]).toISOString().slice(0, 10) : seller[key] === set[key]);
            const changed = new Set(Object.keys(set).filter((key) => groupOfField(key) && !same(key)).map(groupOfField));
            if (explicit) {
                for (const g of fixGroups) {
                    if (!changed.has(g)) throw ApiError.badRequest(`Send the corrected ${DOC_GROUPS[g].label} first. It was not approved${seller.documentChecks?.[g]?.reason ? `: ${seller.documentChecks[g].reason}` : '.'}`, { code: 'DOCUMENT_NOT_FIXED' });
                }
            }
            checks = resetGroups(seller.documentChecks, explicit ? fixGroups : GROUPS); // what was sent again waits for the admin; the rest stays accepted
        }
        const next = applied(seller, set);
        assertApplicationComplete(type, next);
        await Restaurant.updateOne({ _id: seller._id }, { $set: { ...set, ...(checks ? { documentChecks: checks } : {}), status: 'pending', applicationSubmittedAt: new Date() }, $unset: { rejectionReason: 1, rejectedAt: 1 } });
        if (seller.status === 'rejected') await tellAdmins('store', { name: seller.restaurantName, zoneId: set.zoneId || seller.zoneId, entityId: seller._id }); // sent again after a turn-down
        return getApplication(token);
    };

    return { requestOtp, verifyOtp, webLoginRequestOtp, webLoginResendOtp, webLoginVerifyOtp, getApplication, submitApplication, readToken, describe };
};
