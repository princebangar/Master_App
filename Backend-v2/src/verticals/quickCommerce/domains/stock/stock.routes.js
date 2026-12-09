import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { need } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { ok } from '../admin/lib/kit.js';
import * as stock from './stock.service.js';

/**
 * Stock management, mounted twice:
 *   /v1/qc/admin/stock       the admin, any store (?restaurantId= to pick one; ?storeType= narrows to one store type)
 *   /v1/qc/restaurant/stock  a store, its own products only
 *
 *   GET   /          rows + summary   ?q= &status= &categoryId= &page= &limit=
 *   PATCH /          one row          { itemId, variantId, mode: 'set'|'add', value, lowStockThreshold }
 *   POST  /bulk      several rows     { rows: [...], source: 'sheet' }
 *   GET   /history   one row's record ?itemId= &variantId=
 *
 * Stock is a product permission for sub-admins (`foods`): reading needs read, changing a count needs write.
 */
export const createAdminStockRouter = () => {
    const r = express.Router();
    const actorOf = (req) => ({ role: 'admin', id: String(req.admin?.id || ''), name: req.admin?.name || 'Admin' });

    r.get('/', need('foods'), asyncHandler(async (req, res) => ok(res, await stock.listStock({ ...req.query }))));
    r.get('/history', need('foods'), asyncHandler(async (req, res) => ok(res, await stock.stockHistory({ itemId: req.query.itemId, variantId: String(req.query.variantId || '') }))));
    r.patch('/', need('foods', 'write'), asyncHandler(async (req, res) => {
        const b = req.body || {};
        const row = await stock.adjustStock({ itemId: b.itemId, variantId: String(b.variantId || ''), mode: b.mode, value: b.value, lowStockThreshold: b.lowStockThreshold, actor: actorOf(req), reason: 'manual' });
        await recordAudit(req, 'stock.adjust', { entity: 'product', entityId: b.itemId, after: { variantId: b.variantId || '', mode: b.mode || 'set', value: b.value, stockQty: row?.stockQty } });
        ok(res, row, 'Stock updated');
    }));
    r.post('/bulk', need('foods', 'write'), asyncHandler(async (req, res) => {
        const b = req.body || {};
        const out = await stock.bulkAdjust(b.rows, { restaurantId: b.restaurantId || null, actor: actorOf(req), reason: b.source === 'sheet' ? 'import' : 'bulk' });
        await recordAudit(req, 'stock.bulk', { entity: 'product', entityId: b.restaurantId || 'all', after: { updated: out.updated, failed: out.failed } });
        ok(res, out, 'Stock updated');
    }));
    return r;
};

/** The store's own view. `req.user.userId` is the signed-in store: it is the scope and cannot be overridden from the request. */
export const createPartnerStockRouter = () => {
    const r = express.Router();
    const store = (req) => String(req.user?.userId || '');
    const actorOf = (req) => ({ role: 'store', id: store(req), name: 'Store' });
    const send = (res, message, data) => sendResponse(res, 200, message, data);

    r.get('/', asyncHandler(async (req, res) => send(res, 'Stock fetched', await stock.listStock({ ...req.query, restaurantId: store(req) }))));
    r.get('/history', asyncHandler(async (req, res) => send(res, 'History fetched', await stock.stockHistory({ itemId: req.query.itemId, variantId: String(req.query.variantId || ''), restaurantId: store(req) }))));
    r.patch('/', asyncHandler(async (req, res) => {
        const b = req.body || {};
        send(res, 'Stock updated', await stock.adjustStock({ itemId: b.itemId, variantId: String(b.variantId || ''), mode: b.mode, value: b.value, lowStockThreshold: b.lowStockThreshold, restaurantId: store(req), actor: actorOf(req), reason: 'manual' }));
    }));
    r.post('/bulk', asyncHandler(async (req, res) => {
        const b = req.body || {};
        send(res, 'Stock updated', await stock.bulkAdjust(b.rows, { restaurantId: store(req), actor: actorOf(req), reason: b.source === 'sheet' ? 'import' : 'bulk' }));
    }));
    return r;
};
