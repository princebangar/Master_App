import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { recordAudit } from '../../../../../core/audit/audit.js';
import { Customer } from '../../../../../core/customers/customer.model.js';
import { TaxiDriver } from '../../people/drivers/driver.model.js';
import { AppLanguage } from '../../settings/settings.models.js';
import { ok, parse, adminChain, needAny, money, flag } from '../../catalog/lib.js';
import { ReferralReward, ReferralTranslation } from './promo.models.js';
import { REFERRAL_DEFAULTS } from './referral.service.js';
import { decodeLt } from './promo.rules.js';

/**
 * Referrals: the admin's settings, dashboard and translations (both spellings the panel uses: `/admin/referral/...` and
 * `/admin/referrals/...`) and the apps' public reads (`/common/referrals/settings`, `/common/referrals/translation`).
 * Guard: `taxi_promotions` (read to look, write to change).
 */
const R = 'taxi_promotions';
const read = needAny(R, 'read');
const write = needAny(R, 'write');

const entries = (max, fields) => z.array(z.object(fields).passthrough()).max(max).optional();
const settingsBody = z.object({
    enabled: flag.optional(), type: z.enum(['instant_referrer', 'instant_referrer_new', 'conditional_referrer', 'conditional_referrer_new']).optional(),
    amount: money.optional(), ride_count: z.coerce.number().int().min(0).max(10_000).optional(), max_rewards_per_referrer: z.coerce.number().int().min(0).max(100_000).optional(),
    milestone_programs: entries(20, { id: z.any().optional(), active_hours_per_day: z.coerce.number().min(0).max(24).optional(), required_weeks: z.coerce.number().min(0).max(520).optional(), min_trips_per_week: z.coerce.number().min(0).max(10_000).optional(), payout_amount: money.optional() }),
    reward_features: entries(20, { id: z.any().optional(), reward_amount: money.optional(), target_value: z.coerce.number().min(0).max(1_000_000).optional() }),
}).passthrough();

