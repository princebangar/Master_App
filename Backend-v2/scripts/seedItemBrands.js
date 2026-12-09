/**
 * Demo "Shop by brand" data: 10 item brands (food_item_brands) and a brand tag on matching dishes (food_items.itemBrandId).
 * Idempotent: brands are upserted by name; a dish that already has a brand is left alone.
 * Run: node scripts/seedItemBrands.js
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import { FoodItemBrand } from '../src/verticals/food/domains/menu/itemBrand.model.js';
import { FoodItem } from '../src/verticals/food/domains/menu/food.model.js';

const BRANDS = [
  { name: 'Amul', dishes: ['Kulhad Lassi', 'Sweet Lassi', 'Masala Chaas'] },
  { name: 'Haldiram\'s', dishes: ['Raj Kachori', 'Dahi Vada', 'Tikki Chaat', 'Chaat Combo Platter', 'Moong Dal Halwa'] },
  { name: 'Ching\'s Secret', dishes: ['Veg Hakka Noodles', 'Veg Manchurian Gravy', 'Chicken Schezwan Gravy', 'Chilli Chicken Dry'] },
  { name: 'Nescafé', dishes: ['Cold Coffee', 'Filter Coffee'] },
  { name: 'Lipton', dishes: ['Darjeeling Iced Tea', 'Lemon Iced Tea'] },
  { name: 'Coca-Cola', dishes: ['Fresh Lime Soda'] },
  { name: 'Oreo', dishes: ['Oreo Shake'] },
  { name: 'Cadbury', dishes: ['Choco Lava Cake'] },
  { name: 'McCain', dishes: ['French Fries'] },
  { name: 'Venky\'s', dishes: ['Chicken Nuggets', 'Chicken Sausage Pizza', 'Chicken Burger Combo'] },
];

await mongoose.connect(process.env.MONGODB_URI);
let order = 0;
for (const b of BRANDS) {
  const nameNormalized = b.name.toLowerCase();
  const brand = await FoodItemBrand.findOneAndUpdate(
    { nameNormalized, deletedAt: null },
    { $setOnInsert: { name: b.name, nameNormalized, status: 'active', sortOrder: order++ } },
    { upsert: true, new: true },
  );
  const r = await FoodItem.updateMany(
    { name: { $in: b.dishes }, $or: [{ itemBrandId: null }, { itemBrandId: { $exists: false } }] },
    { $set: { itemBrandId: brand._id } },
  );
  console.log(`${b.name}: ${r.modifiedCount} dish(es) tagged`);
}
await mongoose.disconnect();
