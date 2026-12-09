// QC admin panel API tests, one suite after another in ONE process (one in-memory replica set at a time).
import './qcadmin/catalog.http.js';
import './qcadmin/orders.http.js';
import './qcadmin/delivery.http.js';
import './qcadmin/content.http.js';
import './qcadmin/restaurantTools.http.js';
import './qcadmin/adminPages.http.js';
import './qcadmin/moneyTools.http.js';
import './qcadmin/stock.http.js';
import './qcadmin/guards.http.js';