const SETTING_KEYS = ['enabled', 'type', 'amount', 'ride_count', 'max_rewards_per_referrer'];
const plainText = (v, max = 120) => decodeLt(v).replace(/[\u0000-\u001f\u007f<>]/g, ' ').trim().slice(0, max);
/** The panel's editors keep a few of their own plain keys in each program row; unknown keys are cut, text is stripped of markup. */
const cleanRows = (rows = []) => rows.map((row) => Object.fromEntries(Object.entries(row).filter(([k, v]) => /^[a-z_]{1,40}$/.test(k) && (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string')).map(([k, v]) => [k, typeof v === 'string' ? plainText(v, 200) : v])));

const settingsView = (s) => ({ audience: s.audience, enabled: Boolean(s.enabled), type: s.type, amount: Number(s.amount) || 0, ride_count: Number(s.ride_count) || 0, max_rewards_per_referrer: Number(s.max_rewards_per_referrer) || 0, milestone_programs: s.milestone_programs || [], reward_features: s.reward_features || [] });

// ------------------------------------------------------------------------------------------------ translations
/** The apps show these in a rich-text box: a few formatting tags without attributes survive, everything else is cut. */
const ALLOWED_TAGS = new Set(['b', 'i', 'u', 'strong', 'em', 'br', 'p', 'ul', 'ol', 'li']);
export const safeRich = (v, max = 2000) => decodeLt(v).slice(0, max * 2)
    .replace(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*(\/?)\s*([a-z0-9]+)[^>]*>/gi, (m, slash, tag) => (ALLOWED_TAGS.has(tag.toLowerCase()) ? `<${slash}${tag.toLowerCase()}>` : ''))
    .replace(/<(?![/]?(?:b|i|u|strong|em|br|p|ul|ol|li)>)/gi, '&lt;').slice(0, max);
const TEXT_KEYS = ['instant_referrer_user', 'instant_referrer_user_and_new_user', 'conditional_referrer_user_ride_count', 'conditional_referrer_user_earnings', 'dual_conditional_referrer_user_and_new_user_ride_count', 'dual_conditional_referrer_user_and_new_user_earnings', 'banner_text'];
const cleanTexts = (obj = {}) => Object.fromEntries(TEXT_KEYS.filter((k) => obj && typeof obj[k] === 'string').map((k) => [k, k === 'banner_text' ? plainText(decodeLt(obj[k]).replace(/<[^>]*>/g, ''), 300) : safeRich(obj[k])]));
const translationBody = z.object({ language_name: z.string().trim().max(60).optional(), user_referral: z.record(z.any()).optional(), driver_referral: z.record(z.any()).optional() });

const translationView = (lang, doc) => ({
    _id: doc?._id ? String(doc._id) : null, language_code: lang.code, language_name: doc?.language_name || lang.name || lang.code, active: Number(lang.active ?? 1) === 1, default_status: Number(lang.default_status ?? 0) === 1,
    user_referral: doc?.user_referral || {}, driver_referral: doc?.driver_referral || {},
});

const monthlyOf = async (Model, year) => {
    const rows = await Model.aggregate([{ $match: { referredBy: { $ne: null }, createdAt: { $gte: new Date(Date.UTC(year, 0, 1)), $lt: new Date(Date.UTC(year + 1, 0, 1)) } } }, { $group: { _id: { $month: '$createdAt' }, n: { $sum: 1 } } }]);
    const out = Array(12).fill(0); for (const r of rows) out[r._id - 1] = r.n; return out;
};

export const createReferralAdminRouter = ({ auth, referrals, now = Date.now }) => {
    const r = express.Router();
    r.use(adminChain(auth));

    const audience = (req) => { const a = String(req.params.type || '').toLowerCase(); if (a !== 'user' && a !== 'driver') throw ApiError.notFound('Unknown referral programme'); return a; };

    r.get('/settings/:type', read, asyncHandler(async (req, res) => ok(res, settingsView(await referrals.settingsFor(audience(req))))));
    r.patch('/settings/:type', write, asyncHandler(async (req, res) => {
        const a = audience(req); const b = parse(settingsBody, req.body);
        const patch = Object.fromEntries(SETTING_KEYS.filter((k) => b[k] !== undefined).map((k) => [k, b[k]]));
        if (b.milestone_programs !== undefined) patch.milestone_programs = cleanRows(b.milestone_programs);
        if (b.reward_features !== undefined) patch.reward_features = cleanRows(b.reward_features);
        if (patch.enabled === true && !(Number(patch.amount ?? (await referrals.settingsFor(a)).amount) > 0)) throw ApiError.badRequest('Set a reward amount before switching referrals on');
        const before = await referrals.settingsFor(a);
        const saved = await referrals.saveSettings(a, patch);
        await recordAudit(req, 'taxi.referral.settings', { entity: 'taxi_referral', entityId: a, before: { enabled: before.enabled, type: before.type, amount: before.amount }, after: { enabled: saved.enabled, type: saved.type, amount: saved.amount, ride_count: saved.ride_count } });
        ok(res, settingsView({ ...REFERRAL_DEFAULTS, ...saved }), 'Referral settings updated successfully');
    }));

    r.get('/dashboard', read, asyncHandler(async (_req, res) => {
        const year = new Date(now()).getUTCFullYear();
        const [users, referredUsers, drivers, referredDrivers, rewards, paidAgg, userMonthly, driverMonthly] = await Promise.all([
            Customer.countDocuments({ deletedAt: null }), Customer.countDocuments({ deletedAt: null, referredBy: { $ne: null } }),
            TaxiDriver.countDocuments({ deletedAt: null }), TaxiDriver.countDocuments({ deletedAt: null, referredBy: { $ne: null } }),
            ReferralReward.countDocuments({}),
            ReferralReward.aggregate([{ $group: { _id: null, paise: { $sum: { $add: [{ $cond: [{ $ne: ['$referrer_paid_at', null] }, '$amount_paise', 0] }, { $cond: [{ $ne: ['$referee_paid_at', null] }, '$amount_paise', 0] }] } } } }]),
            monthlyOf(Customer, year), monthlyOf(TaxiDriver, year),
        ]);
        ok(res, {
            total_users: users, total_drivers: drivers, active_referrals: rewards, referral_earning: (paidAgg[0]?.paise || 0) / 100,
            user_referrals: { normal_user: users - referredUsers, referral_user: referredUsers, monthly: userMonthly },
            driver_referrals: { normal_driver: drivers - referredDrivers, referral_driver: referredDrivers, monthly: driverMonthly },
        });
    }));

    r.get('/translation', read, asyncHandler(async (_req, res) => {
        const [langs, docs] = await Promise.all([AppLanguage.find({}).sort({ default_status: -1, name: 1 }).limit(100).lean(), ReferralTranslation.find({}).limit(200).lean()]);
        const byCode = new Map(docs.map((d) => [d.language_code, d]));
        const list = langs.length ? langs : [{ code: 'en', name: 'English', active: 1, default_status: 1 }];
        ok(res, { results: list.map((l) => translationView({ ...l, code: String(l.code || '').toLowerCase() }, byCode.get(String(l.code || '').toLowerCase()))) });
    }));
    r.get('/translation/:lang', read, asyncHandler(async (req, res) => {
        const code = String(req.params.lang || '').toLowerCase().slice(0, 12);
        const [lang, doc] = await Promise.all([AppLanguage.findOne({ code: new RegExp(`^${code.replace(/[^a-z-]/g, '')}$`, 'i') }).lean(), ReferralTranslation.findOne({ language_code: code }).lean()]);
        if (!lang && !doc) throw ApiError.notFound('Language not found');
        ok(res, translationView({ ...(lang || {}), code }, doc));
    }));
    r.patch('/translation/:lang', write, asyncHandler(async (req, res) => {
        const code = String(req.params.lang || '').toLowerCase();
        if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(code)) throw ApiError.badRequest('Invalid language code');
        const lang = await AppLanguage.findOne({ code: new RegExp(`^${code}$`, 'i') }).lean();
        if (!lang && code !== 'en') throw ApiError.notFound('Language not found');
        const b = parse(translationBody, req.body);
        const set = { language_name: plainText(b.language_name || lang?.name || code, 60), ...(b.user_referral ? { user_referral: cleanTexts(b.user_referral) } : {}), ...(b.driver_referral ? { driver_referral: cleanTexts(b.driver_referral) } : {}) };
        const doc = await ReferralTranslation.findOneAndUpdate({ language_code: code }, { $set: set, $setOnInsert: { language_code: code } }, { upsert: true, new: true }).lean();
        await recordAudit(req, 'taxi.referral.translation', { entity: 'taxi_referral_translation', entityId: code, after: { language: code } });
        ok(res, translationView({ ...(lang || { name: code }), code }, doc), 'Referral translation saved');
    }));
    return r;
};

/** What the apps read: whether referrals are on, the reward in words, and the translation. Never the cap or the counters. */
export const createReferralPublicRouter = ({ referrals, limiters = {} }) => {
    const r = express.Router();
    if (limiters.apiRateLimiter) r.use(limiters.apiRateLimiter);
    r.get('/settings', asyncHandler(async (_req, res) => {
        const [user, driver] = await Promise.all([referrals.settingsFor('user'), referrals.settingsFor('driver')]);
        const pub = (s) => ({ enabled: Boolean(s.enabled), type: s.type, amount: Number(s.amount) || 0, ride_count: Number(s.ride_count) || 0 });
        ok(res, { user: pub(user), driver: pub(driver) });
    }));
    r.get('/translation', asyncHandler(async (req, res) => {
        const code = String(req.query?.language_code || req.query?.lang || '').toLowerCase().slice(0, 12);
        const docs = await ReferralTranslation.find(/^[a-z-]{2,12}$/.test(code) ? { language_code: code } : {}).limit(50).lean();
        ok(res, { results: docs.map((d) => ({ language_code: d.language_code, language_name: d.language_name, user_referral: d.user_referral || {}, driver_referral: d.driver_referral || {} })) });
    }));
    return r;
};
