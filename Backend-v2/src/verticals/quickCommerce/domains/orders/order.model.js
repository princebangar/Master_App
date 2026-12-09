import mongoose from 'mongoose';
import { createOrderModel } from '../../../../engines/commerce/orders/order.model.js';

/** A Quick Commerce order (collection `qc_orders`): the commerce engine's order model, bound to QC's own stores and zones. */
export const QCOrder = createOrderModel({ modelName: 'QCOrder', collection: 'qc_orders', idPrefix: 'QCO', restaurantModel: 'QCSeller', zoneModel: 'QCZone', riderModel: 'QCDeliveryPartner', addonModel: 'QCAddon',
    // Stock claimed when the order was placed, and given back at most once if it dies (see stock/inventory.service.js).
    extraFields: { stockReservedAt: { type: Date, default: null }, stockRestoredAt: { type: Date, default: null },
        // One entry per refunded return, written in the same update that reserves its money, so a retry cannot refund twice.
        returnRefunds: { type: [{ returnId: { type: mongoose.Schema.Types.ObjectId }, amount: Number, _id: false }], default: undefined },
    },
});
