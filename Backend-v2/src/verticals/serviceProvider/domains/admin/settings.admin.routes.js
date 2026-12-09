import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { SVSettings, getSettings, DEFAULT_TIME_WINDOWS } from '../settings/settings.model.js';
import { DEFAULT_DAYS_AHEAD } from '../booking/slots.js';
import { ok, parse, rupees, toPaise } from './lib/kit.js';

/**
 * Home-services settings (admin). Under /v1/services/admin, permission sv_settings.
 *
 *   GET   /settings   the current rules (created with defaults on first read)
 *   PATCH /settings   change any of them; send only what changes
 *
 * Money is typed and returned in RUPEES (a flat cancel charge, the cash limit); stored as integer paise. A "percent"
 * charge is a plain percent. There is no tax or platform fee in this version.
 */
const charge = z.object({ type: z.enum(['flat', 'percent']), value: rupees }).strict();
const documentRow = z.object({
    key: z.string().trim().toLowerCase().regex(/^[a-z0-9_]{2,30}$/, 'Use 2 to 30 letters, numbers or underscores'),
    label: z.string().trim().min(2).max(60),
    required: z.boolean(),
    active: z.boolean(),
}).strict();

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour)');
const timeWindow = z.object({ start: hhmm, end: z.union([hhmm, z.literal('24:00')]), active: z.boolean() }).strict();
const mins = (v) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));

const patchSchema = z.object({
    commissionPercent: z.number().min(0).max(100),
    waveSeconds: z.number().int().min(10).max(600),
    maxSearchMinutes: z.number().int().min(1).max(60),
    slotBufferMinutes: z.number().int().min(0).max(480),
    cashLimit: rupees,
    cancelCharges: z.object({ accepted: charge, onTheWay: charge, arrived: charge }).partial().strict(),
    workerDocuments: z.array(documentRow).max(20),
    bookingDaysAhead: z.number().int().min(1).max(30),
    timeWindows: z.array(timeWindow).min(1, 'Keep at least one time slot').max(24),
}).partial().strict();

const STAGES = ['accepted', 'onTheWay', 'arrived'];
const chargeOut = (c) => (c.type === 'flat' ? { type: 'flat', value: c.value / 100 } : { type: 'percent', value: c.value });

/** What the panel and the apps read: money in rupees. */
export const presentSettings = (s) => ({
    commissionPercent: s.commissionPercent,
    waveSeconds: s.waveSeconds,
    maxSearchMinutes: s.maxSearchMinutes,
    slotBufferMinutes: s.slotBufferMinutes,
    cashLimit: s.cashLimitPaise / 100,
    cancelCharges: Object.fromEntries(STAGES.map((k) => [k, chargeOut(s.cancelCharges?.[k] || { type: 'flat', value: 0 })])),
    workerDocuments: (s.workerDocuments || []).map((d) => ({ key: d.key, label: d.label, required: !!d.required, active: d.active !== false })),
    bookingDaysAhead: s.bookingDaysAhead ?? DEFAULT_DAYS_AHEAD,
    timeWindows: (Array.isArray(s.timeWindows) ? s.timeWindows : DEFAULT_TIME_WINDOWS).map((w) => ({ start: w.start, end: w.end, active: w.active !== false })),
});

export const createSettingsAdminRouter = () => {
    const r = express.Router();

    r.get('/settings', need('sv_settings'), asyncHandler(async (_req, res) => ok(res, { settings: presentSettings(await getSettings()) })));

    r.patch('/settings', need('sv_settings', 'write'), asyncHandler(async (req, res) => {
        const b = parse(patchSchema, req.body);
        if (!Object.keys(b).length) throw ApiError.badRequest('Nothing to update');
        const before = await getSettings();
        const set = {};
        for (const k of ['commissionPercent', 'waveSeconds', 'maxSearchMinutes', 'slotBufferMinutes', 'bookingDaysAhead']) if (b[k] !== undefined) set[k] = b[k];
        if (b.cashLimit !== undefined) set.cashLimitPaise = toPaise(b.cashLimit);
        for (const [stage, c] of Object.entries(b.cancelCharges || {})) {
            if (c.type === 'percent' && c.value > 100) throw ApiError.badRequest(`cancelCharges.${stage}.value: a percent cannot be more than 100`);
            set[`cancelCharges.${stage}`] = { type: c.type, value: c.type === 'flat' ? toPaise(c.value) : c.value };
        }
        if (b.workerDocuments !== undefined) {
            const keys = b.workerDocuments.map((d) => d.key);
            if (new Set(keys).size !== keys.length) throw ApiError.badRequest('workerDocuments: two documents share the same key');
            set.workerDocuments = b.workerDocuments;
        }
        if (b.timeWindows !== undefined) {
            const ws = [...b.timeWindows].sort((x, y) => mins(x.start) - mins(y.start));
            ws.forEach((w, i) => {
                if (mins(w.end) <= mins(w.start)) throw ApiError.badRequest(`Time slot ${w.start} - ${w.end}: the end must be after the start`);
                if (i && ws[i - 1].start === w.start) throw ApiError.badRequest(`Two time slots start at ${w.start}`);
            });
            if (!ws.some((w) => w.active)) throw ApiError.badRequest('Keep at least one time slot switched on');
            set.timeWindows = ws;
        }
        const doc = await SVSettings.findOneAndUpdate({ key: 'main' }, { $set: set }, { new: true, runValidators: true }).lean();
        await recordAudit(req, 'svSettings.update', { entity: 'svSettings', entityId: 'main', before: presentSettings(before), after: b });
        ok(res, { settings: presentSettings(doc) }, 'Settings saved');
    }));

    return r;
};
