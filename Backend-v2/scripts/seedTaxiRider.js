import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { FoodDeliveryPartner } from '../src/verticals/food/domains/delivery/deliveryPartner.model.js';

/**
 * Dev-only: an approved Food rider with the same phone as a seeded taxi driver, so the delivery app (which signs in as a Food/QC rider and
 * then links the taxi session by phone) can be tried with that driver.   node scripts/seedTaxiRider.js [phone] [name]
 */
const phone = process.argv[2] || '8000000101';
const name = process.argv[3] || 'Ramesh Verma';
await connectMongo();
const found = await FoodDeliveryPartner.findOne({ phone });
if (!found) await FoodDeliveryPartner.create({ phone, name, status: 'approved', city: 'Indore', state: 'Madhya Pradesh', vehicleType: 'bike', vehicleNumber: 'MP09TX1001' });
console.log(found ? 'rider already exists' : `rider created for ${phone}`);
await disconnectMongo();
