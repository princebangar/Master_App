import crypto from 'node:crypto';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { otp as defaultOtp } from '../../../../../core/otp/otp.js';
import { sessions as defaultSessions } from '../../../../../core/auth/sessions.js';
import { hashPassword, passwordProblem } from '../../../../../core/identity/password.js';
import { TaxiDriver, TaxiDriverRegistrationSession } from './driver.model.js';
import { STATUS, canonicalStatus, normalizePhone, normalizeVehicleNumber, VEHICLE_NUMBER_RE, sessionDriverView, documentsView } from './driver.shared.js';
import { createDocumentStore, hasFile } from './driver.documents.js';
import { createTemplates, DRIVER_CLASSES } from './driver.templates.js';
import { zoneIdAt, liveLocation, liveVehicle, locationPoint } from './driver.zone.js';
import { makeReferralCode } from '../../../../../core/referrals/referralCode.js';

/**
 * Driver sign-in and sign-up for the driver app.
 *
 *   login      send-otp -> verify-otp -> tokens (a pending driver may sign in: the app shows the review screen)
 *   sign-up    send-otp -> verify-otp -> personal -> (referral) -> vehicle -> documents -> complete -> a PENDING driver + tokens
 *
 * The phone is proven by the OTP (core/otp: hashed, expiring, attempt-limited, rate-limited). Each sign-up step is
 * addressed by the random `registrationId` the app keeps, never by the phone alone. Nobody is approved here: an admin
 * approves from the panel.
 */
