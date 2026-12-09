import mongoose from 'mongoose';
import { QCSeller } from '../../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { QCCategory } from '../../src/verticals/quickCommerce/domains/menu/category.model.js';
import { QCItem } from '../../src/verticals/quickCommerce/domains/menu/food.model.js';

let seq = 0;
const next = () => (seq += 1);

export const oid = () => new mongoose.Types.ObjectId();

/** An approved restaurant that takes orders. Phone and name are unique per call. */
export const makeRestaurant = async (over = {}) => {
    const n = next();
    return QCSeller.create({
        restaurantName: `Restaurant ${n}`,
        ownerName: 'Owner',
        ownerPhone: `98000${String(n).padStart(5, '0')}`,
        status: 'approved',
        ...over,
    });
};

/** A global (admin) category, approved and active. */
export const makeCategory = async (over = {}) => {
    const n = next();
    return QCCategory.create({ name: `Category ${n}`, ...over });
};

/** An orderable dish: approved, active and available. */
export const makeItem = async (restaurantId, over = {}) => {
    const n = next();
    return QCItem.create({ restaurantId, name: `Dish ${n}`, price: 100, ...over });
};

/** Insert a category exactly as the OLD backend stored early rows: no approval fields. */
export const insertLegacyCategory = async (over = {}) => {
    const n = next();
    const doc = { name: `Legacy ${n}`, isActive: true, sortOrder: 0, createdAt: new Date(), updatedAt: new Date(), ...over };
    const { insertedId } = await QCCategory.collection.insertOne(doc);
    return { _id: insertedId, ...doc };
};
