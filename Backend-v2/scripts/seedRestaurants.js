import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodRestaurantCommission } from '../src/verticals/food/domains/admin/restaurantCommission.model.js';
import { FoodZone } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { AdminAccount } from '../src/core/identity/admin.model.js';
import { hashPassword } from '../src/core/identity/password.js';
import { zoneContains } from '../src/core/zones/geo.js';

/**
 * Dev-only: ten restaurants in Indore, so the Restaurants screens have something real to show.
 *   npm run seed:restaurants            add them (safe to run again: a restaurant that exists is left alone)
 *   npm run seed:restaurants -- --remove  take exactly these ten out again
 *
 * Seven are approved (one of them switched off for orders), two are waiting in Joining Requests, one is rejected, so
 * every tab and every action (approve, reject, ban, commission, edit, delete) has a row to try it on.
 *
 * Names, owners, phone numbers, PAN, GST, FSSAI and bank details are made up. The areas and map positions are real places
 * in Indore, so the zone is found from them. Every approved restaurant can sign in to the web portal with its email and
 * the password below.
 */
export const PORTAL_PASSWORD = 'Restaurant@123';
const ALL_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const img = (file) => `/food/${file}`; // the food photos shipped in Frontend/public/food

/** One entry per restaurant. `status` and `commission` decide what the admin screens show for it. */
export const RESTAURANTS = [
    {
        restaurantName: 'Sarafa Chaat Corner', ownerName: 'Rakesh Jain', phone: '9770010001', pureVeg: true,
        area: 'Sarafa Bazaar', addressLine1: 'Shop 14, Sarafa Bazaar, Near Rajwada', landmark: 'Opposite Rajwada Palace', pincode: '452002', lat: 22.7186, lng: 75.856,
        cuisines: ['Chaat', 'Street Food', 'Sweets'], open: '11:00', close: '23:30', minutes: 25, rating: 4.4, ratings: 2310, image: 'food1.jpeg',
        pan: 'BQRPJ4821M', fssai: '21523010000101', bank: ['504921667301', 'HDFC0001234', 'savings'], status: 'approved', commission: 15,
    },
    {
        restaurantName: 'Vijay Nagar Biryani House', ownerName: 'Imran Qureshi', phone: '9770010002', pureVeg: false,
        area: 'Vijay Nagar', addressLine1: '56, Scheme 74, Near C21 Mall', landmark: 'Next to Satya Sai Square', pincode: '452010', lat: 22.7533, lng: 75.8937,
        cuisines: ['Biryani', 'Mughlai', 'North Indian'], open: '11:30', close: '23:00', minutes: 35, rating: 4.2, ratings: 1840, image: 'chicken_biryani_deluxe.png',
        pan: 'CKLPQ7730H', fssai: '21523010000102', bank: ['318870042215', 'ICIC0000123', 'current'], status: 'approved', commission: 18,
    },
    {
        restaurantName: 'Rajwada Dal Bafla House', ownerName: 'Suresh Patidar', phone: '9770010003', pureVeg: true,
        area: 'Rajwada', addressLine1: '22, Kothari Market, Rajwada Chowk', landmark: 'Behind Gopal Mandir', pincode: '452001', lat: 22.7197, lng: 75.8545,
        cuisines: ['Malwa', 'Rajasthani', 'Thali'], open: '10:00', close: '22:30', minutes: 30, rating: 4.5, ratings: 960, image: 'food2.jpeg',
        pan: 'DMNPP2290R', fssai: '21523010000103', bank: ['771203998816', 'SBIN0000456', 'savings'], status: 'approved', commission: 14,
    },
    {
        restaurantName: 'Palasia Pizza Co.', ownerName: 'Karan Mehta', phone: '9770010004', pureVeg: false,
        area: 'Palasia', addressLine1: '3, Ground Floor, Treasure Island Road', landmark: 'Near Palasia Square', pincode: '452001', lat: 22.7244, lng: 75.8839,
        cuisines: ['Pizza', 'Italian', 'Pasta'], open: '12:00', close: '23:59', minutes: 35, rating: 4.1, ratings: 1280, image: 'masala_kulcha.png',
        pan: 'EHKPM5512C', fssai: '21523010000104', bank: ['602245871130', 'AXIS0000789', 'current'], status: 'approved', commission: 20,
    },
    {
        restaurantName: 'Bhawarkua Momos Hub', ownerName: 'Tenzin Dorjee', phone: '9770010005', pureVeg: false,
        area: 'Bhawarkua', addressLine1: '18, Bhawarkua Main Road', landmark: 'Near Bhawarkua Square', pincode: '452014', lat: 22.6925, lng: 75.868,
        cuisines: ['Momos', 'Chinese', 'Tibetan'], open: '12:00', close: '23:00', minutes: 25, rating: 4.0, ratings: 720, image: 'mushroom_manchurian.png',
        pan: 'FTDPD9087K', fssai: '21523010000105', bank: ['445120993376', 'KKBK0000321', 'savings'], status: 'approved', commission: 16,
    },
    {
        restaurantName: 'Geeta Bhawan Thali House', ownerName: 'Meena Agrawal', phone: '9770010006', pureVeg: true,
        area: 'Geeta Bhawan', addressLine1: '9, Geeta Bhawan Chauraha, South Tukoganj', landmark: 'Near Geeta Bhawan Mandir', pincode: '452001', lat: 22.7155, lng: 75.8764,
        cuisines: ['North Indian', 'Gujarati', 'Thali'], open: '11:00', close: '22:00', minutes: 30, rating: 4.6, ratings: 1500, image: 'paneer_tikka_masala.png',
        pan: 'GAMPA3341E', fssai: '21523010000106', bank: ['209877310045', 'PUNB0123400', 'savings'], status: 'approved', commission: 12,
    },
    {
        restaurantName: 'Saket South Express', ownerName: 'Venkatesh Iyer', phone: '9770010007', pureVeg: true,
        area: 'Saket Nagar', addressLine1: '41, Saket Nagar Main Road', landmark: 'Near Saket Chauraha', pincode: '452018', lat: 22.7109, lng: 75.8905,
        cuisines: ['South Indian', 'Dosa', 'Idli'], open: '07:30', close: '22:30', minutes: 25, rating: 4.3, ratings: 890, image: 'veg_biryani_aromatic.png',
        pan: 'HIVPI6604N', fssai: '21523010000107', bank: ['883014520096', 'IDFB0040001', 'savings'], status: 'approved', commission: 15, acceptingOrders: false,
    },
    {
        restaurantName: 'Scheme 54 Chinese Wok', ownerName: 'Anil Sharma', phone: '9770010008', pureVeg: false,
        area: 'Scheme No. 54', addressLine1: '27, Scheme 54, Vijay Nagar', landmark: 'Near Meghdoot Garden', pincode: '452010', lat: 22.7511, lng: 75.8947,
        cuisines: ['Chinese', 'Indo-Chinese', 'Fried Rice'], open: '12:00', close: '23:30', minutes: 35, image: 'chicken_fried_rice.png',
        pan: 'JSAPS1187B', fssai: '21523010000108', bank: ['120998743021', 'HDFC0005678', 'savings'], status: 'pending',
    },
    {
        restaurantName: 'AB Road Burger Barn', ownerName: 'Rohit Verma', phone: '9770010009', pureVeg: false,
        area: 'AB Road', addressLine1: '112, A.B. Road, Near Bombay Hospital', landmark: 'Opposite Industry House', pincode: '452008', lat: 22.728, lng: 75.881,
        cuisines: ['Burgers', 'Fast Food', 'Beverages'], open: '11:00', close: '23:59', minutes: 30, image: 'chicken_snack_chilly_1.png',
        pan: 'KRVPV7755D', fssai: '21523010000109', bank: ['730115492288', 'KKBK0000999', 'current'], status: 'pending',
    },
    {
        restaurantName: 'MG Road Kebab Junction', ownerName: 'Faizan Khan', phone: '9770010010', pureVeg: false,
        area: 'MG Road', addressLine1: '7, M.G. Road, Near Regal Square', landmark: 'Opposite Regal Cinema', pincode: '452001', lat: 22.722, lng: 75.8725,
        cuisines: ['Kebabs', 'Mughlai', 'Tandoor'], open: '18:00', close: '00:30', minutes: 40, image: 'wings_biryani_1.png',
        pan: 'LFKPK3320G', fssai: '21523010000110', fssaiExpiry: '2026-08-31', bank: ['655203871940', 'YESB0000222', 'savings'],
        status: 'rejected', rejectionReason: 'The FSSAI certificate has expired. Upload a valid license and apply again.',
    },
];