const NAME_RE = /^[A-Za-z]+(?:[ .'-][A-Za-z]+)*$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const GENDERS = new Set(['male', 'female', 'other']);
const SESSION_TTL_MS = 2 * 3600_000;
const text = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');

export const LOGIN_PURPOSE = 'taxi_driver_login';
export const SIGNUP_PURPOSE = 'taxi_driver_signup';

export const createDriverAuth = ({ otp = defaultOtp, sessions = defaultSessions, now = Date.now, documents = createDocumentStore({ now }), templates = createTemplates() } = {}) => {
    const tokensFor = async (driver) => {
        const pair = await sessions.issue({ userId: String(driver._id), role: 'DRIVER' });
        return { token: pair.accessToken, accessToken: pair.accessToken, refreshToken: pair.refreshToken, role: 'driver', driver: sessionDriverView(driver) };
    };

    // ------------------------------------------------------------------------------------------ login
    const sendLoginOtp = async ({ phone }) => {
        const p = normalizePhone(phone);
        if (!p) throw ApiError.badRequest('Enter a valid 10-digit phone number');
        const driver = await TaxiDriver.findOne({ phone: p, deletedAt: null }).select('_id').lean();
        if (!driver) throw ApiError.notFound('No driver account was found for this number. Please register first.');
        const sent = await otp.request(LOGIN_PURPOSE, p);
        return { message: 'OTP sent successfully', session: { phone: p, status: 'otp_sent', debugOtp: '', ...sent } };
    };

    const verifyLoginOtp = async ({ phone, otp: code }) => {
        const { phone: p } = await otp.verify(LOGIN_PURPOSE, phone, code);
        const driver = await TaxiDriver.findOne({ phone: p, deletedAt: null });
        if (!driver) throw ApiError.notFound('Driver account not found');
        if (canonicalStatus(driver) === STATUS.SUSPENDED) throw ApiError.forbidden('Your driver account is suspended. Please contact support.');
        return { message: 'OTP verified successfully', ...(await tokensFor(driver)) };
    };

    const refresh = async (refreshToken, { check } = {}) => {
        const r = await sessions.refresh(refreshToken, { check });
        if (r.role !== 'DRIVER') throw ApiError.unauthorized('Invalid or expired refresh token');
        return { accessToken: r.accessToken, token: r.accessToken, refreshToken: r.refreshToken };
    };
    const logout = async (refreshToken) => ({ revoked: await sessions.revoke(refreshToken) });

    // ------------------------------------------------------------------------------------------ sign-up
    const find = async (registrationId, phone) => {
        const s = await TaxiDriverRegistrationSession.findOne({ registrationId: text(registrationId, 80) }).select('+personal.passwordHash');
        if (!s || s.expiresAt.getTime() < now()) throw ApiError.notFound('Registration not found or expired. Please start again.');
        if (phone !== undefined && phone !== '' && normalizePhone(phone) !== s.phone) throw ApiError.badRequest('This registration belongs to another phone number');
        return s;
    };
    const sessionView = (s) => ({ registrationId: s.registrationId, phone: s.phone, role: s.role, status: s.status, debugOtp: '', otpVerified: Boolean(s.otpVerifiedAt) });
    const verified = (s) => { if (!s.otpVerifiedAt) throw ApiError.badRequest('Verify the OTP before continuing'); };
    const advance = (s, status) => { const order = ['otp_sent', 'otp_verified', 'personal_saved', 'vehicle_saved', 'documents_saved', 'completed']; if (order.indexOf(status) > order.indexOf(s.status)) s.status = status; };

    const startOnboarding = async ({ phone, role = 'driver' }) => {
        if (String(role).toLowerCase() === 'owner') throw ApiError.badRequest('Fleet owner sign-up is not available yet');
        const p = normalizePhone(phone);
        if (!p) throw ApiError.badRequest('Enter a valid 10-digit phone number');
        if (await TaxiDriver.exists({ phone: p, deletedAt: null })) throw ApiError.conflict('This number is already registered. Please log in.');
        const sent = await otp.request(SIGNUP_PURPOSE, p);
        await TaxiDriverRegistrationSession.deleteMany({ phone: p });
        const s = await TaxiDriverRegistrationSession.create({ registrationId: crypto.randomUUID(), phone: p, role: 'driver', expiresAt: new Date(now() + SESSION_TTL_MS) });
        return { message: 'OTP sent successfully', session: { ...sessionView(s), ...sent } };
    };

    const verifyOnboardingOtp = async ({ registrationId, phone, otp: code }) => {
        const s = await find(registrationId, phone);
        await otp.verify(SIGNUP_PURPOSE, s.phone, code);
        s.otpVerifiedAt = new Date(now());
        advance(s, 'otp_verified');
        await s.save();
        return { message: 'OTP verified successfully', session: sessionView(s) };
    };

    const savePersonal = async ({ registrationId, phone, fullName, email, gender, password }) => {
        const s = await find(registrationId, phone); verified(s);
        const name = text(fullName, 80);
        const mail = text(email, 254).toLowerCase();
        const g = text(gender, 10).toLowerCase();
        if (!name || !NAME_RE.test(name)) throw ApiError.badRequest('Driver name should contain alphabets only');
        if (!EMAIL_RE.test(mail)) throw ApiError.badRequest('A valid email address is required');
        if (!GENDERS.has(g)) throw ApiError.badRequest('Choose a gender');
        if (password !== undefined && password !== '' && passwordProblem(String(password))) throw ApiError.badRequest(passwordProblem(String(password)));
        s.personal = { fullName: name, email: mail, gender: g, passwordHash: await hashPassword(password ? String(password) : crypto.randomBytes(24).toString('hex')) };
        advance(s, 'personal_saved');
        await s.save();
        return { message: 'Personal details saved', personal: { fullName: name, email: mail, gender: g }, session: sessionView(s) };
    };

    const saveReferral = async ({ registrationId, phone, referralCode = '' }) => {
        const s = await find(registrationId, phone); verified(s);
        const code = text(referralCode, 20).toUpperCase();
        if (code && !(await TaxiDriver.exists({ referralCode: code, deletedAt: null }))) throw ApiError.badRequest('Invalid referral code');
        s.referralCode = code;
        await s.save();
        return { message: 'Referral code saved', referralCode: code, session: sessionView(s) };
    };

    const saveVehicle = async (b) => {
        const s = await find(b.registrationId, b.phone); verified(s);
        const loc = await liveLocation(text(b.locationId, 24));
        if (!loc) throw ApiError.badRequest('Choose a city we operate in');
        const vehicle = await liveVehicle(text(b.vehicleTypeId, 24));
        if (!vehicle) throw ApiError.badRequest('Choose a vehicle type');
        const number = normalizeVehicleNumber(b.number);
        if (!VEHICLE_NUMBER_RE.test(number)) throw ApiError.badRequest('Enter a valid vehicle number, for example DL1RT1234');
        if (await TaxiDriver.exists({ vehicleNumber: number, deletedAt: null, phone: { $ne: s.phone } })) throw ApiError.conflict('This vehicle number is already registered');
        const year = text(b.year, 4);
        if (year && !(/^\d{4}$/.test(year) && +year >= 1990 && +year <= new Date(now()).getFullYear() + 1)) throw ApiError.badRequest('Enter a valid vehicle year');
        const driverClass = DRIVER_CLASSES.includes(b.driverClass) ? b.driverClass : '';
        s.vehicle = {
            registerFor: ['taxi', 'delivery', 'pooling', 'both'].includes(b.registerFor) ? b.registerFor : 'taxi',
            serviceCategories: (Array.isArray(b.serviceCategories) ? b.serviceCategories : []).map((c) => text(c, 30).toLowerCase()).filter(Boolean).slice(0, 6),
            locationId: String(loc._id), locationName: loc.service_location_name || loc.name || '', vehicleTypeId: String(vehicle._id), vehicleTypeName: vehicle.name,
            make: text(b.make, 60), model: text(b.model, 60), year, number, color: text(b.color, 30), driverClass,
            // Rides and / or Parcel chosen at sign-up; nothing chosen = Rides, as before.
            capabilities: [...new Set((Array.isArray(b.services) ? b.services : []).map((x) => (x === 'parcel' ? 'parcel' : x === 'outstation' ? 'outstation' : x === 'rides' ? 'taxi' : '')).filter(Boolean))],
            serviceIntents: (Array.isArray(b.serviceIntents) ? b.serviceIntents : []).map((c) => text(c, 30)).filter(Boolean).slice(0, 6),
        };
        s.markModified('vehicle');
        advance(s, 'vehicle_saved');
        await s.save();
        return { message: 'Vehicle details saved', vehicle: s.vehicle, session: sessionView(s) };
    };

    const allowedKeysFor = async (s) => {
        const keys = await templates.allowedDocumentKeys({ role: 'driver', driverClass: s.vehicle?.driverClass || '' });
        return keys.size ? keys : null; // nothing configured yet: any well-formed name (capped) is accepted
    };

    const saveDocuments = async ({ registrationId, phone, documents: incoming = {} }) => {
        const s = await find(registrationId, phone); verified(s);
        s.documents = await documents.merge(s.documents || {}, incoming, { allowedKeys: await allowedKeysFor(s) });
        s.markModified('documents');
        advance(s, 'documents_saved');
        await s.save();
        return { message: 'Documents saved', documents: documentsView(s.documents, { mask: true }), session: sessionView(s) };
    };

    const missingDocuments = async (docs, driverClass) => {
        const required = await templates.requiredFor({ role: 'driver', driverClass });
        const problems = [];
        for (const t of required) {
            const present = t.keys.map((k) => docs[k]).filter(hasFile);
            if (present.length < t.keys.length) { problems.push(`${t.name}`); continue; }
            if (t.has_identify_number && !present.some((d) => d.identifyNumber)) problems.push(`${t.name} ID number`);
            if (t.has_expiry_date && !present.some((d) => d.expiryDate)) problems.push(`${t.name} expiry date`);
        }
        return problems;
    };

    const complete = async ({ registrationId, phone, documents: incoming }) => {
        const s = await find(registrationId, phone);
        if (s.finalDriverId) {
            const existing = await TaxiDriver.findById(s.finalDriverId);
            if (existing) return { message: 'Registration already completed', ...(await tokensFor(existing)), session: sessionView(s) };
        }
        verified(s);
        if (!s.personal?.fullName || !s.personal?.passwordHash) throw ApiError.badRequest('Personal details are incomplete');
        if (!s.vehicle?.locationId || !s.vehicle?.vehicleTypeId) throw ApiError.badRequest('Vehicle details are incomplete');
        if (incoming && Object.keys(incoming).length) {
            s.documents = await documents.merge(s.documents || {}, incoming, { allowedKeys: await allowedKeysFor(s) });
            s.markModified('documents');
        }
        const problems = await missingDocuments(s.documents || {}, s.vehicle.driverClass);
        if (problems.length) throw ApiError.badRequest(`Missing required documents: ${problems.join(', ')}`);

        const [loc, vehicle] = await Promise.all([liveLocation(s.vehicle.locationId), liveVehicle(s.vehicle.vehicleTypeId)]);
        if (!loc || !vehicle) throw ApiError.badRequest('The city or vehicle type you chose is no longer available. Please choose again.');
        const point = locationPoint(loc);
        const referrer = s.referralCode ? await TaxiDriver.findOne({ referralCode: s.referralCode, deletedAt: null }).select('_id').lean() : null;
        const at = new Date(now());
        let driver;
        try {
            driver = await TaxiDriver.create({
                name: s.personal.fullName, phone: s.phone, email: s.personal.email, gender: s.personal.gender, password: s.personal.passwordHash,
                service_location_id: loc._id, city: s.vehicle.locationName, country: loc.country || null,
                serviceCapabilities: s.vehicle.capabilities?.length ? s.vehicle.capabilities : ['taxi'],
                registerFor: s.vehicle.registerFor, serviceCategories: s.vehicle.serviceCategories, driverClass: s.vehicle.driverClass || '', serviceIntents: s.vehicle.serviceIntents || [],
                vehicleTypeId: vehicle._id, vehicleType: vehicle.name, vehicleIconType: vehicle.icon_types || 'car', vehicleImage: vehicle.image || '',
                vehicleMake: s.vehicle.make, vehicleModel: s.vehicle.model, vehicleYear: s.vehicle.year, vehicleNumber: s.vehicle.number, vehicleColor: s.vehicle.color,
                documents: s.documents || {}, referralCode: makeReferralCode('D'), referredBy: referrer?._id || null,
                approve: false, status: STATUS.PENDING, statusHistory: [{ status: STATUS.PENDING, at, byType: 'driver', reason: 'Applied' }],
                zoneId: point ? await zoneIdAt(point[0], point[1]) : null,
                onboarding: { role: 'driver', source: 'driver_app', submittedAt: at.toISOString(), vehicle: { ...s.vehicle } },
            });
        } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('This number is already registered. Please log in.');
            throw err;
        }
        s.finalDriverId = driver._id;
        s.status = 'completed';
        await s.save();
        await TaxiDriverRegistrationSession.deleteOne({ _id: s._id });
        return { message: 'Registration submitted for review', ...(await tokensFor(driver)), documents: documentsView(driver.documents, { mask: true }), session: sessionView(s) };
    };

    /** What the app needs to resume a sign-up (GET /onboarding/session/:id). Documents are listed without links or full numbers. */
    const getSession = async ({ registrationId, phone }) => {
        const s = await find(registrationId, phone);
        const docs = Object.fromEntries(Object.entries(documentsView(s.documents, { mask: true })).map(([k, v]) => [k, { ...v, previewUrl: '', secureUrl: '', url: '' }]));
        return { session: sessionView(s), personal: { fullName: s.personal?.fullName || '', email: s.personal?.email || '', gender: s.personal?.gender || '' }, vehicle: s.vehicle || {}, referralCode: s.referralCode || '', documents: docs };
    };

    return { sendLoginOtp, verifyLoginOtp, refresh, logout, startOnboarding, verifyOnboardingOtp, savePersonal, saveReferral, saveVehicle, saveDocuments, complete, getSession };
};

