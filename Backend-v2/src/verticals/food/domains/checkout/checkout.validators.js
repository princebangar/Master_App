import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { MAX_ORDER_LINES } from './quote.service.js';

/**
 * Input rules for the checkout endpoints. A field the server never trusts (price, name) is still ACCEPTED
 * so shipped apps that send it keep working, but is not required and is never read.
 *
 * Each field a client really sends has to be DECLARED here: zod strips anything undeclared before pricing
 * sees it. That is how the add-ons (the app sends them as `addons`, the web as `addonIds`), the tip and the
 * freebie claim each silently did nothing in the old code: a ₹200 dish with a ₹30 add-on was billed ₹200 and
 * the kitchen never saw the add-on, the tip line was always zero, and the Add button for a freebie never took.
 */

const label = z.preprocess(
    (v) => (v == null || v === '' ? v : ({ home: 'Home', office: 'Office', work: 'Office' }[String(v).trim().toLowerCase()] || 'Other')),
    z.enum(['Home', 'Office', 'Other']),
).optional();

const orderItem = z.object({
    itemId: z.string({ required_error: 'Item id required', invalid_type_error: 'Item id must be text' }).min(1, 'Item id required'),
    quantity: z.number({ required_error: 'Quantity required', invalid_type_error: 'Quantity must be a number' }).int('Quantity must be a whole number').min(1, 'Quantity must be at least 1'),
    variantId: z.string().optional(),
    // Accepted for old clients; the server prices from the menu and never reads these.
    name: z.string().optional(),
    price: z.number().optional(),
    variantName: z.string().optional(),
    variantPrice: z.number().optional(),
    isVeg: z.boolean().optional(),
    image: z.string().optional(),
    notes: z.string().max(500).optional(),
    addonIds: z.array(z.string()).max(60).optional(),
    addons: z.array(z.union([z.string(), z.object({}).passthrough()])).max(60).optional(),
}).passthrough();

const calculateAddress = z.object({
    label,
    name: z.string().optional(),
    fullName: z.string().optional(),
    street: z.string().optional(),
    additionalDetails: z.string().optional(),
    city: z.string().optional(),
    state: z.string().optional(),
    zipCode: z.string().optional(),
    phone: z.string().optional(),
    formattedAddress: z.string().optional(),
    address: z.string().optional(),
    _id: z.string().optional(),
    id: z.string().optional(),
    location: z.object({
        type: z.literal('Point').optional(),
        coordinates: z.tuple([z.number(), z.number()]).optional(),
    }).optional(),
});

const zodMessage = (error) => {
    const first = error?.issues?.[0];
    const path = first?.path?.length ? first.path.join('.') : '';
    return path ? `${path}: ${first?.message || 'Validation failed'}` : first?.message || 'Validation failed';
};

const calculateSchema = z.object({
    items: z.array(orderItem, { required_error: 'At least one item required', invalid_type_error: 'items must be a list' })
        .min(1, 'At least one item required')
        .max(MAX_ORDER_LINES, `An order can have at most ${MAX_ORDER_LINES} different items`),
    restaurantId: z.string({ required_error: 'Restaurant id required', invalid_type_error: 'Restaurant id must be text' }).min(1, 'Restaurant id required'),
    // Either shape of address: the object, or the id of one of the customer's saved addresses.
    address: calculateAddress.optional(),
    deliveryAddress: calculateAddress.optional(),
    deliveryAddressId: z.string().optional(),
    zoneId: z.string().optional(),
    couponCode: z.string().max(60).optional(),
    // The rider's, and the customer's to choose. Bounded again server-side in the bill.
    tip: z.number().min(0).optional(),
    tipAmount: z.number().min(0).optional(),
    deliveryFleet: z.string().optional(),
    claimFreebie: z.boolean().optional(),
});

export function validateCalculateOrderDto(body) {
    const result = calculateSchema.safeParse(body && typeof body === 'object' ? body : {});
    if (!result.success) throw ApiError.badRequest(zodMessage(result.error));
    const data = result.data;
    return data.deliveryAddress && !data.address ? { ...data, address: data.deliveryAddress } : data;
}
