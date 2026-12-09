import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { recordAudit } from '../../../../../core/audit/audit.js';
import { ok, parse, oid, qs, flag, adminChain, needAny, objectId } from '../../catalog/lib.js';
import { createDriverServices, SERVICES } from '../../../../../core/riders/driverServices.js';
import { TaxiDriver } from './driver.model.js';

/**
 * Admin driver routes. Reads need `taxi_drivers` read, every change needs `taxi_drivers` write, and each change is audited.
 * The documents (licence, Aadhaar, RC) are only ever returned by the detail and profile calls, and viewing them is audited.
 */
const R = 'taxi_drivers';
const read = needAny(R, 'read');
const write = needAny(R, 'write');
const object = z.object({}).passthrough();
const reasonBody = z.object({ reason: z.string().trim().min(3, 'A reason is required').max(500) });
const serviceBody = z.object({ service: z.enum(SERVICES), vehicleTypeId: objectId.optional(), serviceLocationId: objectId.optional() }).strip();
const noteBody = z.object({ adminNote: z.string().trim().max(300).optional() }).passthrough();

const str = (max) => z.string().trim().max(max);
const identifier = z.string().trim().max(40).regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, 'Use letters, numbers and underscores');
const neededBase = {
    name: str(80).min(2), slug: str(80), template_type: z.enum(['document', 'vehicle_field']),
    account_type: z.enum(['individual', 'fleet_drivers', 'both']), image_type: z.enum(['front_back', 'front', 'back', 'image']),
    has_expiry_date: flag, has_identify_number: flag, identify_number_key: str(40), is_editable: flag, is_required: flag, active: flag,
    applies_to: z.array(str(30)).max(6), field_key: identifier, field_type: z.enum(['text', 'number', 'select', 'multi_select', 'location_select', 'vehicle_type_select', 'date']),
    field_group: str(30), placeholder: str(100), help_text: str(200), sort_order: z.coerce.number().finite().min(-1000).max(1000), options: z.array(str(60)).max(40),
};
const partial = (fields) => Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.optional()]));
const neededCreate = z.object({ ...partial(neededBase), name: neededBase.name });
const neededPatch = z.object(partial(neededBase));

