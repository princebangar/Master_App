import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need, zoneScope } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { createComboService } from '../menu/comboService.js';
import { createPartnerMenu } from '../partner/partnerMenu.service.js';
import { createPartnerFinance } from '../partner/partnerFinance.service.js';
import { images as defaultImages } from '../partner/images.js';
import { ok, oid } from './lib/kit.js';

/**
 * Admin tools on ONE restaurant's menu, under /food/admin/restaurants/:id (old admin.routes.js lines 89-106, 127):
 *   GET    /analytics                       { restaurant, analytics, paymentSummary, statusBreakdown, daily }   restaurants.read
 *   GET    /combos | POST /combos           list / create (an admin's combo is approved at once)                foods.read / foods.write
 *   PUT    /combos/:comboId | DELETE        replace / delete                                                    foods.write
 *   GET    /menu  | PATCH /menu             the restaurant's whole menu / many dish edits at once                foods.read / foods.write
 * The restaurant must be inside the admin's zones (else 404, like every admin read). The whole-menu save goes through the
 * same dish rules as the restaurant's own save (an identity change goes back to review, the charged price is derived),
 * so it cannot be used to slip a dish past approval or to set a price below what the rules allow. Every write is audited.
 */
export const createRestaurantMenuToolsAdminRouter = ({
    combos = createComboService({ images: defaultImages }), menu = createPartnerMenu(), finance = createPartnerFinance(),
} = {}) => {
    const r = express.Router();
    const load = async (req) => {
        const scope = zoneScope(req);
        const doc = await FoodRestaurant.findOne({ _id: oid(req.params.id, 'restaurant id'), deletedAt: null, ...(scope ? { zoneId: { $in: scope } } : {}) }).select('_id restaurantName').lean();
        if (!doc) throw ApiError.notFound('Restaurant not found');
        return doc;
    };

    r.get('/restaurants/:id/analytics', need('restaurants'), asyncHandler(async (req, res) => ok(res, await finance.analytics((await load(req))._id, req.query))));

    // ------------------------------------------------------------------------------------------------ combos
    r.get('/restaurants/:id/combos', need('foods'), asyncHandler(async (req, res) => ok(res, await combos.list((await load(req))._id))));
    r.post('/restaurants/:id/combos', need('foods', 'write'), asyncHandler(async (req, res) => {
        const rest = await load(req);
        const { before, ...out } = await combos.save(rest._id, req.body, { role: 'ADMIN' });
        await recordAudit(req, 'food.combo_create', { entity: 'food', entityId: out.combo._id, after: { name: out.combo.name, price: out.combo.price, restaurantId: rest._id } });
        ok(res, out, 'Combo created', 201);
    }));
    r.put('/restaurants/:id/combos/:comboId', need('foods', 'write'), asyncHandler(async (req, res) => {
        const rest = await load(req);
        const { before, ...out } = await combos.save(rest._id, req.body, { comboId: req.params.comboId, role: 'ADMIN' });
        await recordAudit(req, 'food.combo_update', { entity: 'food', entityId: out.combo._id, before: { name: before?.name, price: before?.price }, after: { name: out.combo.name, price: out.combo.price } });
        ok(res, out, 'Combo updated');
    }));
    r.delete('/restaurants/:id/combos/:comboId', need('foods', 'write'), asyncHandler(async (req, res) => {
        const rest = await load(req);
        const { combo } = await combos.remove(rest._id, req.params.comboId);
        await recordAudit(req, 'food.combo_delete', { entity: 'food', entityId: combo._id, before: { name: combo.name, price: combo.price, restaurantId: rest._id } });
        ok(res, null, 'Combo deleted');
    }));

    // ------------------------------------------------------------------------------------------------ whole menu
    r.get('/restaurants/:id/menu', need('foods'), asyncHandler(async (req, res) => {
        const m = await menu.menu((await load(req))._id, req.query);
        ok(res, { ...m, sections: m.menu.sections });
    }));
    r.patch('/restaurants/:id/menu', need('foods', 'write'), asyncHandler(async (req, res) => {
        const rest = await load(req);
        const out = await menu.saveMenu(rest._id, req.body || {});
        await recordAudit(req, 'food.menu_bulk_update', { entity: 'restaurant', entityId: rest._id, meta: { updated: out.updated, pendingApproval: out.pendingApproval } });
        ok(res, { ...out, sections: out.menu.sections }, out.updated ? 'Menu saved' : 'Nothing to change');
    }));

    return r;
};
