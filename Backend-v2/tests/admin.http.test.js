// The admin panel API tests, run one suite after another in ONE process, so only one in-memory MongoDB replica set
// is alive at a time (six files starting six replica sets in parallel made mongod crash on a loaded machine).
import './admin/auth.http.js';
import './admin/guards.http.js';
import './admin/catalog.http.js';
import './admin/orders.http.js';
import './admin/delivery.http.js';
import './admin/content.http.js';
import './admin/restaurantTools.http.js';
import './admin/brands.http.js';
import './admin/outlets.http.js';
import './admin/adminPages.http.js';
import './admin/moneyTools.http.js';
import './admin/taxiAccess.http.js';
import './admin/taxiCatalog.http.js';
import './admin/taxiSettings.http.js';
import './admin/taxiDrivers.http.js';
import './admin/taxiPassengers.http.js';
import './admin/taxiRides.http.js';
import './admin/taxiRealtime.http.js';
import './admin/taxiTripsAdmin.http.js';
import './admin/taxiMoney.http.js';
import './admin/taxiFinance.http.js';
import './admin/taxiDashboard.http.js';
import './admin/taxiSafety.http.js';
import './admin/taxiPromos.http.js';
import './admin/taxiOutstation.http.js';
import './admin/taxiRental.http.js';