const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const build = ({ r, zoneId, adminId, passwordHash }) => {
    const approved = r.status === 'approved';
    const now = new Date();
    return {
        restaurantName: r.restaurantName, ownerName: r.ownerName, ownerEmail: `owner@${slug(r.restaurantName)}.seed.superapp.dev`,
        ownerPhone: r.phone, primaryContactNumber: r.phone, pureVegRestaurant: r.pureVeg,
        addressLine1: r.addressLine1, area: r.area, city: 'Indore', state: 'Madhya Pradesh', pincode: r.pincode, landmark: r.landmark,
        location: {
            type: 'Point', coordinates: [r.lng, r.lat], latitude: r.lat, longitude: r.lng,
            formattedAddress: `${r.addressLine1}, ${r.area}, Indore, Madhya Pradesh ${r.pincode}`,
            addressLine1: r.addressLine1, area: r.area, city: 'Indore', state: 'Madhya Pradesh', pincode: r.pincode, landmark: r.landmark,
        },
        ...(zoneId ? { zoneId } : {}),
        cuisines: r.cuisines, openingTime: r.open, closingTime: r.close, openDays: ALL_DAYS,
        estimatedDeliveryTime: `${r.minutes}-${r.minutes + 10} mins`, estimatedDeliveryTimeMinutes: r.minutes,
        panNumber: r.pan, nameOnPan: r.ownerName, gstRegistered: true, gstNumber: `23${r.pan}1Z5`, gstLegalName: r.restaurantName, gstAddress: `${r.addressLine1}, Indore`,
        fssaiNumber: r.fssai, fssaiExpiry: new Date(r.fssaiExpiry || '2027-11-30'),
        accountNumber: r.bank[0], ifscCode: r.bank[1], accountHolderName: r.ownerName, accountType: r.bank[2],
        profileImage: img(r.image), coverImage: img(r.image), menuImages: [img(r.image)],
        rating: r.rating || 0, totalRatings: r.ratings || 0,
        isAcceptingOrders: r.acceptingOrders !== false,
        status: r.status,
        ...(approved ? { approvedAt: now, commissionPercent: r.commission, portalPassword: passwordHash, portalPasswordSetAt: now } : {}),
        ...(r.status === 'rejected' ? { rejectedAt: now, rejectionReason: r.rejectionReason } : {}),
        _commission: approved ? { restaurantId: null, value: r.commission, createdBy: adminId } : null,
    };
};

