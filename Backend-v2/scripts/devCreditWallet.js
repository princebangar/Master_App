// Dev only: add money to a customer wallet of the in-memory dev backend.  node scripts/devCreditWallet.js <phone> <rupees>   (with MONGODB_URI from .devmem-uri)
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { credit, getBalance } from '../src/core/wallet/customerWallet.js';

const phone = process.argv[2];
const amount = Number(process.argv[3] || 500);
await connectMongo();
const u = await Customer.findOne({ phone }).lean();
if (!u) { console.log('no customer', phone); process.exit(1); }
await credit(String(u._id), amount, { referenceKey: `dev-credit-${Date.now()}`, title: 'Dev test credit' });
console.log('balance now', await getBalance(String(u._id)));
await disconnectMongo();
