import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { recordAudit } from '../../../../../core/audit/audit.js';
import { ok, parse, isId, qs, pageOf, paginatorOf, withId, adminChain, needAny, objectId } from '../../catalog/lib.js';
import { settingsService } from '../../settings/settings.service.js';

/**
 * Admin broadcasts (`/admin/notifications`, guard `taxi_cms`): list the history, queue a send, delete one. Sending is done by the
 * job in broadcast.service.js; the answer here says how many people it will reach and that delivery runs in the background.
 */
const read = needAny('taxi_cms', 'read');
const write = needAny('taxi_cms', 'write');

const sendBody = z.object({
    send_to: z.enum(['all', 'drivers', 'users']).optional(),
    service_location_id: z.union([objectId, z.literal(''), z.null()]).optional(),
    user_id: z.union([objectId, z.literal(''), z.null()]).optional(), role: z.enum(['user', 'driver']).optional(),
    push_title: z.string().trim().max(120).optional(), title: z.string().trim().max(120).optional(), message: z.string().trim().max(1000),
    image: z.string().max(2_800_000).optional(), deep_link: z.string().trim().max(200).regex(/^[a-z0-9_:/\-?=&.#%]*$/i, 'Invalid link').optional(),
    scheduled_at: z.union([z.string().trim().max(40), z.literal(''), z.null()]).optional(),
}).passthrough();

const view = (n) => withId({
    ...n, service_location: undefined, cursor: undefined, lease_until: undefined,
    delivery: { attempted: true, targetCount: n.counts?.total || 0, deliveredCount: n.counts?.sent || 0, failedCount: n.counts?.failed || 0, skippedCount: n.counts?.skipped || 0 },
});

export const createBroadcastAdminRouter = ({ auth, broadcasts }) => {
    const r = express.Router();
    r.use(adminChain(auth));

    r.get('/', read, asyncHandler(async (req, res) => {
        const { page, limit } = pageOf(req.query, { def: 50, max: 100 });
        const { rows, total } = await broadcasts.list({ page, limit, send_to: ['all', 'drivers', 'users'].includes(qs(req.query, 'send_to', 10)) ? qs(req.query, 'send_to', 10) : '', service_location_id: qs(req.query, 'service_location_id', 30) });
        ok(res, { results: rows.map(view), paginator: paginatorOf(total, page, limit) });
    }));

    const send = asyncHandler(async (req, res) => {
        const b = parse(sendBody, req.body);
        const title = b.push_title || b.title;
        if (!title) throw ApiError.badRequest('A title is required');
        let image = '';
        if (b.image) {
            if (b.image.startsWith('data:')) image = await settingsService.inlineToUrl(b.image, 'taxi-notifications');
            else if (/^(https:\/\/|\/)[^\s<>"']+$/i.test(b.image)) image = b.image;
            else throw ApiError.badRequest('The image must be an uploaded file or an https:// link');
        }
        const row = await broadcasts.create({
            send_to: b.send_to || 'all', service_location_id: b.service_location_id || null, user_id: b.user_id || null, role: b.role || '',
            title, message: b.message, image, deep_link: b.deep_link || '', scheduled_at: b.scheduled_at || null, adminId: req.admin.id,
        });
        await recordAudit(req, 'taxi.notification.send', { entity: 'taxi_notification', entityId: row._id, after: { send_to: row.send_to, service_location_id: row.service_location_id, targetCount: row.targetCount, scheduled: row.status === 'scheduled' } });
        const message = row.status === 'scheduled' ? `Scheduled for ${row.targetCount} recipient(s).` : `Queued for ${row.targetCount} recipient(s). Delivery runs in the background.`;
        ok(res, { ...view(row), delivery: { attempted: false, queued: true, targetCount: row.targetCount, reason: message }, message }, message, 201);
    });
    r.post('/send', write, send);
    r.post('/', write, send);

    r.delete('/:id', write, asyncHandler(async (req, res) => {
        if (!isId(req.params.id)) throw ApiError.notFound('Notification not found');
        const row = await broadcasts.remove(req.params.id);
        await recordAudit(req, 'taxi.notification.delete', { entity: 'taxi_notification', entityId: row._id, before: { title: row.push_title, status: row.status } });
        ok(res, null, 'Notification deleted successfully');
    }));
    return r;
};