const run = async () => {
    if (config.nodeEnv === 'production') throw new Error('seed:restaurants is for development only and refuses to run in production');
    const remove = process.argv.includes('--remove');
    await connectMongo();

    if (remove) {
        const rows = await FoodRestaurant.find({ ownerPhone: { $in: RESTAURANTS.map((x) => x.phone) }, deletedAt: null }).select('_id').lean();
        const ids = rows.map((x) => x._id);
        await FoodRestaurantCommission.deleteMany({ restaurantId: { $in: ids } });
        const gone = await FoodRestaurant.deleteMany({ _id: { $in: ids } });
        console.log(`Removed ${gone.deletedCount} seeded restaurant(s).`);
        return;
    }

    const zones = await FoodZone.find({ isActive: true, $or: [{ name: /indore/i }, { zoneName: /indore/i }] }).lean();
    const indore = zones[0];
    if (!indore) throw new Error('There is no active "Indore" zone. Create it in Zone Setup first, then run this again.');
    const admin = await AdminAccount.findOne({ email: 'admin@superapp.dev' }).select('_id').lean();
    const passwordHash = await hashPassword(PORTAL_PASSWORD);

    await FoodRestaurant.init();
    let added = 0; let skipped = 0;
    for (const r of RESTAURANTS) {
        const inside = zoneContains(indore, r.lat, r.lng);
        if (!inside) console.warn(`  ! ${r.restaurantName}: its position is outside the Indore zone, so it is saved without a zone.`);
        if (await FoodRestaurant.exists({ ownerPhone: r.phone, deletedAt: null })) { skipped += 1; continue; }
        const { _commission, ...doc } = build({ r, zoneId: inside ? indore._id : null, adminId: admin?._id || null, passwordHash });
        const created = await FoodRestaurant.create(doc);
        if (_commission) await FoodRestaurantCommission.create({ restaurantId: created._id, defaultCommission: { type: 'percentage', value: _commission.value }, notes: 'Seeded', createdBy: _commission.createdBy });
        added += 1;
    }
    const by = (s) => FoodRestaurant.countDocuments({ ownerPhone: { $in: RESTAURANTS.map((x) => x.phone) }, status: s, deletedAt: null });
    console.log(`Restaurants: ${added} added, ${skipped} already there.`);
    console.log(`In the database now (these ten): ${await by('approved')} approved, ${await by('pending')} pending, ${await by('rejected')} rejected.`);
    console.log(`Portal login for an approved one: owner@<name>.seed.superapp.dev / ${PORTAL_PASSWORD}`);
};

run()
    .catch((err) => { console.error(err.message); process.exitCode = 1; })
    .finally(() => disconnectMongo());
