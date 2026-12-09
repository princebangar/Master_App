import mongoose from 'mongoose';
import { createIncentives, zoneFilterOf } from '../../../../core/incentives/incentives.js';
import { FoodOrder } from '../../../../engines/commerce/orders/order.model.js';
import { ORDER_STATUS } from '../../../../engines/commerce/orders/orderStatus.js';

/**
 * The food rider's incentive ladder (segment `foodAndQuick`): counts the rider's DELIVERED food orders in the ladder's
 * window and zones; the rider's current zone is the zone of their latest order. Quick-commerce orders and bike parcels
 * will be added to the count when those verticals exist.
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));

export const createRiderIncentives = ({ Order = FoodOrder, now } = {}) => createIncentives({
    segment: 'foodAndQuick',
    ownerType: 'DELIVERY_PARTNER',
    driverKeyOf: (id) => `foodPartner:${id}`,
    countCompleted: (id, { start, end }, scope) => Order.countDocuments({
        'dispatch.deliveryPartnerId': oid(id), orderStatus: ORDER_STATUS.DELIVERED, 'deliveryState.deliveredAt': { $gte: start, $lte: end }, ...zoneFilterOf(scope),
    }),
    currentZoneOf: async (id) => (await Order.findOne({ 'dispatch.deliveryPartnerId': oid(id) }).sort({ updatedAt: -1 }).select('zoneId').lean())?.zoneId || null,
    ...(now ? { now } : {}),
});