export const createDriversAdminRouter = ({ auth, admin, audit = recordAudit }) => {
    const r = express.Router();
    r.use(adminChain(auth));
    const by = (req) => req.admin;
    const body = (req) => parse(object, req.body);

    r.get('/', read, asyncHandler(async (req, res) => ok(res, await admin.list(req.query))));
    r.post('/bulk-import', write, asyncHandler(async (req, res) => {
        const b = body(req);
        const out = await admin.bulkImport(b.drivers, { approve: b.approve === true }, by(req));
        await audit(req, 'taxi.driver.bulk_import', { entity: 'taxi_driver', meta: { created: out.created_count, skipped: out.skipped_count, errors: out.error_count } });
        ok(res, out, `Imported ${out.created_count} drivers`);
    }));
    r.get('/signup-options', read, asyncHandler(async (_req, res) => ok(res, await admin.signupOptions())));
    r.get('/delete-requests', read, asyncHandler(async (req, res) => ok(res, await admin.deletionRequests(req.query))));
    r.patch('/delete-requests/:id/approve', write, asyncHandler(async (req, res) => {
        await admin.approveDeletion(req.params.id, by(req));
        await audit(req, 'taxi.driver.delete_request_approve', { entity: 'taxi_driver', entityId: req.params.id });
        ok(res, null, 'Driver account deleted');
    }));
    r.patch('/delete-requests/:id/reject', write, asyncHandler(async (req, res) => {
        const b = parse(noteBody, req.body);
        await admin.rejectDeletion(req.params.id, b.adminNote, by(req));
        await audit(req, 'taxi.driver.delete_request_reject', { entity: 'taxi_driver', entityId: req.params.id, meta: { note: b.adminNote || '' } });
        ok(res, null, 'Deletion request rejected');
    }));

    r.post('/', write, asyncHandler(async (req, res) => {
        const created = await admin.create(body(req), by(req));
        await audit(req, 'taxi.driver.create', { entity: 'taxi_driver', entityId: created._id, after: { name: created.name, phone: created.phone, status: created.status } });
        ok(res, created, 'Driver created', 201);
    }));
    const setPassword = asyncHandler(async (req, res) => {
        await admin.setPassword(req.params.id, body(req).password);
        await audit(req, 'taxi.driver.password_set', { entity: 'taxi_driver', entityId: req.params.id });
        ok(res, null, 'Password updated');
    });
    r.patch('/update-password/:id', write, setPassword);
    r.post('/update-password/:id', write, setPassword);

    r.get('/:id/profile', read, asyncHandler(async (req, res) => {
        const out = await admin.profile(req.params.id);
        if (Object.keys(out.documents || {}).length) await audit(req, 'taxi.driver.documents_view', { entity: 'taxi_driver', entityId: req.params.id });
        ok(res, out);
    }));
    // Services (Food, QC, Rides, Parcel): which ones this driver is on, and adding / removing one. The driver's phone ties the accounts together.
    const services = createDriverServices();
    const phoneOf = async (req) => { const d = await TaxiDriver.findOne({ _id: oid(req.params.id, 'driver id'), deletedAt: null }).select('phone').lean(); if (!d) throw ApiError.notFound('Driver not found'); return d.phone; };
    r.get('/:id/services', read, asyncHandler(async (req, res) => ok(res, { services: await services.getServices(await phoneOf(req)) })));
    r.post('/:id/services', write, asyncHandler(async (req, res) => {
        const b = parse(serviceBody, req.body);
        const out = await services.addService(await phoneOf(req), b.service, { vehicleTypeId: b.vehicleTypeId, serviceLocationId: b.serviceLocationId }, req.admin?._id);
        if (out.changed) await audit(req, 'taxi.driver.service_add', { entity: 'taxi_driver', entityId: req.params.id, meta: { service: b.service } });
        ok(res, { services: out.services, changed: out.changed }, out.changed ? 'Service added' : 'Already on this service');
    }));
    r.delete('/:id/services/:service', write, asyncHandler(async (req, res) => {
        const service = parse(serviceBody.shape.service, req.params.service);
        const out = await services.removeService(await phoneOf(req), service);
        if (out.changed) await audit(req, 'taxi.driver.service_remove', { entity: 'taxi_driver', entityId: req.params.id, meta: { service } });
        ok(res, { services: out.services, changed: out.changed }, out.changed ? 'Service removed' : 'Not on this service');
    }));
    r.get('/:id/history', read, asyncHandler(async (req, res) => ok(res, await admin.history(req.params.id))));
    r.get('/:id', read, asyncHandler(async (req, res) => {
        const out = await admin.get(req.params.id);
        if (Object.keys(out.documents || {}).length) await audit(req, 'taxi.driver.documents_view', { entity: 'taxi_driver', entityId: req.params.id });
        ok(res, out);
    }));
    r.patch('/:id', write, asyncHandler(async (req, res) => {
        const b = body(req);
        const before = await admin.get(req.params.id);
        const out = await admin.update(req.params.id, b, by(req));
        const moved = before.status !== out.status;
        await audit(req, moved ? `taxi.driver.${out.status}` : 'taxi.driver.update', { entity: 'taxi_driver', entityId: req.params.id, before: { status: before.status, name: before.name, vehicle_number: before.vehicle_number }, after: { status: out.status, name: out.name, vehicle_number: out.vehicle_number }, meta: { fields: Object.keys(b).filter((k) => k !== 'documents' && k !== 'password').slice(0, 30), documentsReviewed: b.documents ? Object.keys(b.documents).length : 0, reason: moved ? qs(b, 'reason', 300) : '' } });
        ok(res, out, 'Driver updated');
    }));
    r.delete('/:id', write, asyncHandler(async (req, res) => {
        await admin.remove(req.params.id, by(req));
        await audit(req, 'taxi.driver.delete', { entity: 'taxi_driver', entityId: req.params.id });
        ok(res, null, 'Driver deleted');
    }));

    // Explicit state changes (the same rules as PATCH /:id { status }), for clients that prefer one call per action.
    const transition = (name, target, { needsReason }) => r.post(`/:id/${name}`, write, asyncHandler(async (req, res) => {
        const reason = needsReason ? parse(reasonBody, req.body).reason : qs(req.body, 'reason', 500);
        const out = await admin.update(req.params.id, { status: target, reason }, by(req));
        await audit(req, `taxi.driver.${target}`, { entity: 'taxi_driver', entityId: req.params.id, after: { status: out.status }, meta: { reason } });
        ok(res, out, `Driver ${target}`);
    }));
    transition('approve', 'approved', { needsReason: false });
    transition('reactivate', 'approved', { needsReason: false });
    transition('reject', 'rejected', { needsReason: true });
    transition('suspend', 'suspended', { needsReason: true });
    return r;
};

/** /admin/owner-management/driver-needed-document: the catalogue of documents and vehicle fields drivers must fill in. */
export const createNeededDocumentsRouter = ({ auth, templates, audit = recordAudit }) => {
    const r = express.Router();
    r.use(adminChain(auth));
    r.get('/', read, asyncHandler(async (req, res) => {
        const templateType = qs(req.query, 'template_type', 20) || 'document';
        const results = await templates.list({ templateType, includeFields: true });
        ok(res, { results, total: results.length });
    }));
    r.get('/:id', read, asyncHandler(async (req, res) => ok(res, await templates.get(oid(req.params.id)))));
    r.post('/', write, asyncHandler(async (req, res) => {
        const out = await templates.create(parse(neededCreate, req.body));
        await audit(req, 'taxi.driver_document.create', { entity: 'taxi_driver_document', entityId: out.id, after: { name: out.name, type: out.template_type } });
        ok(res, out, 'Created', 201);
    }));
    r.patch('/:id', write, asyncHandler(async (req, res) => {
        const out = await templates.update(oid(req.params.id), parse(neededPatch, req.body));
        await audit(req, 'taxi.driver_document.update', { entity: 'taxi_driver_document', entityId: out.id, after: { name: out.name, active: out.active, is_required: out.is_required } });
        ok(res, out, 'Updated');
    }));
    r.delete('/:id', write, asyncHandler(async (req, res) => {
        await templates.remove(oid(req.params.id));
        await audit(req, 'taxi.driver_document.delete', { entity: 'taxi_driver_document', entityId: req.params.id });
        ok(res, null, 'Deleted');
    }));
    return r;
};

export const createDriverRatingsRouter = ({ auth, admin }) => {
    const r = express.Router();
    r.use(adminChain(auth));
    r.get('/', read, asyncHandler(async (req, res) => ok(res, await admin.ratings(req.query))));
    r.get('/:id', read, asyncHandler(async (req, res) => ok(res, await admin.ratingDetail(req.params.id))));
    return r;
};
