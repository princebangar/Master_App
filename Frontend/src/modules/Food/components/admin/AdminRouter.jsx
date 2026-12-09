import { Suspense, lazy } from "react";
import { Routes, Route, Navigate, Outlet, useLocation } from "react-router-dom";
import { currentAdminBase } from "./AdminSidebar";

import VerticalVocabulary from "./VerticalVocabulary";
import ProtectedRoute from "./ProtectedRoute";
import AdminLayout from "./AdminLayout";
import Loader from "@food/components/Loader";
import { useFeatureFlags, adminModuleOn } from "@/config/featureFlags";
import { masterSidebarMenu } from "@food/utils/masterSidebarMenu";

const AdminOverview = lazy(() => import("@food/pages/admin/overview/AdminOverview"));
const AdminHome = lazy(() => import("@food/pages/admin/AdminHome"));
const PointOfSale = lazy(() => import("@food/pages/admin/PointOfSale"));
const StatusMonitor = lazy(() => import("@food/pages/admin/dashboard/StatusMonitor"));
const AdminProfile = lazy(() => import("@food/pages/admin/AdminProfile"));
const AdminSettings = lazy(() => import("@food/pages/admin/AdminSettings"));
const PlatformSettings = lazy(() => import("@food/pages/admin/master/PlatformSettings"))
const MasterTickets = lazy(() => import("@food/pages/admin/master/MasterTickets"))
const MasterEmergency = lazy(() => import("@food/pages/admin/master/MasterEmergency"))
const MasterReviews = lazy(() => import("@food/pages/admin/master/MasterReviews"))
const MasterFaqs = lazy(() => import("@food/pages/admin/master/MasterFaqs"))
const MasterDeliveryEarnings = lazy(() => import("@food/pages/admin/master/DeliveryEarnings"))
const MasterPromotions = lazy(() => import("@food/pages/admin/master/PromoCeiling"))
const MasterZones = lazy(() => import("@food/pages/admin/master/MasterZones"))
const OrderBatching = lazy(() => import("@food/pages/admin/master/OrderBatching"))
// Master's own Delivery Management pages: the same screens as the Food and Taxi
// panels, opened inside Master (links between them stay in Master).
const TaxiDriverList = lazy(() => import("@/modules/Taxi/modules/admin/pages/drivers/DriverList"))
const TaxiPendingDrivers = lazy(() => import("@/modules/Taxi/modules/admin/pages/drivers/PendingDrivers"))
const TaxiDriverDetails = lazy(() => import("@/modules/Taxi/modules/admin/pages/drivers/DriverDetails"))
const TaxiDriverCreate = lazy(() => import("@/modules/Taxi/modules/admin/pages/drivers/CreateDriver"))
const TaxiDriverEdit = lazy(() => import("@/modules/Taxi/modules/admin/pages/drivers/EditDriver"))
const PartnerDocuments = lazy(() => import("@/modules/Taxi/modules/admin/pages/drivers/GlobalDocuments"))
const PaymentMethodsSettings = lazy(() => import("@/modules/Food/pages/admin/master/PaymentMethodsSettings"))
const PickupVerificationSettings = lazy(() => import("@/modules/Food/pages/admin/master/PickupVerificationSettings"))
const BulkOrderSettings = lazy(() => import("@/modules/Food/pages/admin/master/BulkOrderSettings"))
const PartnerDocumentForm = lazy(() => import("@/modules/Taxi/modules/admin/pages/drivers/DriverDocumentForm"))
const NewRefundRequests = lazy(() => import("@food/pages/admin/refunds/NewRefundRequests"));
const FoodApproval = lazy(() => import("@food/pages/admin/restaurant/FoodApproval"));
const OrdersPage = lazy(() => import("@food/pages/admin/orders/OrdersPage"));
const OrderDetectDelivery = lazy(() => import("@food/pages/admin/OrderDetectDelivery"));
const Category = lazy(() => import("@food/pages/admin/categories/Category"));
const FeeSettings = lazy(() => import("@food/pages/admin/fee-settings/FeeSettings"));
const FreeDeliveryPage = lazy(() => import("@food/pages/admin/free-delivery/FreeDeliveryPage"));
const DeliveryRadiusPage = lazy(() => import("@food/pages/admin/delivery-radius/DeliveryRadiusPage"));
const NinetyNineStore = lazy(() => import("@food/pages/admin/promotions/NinetyNineStore"));
const PackagingCharges = lazy(() => import("@food/pages/admin/packaging/PackagingCharges"));
const ReferralSettings = lazy(() => import("@food/pages/admin/referral-settings/ReferralSettings"));
// Restaurant Management
const ZoneSetup = lazy(() => import("@food/pages/admin/restaurant/ZoneSetup"));
const AddZone = lazy(() => import("@food/pages/admin/restaurant/AddZone"));
const ViewZone = lazy(() => import("@food/pages/admin/restaurant/ViewZone"));
const AllZonesMap = lazy(() => import("@food/pages/admin/restaurant/AllZonesMap"));
const DeliveryBoyViewMap = lazy(() => import("@food/pages/admin/restaurant/DeliveryBoyViewMap"));
const RestaurantsList = lazy(() => import("@food/pages/admin/restaurant/RestaurantsList"));
const AddRestaurant = lazy(() => import("@food/pages/admin/restaurant/AddRestaurant"));
const JoiningRequest = lazy(() => import("@food/pages/admin/restaurant/JoiningRequest"));
const RestaurantCommission = lazy(() => import("@food/pages/admin/restaurant/RestaurantCommission"));
const CommissionSchedules = lazy(() => import("@food/pages/admin/restaurant/CommissionSchedules"));
const MonetizationMode = lazy(() => import("@food/pages/admin/settings/MonetizationMode"));
const RestaurantFreebieOffers = lazy(() => import("@food/pages/admin/restaurant/RestaurantFreebieOffers"));
const RestaurantBogoOffers = lazy(() => import("@food/pages/admin/restaurant/RestaurantBogoOffers"));
const RestaurantComplaints = lazy(() => import("@food/pages/admin/restaurant/RestaurantComplaints"));
const RestaurantReviews = lazy(() => import("@food/pages/admin/restaurant/RestaurantReviews"));
const RestaurantsBulkImport = lazy(() => import("@food/pages/admin/restaurant/RestaurantsBulkImport"));
const RestaurantsBulkExport = lazy(() => import("@food/pages/admin/restaurant/RestaurantsBulkExport"));
const DocumentReviews = lazy(() => import("@food/pages/admin/restaurant/DocumentReviews"));
const PartnerDocumentsSettings = lazy(() => import("@food/pages/admin/restaurant/PartnerDocumentsSettings"));
const OutletReviews = lazy(() => import("@food/pages/admin/restaurant/OutletReviews"));
const BrandsPage = lazy(() => import("@food/pages/admin/brands/BrandsPage"));
const BrandDetail = lazy(() => import("@food/pages/admin/brands/BrandDetail"));
// Food Management
const FoodsList = lazy(() => import("@food/pages/admin/foods/FoodsList"));
const ItemBrands = lazy(() => import("@food/pages/admin/foods/ItemBrands"));
const Store99 = lazy(() => import("@food/pages/admin/foods/Store99"));
const Combos = lazy(() => import("@food/pages/admin/foods/Combos"));
const PriceAdjustment = lazy(() => import("@food/pages/admin/foods/PriceAdjustment"));
const AddonsList = lazy(() => import("@food/pages/admin/addons/AddonsList"));
// Promotions Management
const BasicCampaign = lazy(() => import("@food/pages/admin/campaigns/BasicCampaign"));
const FoodCampaign = lazy(() => import("@food/pages/admin/campaigns/FoodCampaign"));
const Coupons = lazy(() => import("@food/pages/admin/Coupons"));
const Cashback = lazy(() => import("@food/pages/admin/Cashback"));
const Banners = lazy(() => import("@food/pages/admin/Banners"));
const PromotionalBanner = lazy(() => import("@food/pages/admin/PromotionalBanner"));
const NewAdvertisement = lazy(() => import("@food/pages/admin/advertisement/NewAdvertisement"));
const AdRequests = lazy(() => import("@food/pages/admin/advertisement/AdRequests"));
const AdsList = lazy(() => import("@food/pages/admin/advertisement/AdsList"));

// Help & Support
const Chattings = lazy(() => import("@food/pages/admin/Chattings"));
const ContactMessages = lazy(() => import("@food/pages/admin/master/MasterEnquiries"));
const SafetyEmergencyReports = lazy(() => import("@food/pages/admin/master/MasterSafety"));
// Customer Management
const Customers = lazy(() => import("@food/pages/admin/Customers"));
const SupportTickets = lazy(() => import("@food/pages/admin/SupportTickets"));
const AddFund = lazy(() => import("@food/pages/admin/wallet/AddFund"));
const Bonus = lazy(() => import("@food/pages/admin/wallet/Bonus"));
const PaymentMonitor = lazy(() => import("@food/pages/admin/payments/PaymentMonitor"));
const LoyaltyPointReport = lazy(() => import("@food/pages/admin/loyalty-point/Report"));
const SubscribedMailList = lazy(() => import("@food/pages/admin/SubscribedMailList"));
// Deliveryman Management
const DeliveryCashLimit = lazy(() => import("@food/pages/admin/DeliveryCashLimit"));
const CashLimitSettlement = lazy(() => import("@food/pages/admin/CashLimitSettlement"));
const DeliveryWithdrawal = lazy(() => import("@food/pages/admin/DeliveryWithdrawal"));
const DeliveryBoyWallet = lazy(() => import("@food/pages/admin/DeliveryBoyWallet"));
const DeliveryEmergencyHelp = lazy(() => import("@food/pages/admin/DeliveryEmergencyHelp"));
const OrderHelpRequests = lazy(() => import("@food/pages/admin/delivery-partners/OrderHelpRequests"));
const DeliverySupportTickets = lazy(() => import("@food/pages/admin/DeliverySupportTickets"));
const JoinRequest = lazy(() => import("@food/pages/admin/delivery-partners/JoinRequest"));
const AddDeliveryman = lazy(() => import("@food/pages/admin/delivery-partners/AddDeliveryman"));
const DeliverymanList = lazy(() => import("@food/pages/admin/delivery-partners/DeliverymanList"));
const DeliverymanReviews = lazy(() => import("@food/pages/admin/delivery-partners/DeliverymanReviews"));
const DeliverymanBonus = lazy(() => import("@food/pages/admin/delivery-partners/DeliverymanBonus"));
const EarningAddons = lazy(() => import("@food/pages/admin/delivery-partners/EarningAddons"));
const DeliveryEarnings = lazy(() => import("@food/pages/admin/delivery-partners/DeliveryEarnings"));
// Disbursement Management
// Report Management
const TransactionReport = lazy(() => import("@food/pages/admin/reports/TransactionReport"));
const ExpenseReport = lazy(() => import("@food/pages/admin/reports/ExpenseReport"));
const DisbursementReportRestaurants = lazy(() => import("@food/pages/admin/reports/DisbursementReportRestaurants"));
const DisbursementReportDeliverymen = lazy(() => import("@food/pages/admin/reports/DisbursementReportDeliverymen"));
const RegularOrderReport = lazy(() => import("@food/pages/admin/reports/RegularOrderReport"));
const CampaignOrderReport = lazy(() => import("@food/pages/admin/reports/CampaignOrderReport"));
const RestaurantReport = lazy(() => import("@food/pages/admin/reports/RestaurantReport"));
const FeedbackExperienceReport = lazy(() => import("@food/pages/admin/reports/FeedbackExperienceReport"));
const TaxReport = lazy(() => import("@food/pages/admin/reports/TaxReport"));
const RestaurantVATReport = lazy(() => import("@food/pages/admin/reports/RestaurantVATReport"));
// Transaction Management
const RestaurantWithdraws = lazy(() => import("@food/pages/admin/transactions/RestaurantWithdraws"));
const WithdrawMethod = lazy(() => import("@food/pages/admin/transactions/WithdrawMethod"));
// Employee Management
const EmployeeRole = lazy(() => import("@food/pages/admin/employees/EmployeeRole"));
const AddEmployee = lazy(() => import("@food/pages/admin/employees/AddEmployee"));
const EmployeeList = lazy(() => import("@food/pages/admin/employees/EmployeeList"));
// Business Settings
const BusinessSetup = lazy(() => import("@food/pages/admin/settings/BusinessSetup"));
const OrderCancellation = lazy(() => import("@food/pages/admin/OrderCancellation"));
const DeliveryInstructions = lazy(() => import("@food/pages/admin/DeliveryInstructions"));
const EmailTemplate = lazy(() => import("@food/pages/admin/settings/EmailTemplate"));
const ThemeSettings = lazy(() => import("@food/pages/admin/settings/ThemeSettings"));
const Gallery = lazy(() => import("@food/pages/admin/settings/Gallery"));
const LoginSetup = lazy(() => import("@food/pages/admin/settings/LoginSetup"));
const TermsAndCondition = lazy(() => import("@food/pages/admin/settings/TermsAndCondition"));
const PrivacyPolicy = lazy(() => import("@food/pages/admin/settings/PrivacyPolicy"));
const AboutUs = lazy(() => import("@food/pages/admin/settings/AboutUs"));
const RefundPolicy = lazy(() => import("@food/pages/admin/settings/RefundPolicy"));
const ShippingPolicy = lazy(() => import("@food/pages/admin/settings/ShippingPolicy"));
const CancellationPolicy = lazy(() => import("@food/pages/admin/settings/CancellationPolicy"));
const ReactRegistration = lazy(() => import("@food/pages/admin/settings/ReactRegistration"));
const HelpSupportContent = lazy(() => import("@food/pages/admin/settings/HelpSupportContent"));
const CmsPageEditor = lazy(() => import("@food/pages/admin/settings/CmsPageEditor"));
// System Settings
const FirebaseNotification = lazy(() => import("@food/pages/admin/system/FirebaseNotification"));
const OfflinePaymentSetup = lazy(() => import("@food/pages/admin/system/OfflinePaymentSetup"));
const JoinUsPageSetup = lazy(() => import("@food/pages/admin/system/JoinUsPageSetup"));
const AnalyticsScript = lazy(() => import("@food/pages/admin/system/AnalyticsScript"));
const AISetup = lazy(() => import("@food/pages/admin/system/AISetup"));
const AppWebSettings = lazy(() => import("@food/pages/admin/system/AppWebSettings"));
const NotificationChannels = lazy(() => import("@food/pages/admin/system/NotificationChannels"));
const NotificationBroadcast = lazy(() => import("@food/pages/admin/system/NotificationBroadcast"));
const AdminNotifications = lazy(() => import("@food/pages/admin/system/AdminNotifications"));
const LandingPageSettings = lazy(() => import("@food/pages/admin/system/LandingPageSettings"));
const PageMetaData = lazy(() => import("@food/pages/admin/system/PageMetaData"));
const ReactSite = lazy(() => import("@food/pages/admin/system/ReactSite"));
const CleanDatabase = lazy(() => import("@food/pages/admin/system/CleanDatabase"));
const AddonActivation = lazy(() => import("@food/pages/admin/system/AddonActivation"));
const LandingPageManagement = lazy(() => import("@food/pages/admin/system/LandingPageManagement"));
const DiningManagement = lazy(() => import("@food/pages/admin/system/DiningManagement"));
const DiningList = lazy(() => import("@food/pages/admin/system/DiningList"));
const EditRestaurant = lazy(() => import("@food/pages/admin/restaurant/EditRestaurant"));
const OutletsPage = lazy(() => import("@food/pages/admin/outlets/OutletsPage"));
const OutletForm = lazy(() => import("@food/pages/admin/outlets/OutletForm"));
const AdminLogin = lazy(() => import("@food/pages/admin/auth/AdminLogin"));
const AdminSignup = lazy(() => import("@food/pages/admin/auth/AdminSignup"));
const AdminForgotPassword = lazy(() => import("@food/pages/admin/auth/AdminForgotPassword"));
// The Services admin. Lazy, so it is only downloaded when opened.
const SPAdminRoutes = lazy(() => import("@sp/admin/routes"));
// One admin-accounts screen for every panel (food, quick commerce, taxi).
// Stock per product size, per store (quick commerce only).
const StockManager = lazy(() => import("@food/pages/shared/StockManager"));
// Food dishes are not counted: this page switches a dish on or off (Food only).
const FoodAvailability = lazy(() => import("@food/pages/admin/foods/FoodAvailability"));
const FoodSubadmins = lazy(() => import("@food/pages/admin/management/FoodSubadmins"));
const FoodSubadminCreate = lazy(() => import("@food/pages/admin/management/FoodSubadminCreate"));

/**
 * The admin pages for one vertical.
 *
 * Rendered at BOTH /admin/food and /admin/quick-commerce. Quick-commerce is a fork of
 * this repo's own food module, so its admin API is the same route table on a different
 * prefix (/v1/qc/admin instead of /v1/food/admin) -- there is no second UI to port, and
 * shipping one would mean maintaining two copies of the same screens.
 *
 * The prefix swap happens once, in the axios request interceptor, keyed on the browser
 * path. Nothing below needs to know which vertical it is serving.
 */
/** Seller pages, by sub-path: shown under /restaurants (Food) and /stores (Quick Commerce). */
const SELLER_PAGES = [
  ["", RestaurantsList],
  ["add", AddRestaurant],
  ["edit/:id", EditRestaurant],
  ["joining-request", JoiningRequest],
  ["commission", RestaurantCommission],
  ["commission-schedules", CommissionSchedules],
  ["monetization-mode", MonetizationMode],
  ["free-item-offers", RestaurantFreebieOffers],
  ["bogo-offers", RestaurantBogoOffers],
  ["complaints", RestaurantComplaints],
  ["reviews", RestaurantReviews],
  ["bulk-import", RestaurantsBulkImport],
  ["bulk-export", RestaurantsBulkExport],
  ["document-reviews", DocumentReviews],
  ["sign-up-documents", PartnerDocumentsSettings],
  ["outlet-reviews", OutletReviews],
]

/** In the Quick Commerce panel a /restaurants address is the /stores one. */
function StoresRedirect({ children }) {
  const location = useLocation()
  const base = currentAdminBase(location.pathname)
  if (base !== "/admin/food" && location.pathname.startsWith(`${base}/restaurants`)) {
    const to = location.pathname.replace(`${base}/restaurants`, `${base}/stores`) + location.search
    return <Navigate to={to} replace />
  }
  return children
}

/**
 * A sidebar entry whose screen already exists under another address (or as a
 * filtered view of one). Stays inside the panel the operator is in.
 */
function PanelRedirect({ to }) {
  const location = useLocation()
  return <Navigate to={`${currentAdminBase(location.pathname)}${to}`} replace />
}

const verticalAdminRoutes = (
  <>
            <Route index element={<AdminHome />} />
            <Route path="point-of-sale" element={<PointOfSale />} />
            <Route path="status-monitor" element={<StatusMonitor />} />
            <Route path="profile" element={<AdminProfile />} />
            <Route path="settings" element={<AdminSettings />} />
            
            {/* ORDER MANAGEMENT */}
            <Route path="orders/all" element={<OrdersPage statusKey="all" />} />
            <Route path="orders/scheduled" element={<OrdersPage statusKey="scheduled" />} />
            <Route path="orders/bulk" element={<OrdersPage statusKey="bulk" />} />
            <Route path="orders/bulk-waiting" element={<OrdersPage statusKey="bulk-waiting" />} />
            <Route path="orders/bulk-no-rider" element={<OrdersPage statusKey="bulk-no-rider" />} />
            <Route path="orders/pending" element={<OrdersPage statusKey="pending" />} />
            <Route path="orders/accepted" element={<OrdersPage statusKey="accepted" />} />
            <Route path="orders/rejected" element={<OrdersPage statusKey="rejected" />} />
            <Route path="orders/preparing" element={<OrdersPage statusKey="preparing" />} />
            <Route path="orders/processing" element={<OrdersPage statusKey="preparing" />} />
            <Route path="orders/ready-for-pickup" element={<OrdersPage statusKey="ready-for-pickup" />} />
            <Route path="orders/assigned-to-delivery" element={<OrdersPage statusKey="assigned-to-delivery" />} />
            <Route path="orders/out-for-delivery" element={<OrdersPage statusKey="out-for-delivery" />} />
            <Route path="orders/food-on-the-way" element={<OrdersPage statusKey="out-for-delivery" />} />
            <Route path="orders/delivered" element={<OrdersPage statusKey="delivered" />} />
            <Route path="orders/cancellation-requested" element={<OrdersPage statusKey="cancellation-requested" />} />
            <Route path="orders/canceled" element={<OrdersPage statusKey="canceled" />} />
            <Route path="orders/restaurant-cancelled" element={<OrdersPage statusKey="rejected" />} />
            <Route path="order-detect-delivery" element={<OrderDetectDelivery />} />
            <Route path="order-refunds/new" element={<NewRefundRequests />} />

            {/* OVERVIEW SCREENS: summary pages the sidebar opens first */}
            <Route path="orders/overview" element={<AdminOverview kind="orders" />} />
            <Route path="payments/overview" element={<AdminOverview kind="payments" />} />
            <Route path="finance" element={<AdminOverview kind="finance" />} />
            <Route path="reports/overview" element={<AdminOverview kind="reports" />} />
            <Route path="reports/revenue" element={<AdminOverview kind="revenue" />} />
            <Route path="reports/delivery" element={<AdminOverview kind="delivery" />} />
            <Route path="reports/customers" element={<AdminOverview kind="customers" />} />

            {/* SIDEBAR ENTRIES THAT OPEN AN EXISTING SCREEN */}
            <Route path="finance/cash-reconciliation" element={<PanelRedirect to="/cash-limit-settlement" />} />
            <Route path="finance/commissions" element={<PanelRedirect to="/restaurant-report" />} />
            <Route path="finance/tax" element={<PanelRedirect to="/tax-report" />} />
            <Route path="customers/complaints" element={<PanelRedirect to="/support/tickets" />} />
            <Route path="customers/blocked" element={<PanelRedirect to="/customers?status=blocked" />} />
            <Route path="delivery-partners/documents" element={<PanelRedirect to="/delivery-partners/join-request" />} />
            <Route path="delivery-partners/assignments" element={<PanelRedirect to="/orders/assigned-to-delivery" />} />
            <Route path="delivery-partners/history" element={<PanelRedirect to="/orders/delivered" />} />
            <Route path="delivery-partners/performance" element={<PanelRedirect to="/delivery-partners/reviews" />} />
            <Route path="foods/variants" element={<PanelRedirect to="/foods" />} />

            {/* PAYMENT MANAGEMENT */}
            <Route path="payments/all" element={<OrdersPage statusKey="payments-all" />} />
            <Route path="payments/pending" element={<OrdersPage statusKey="payment-pending" />} />
            <Route path="payments/failed" element={<OrdersPage statusKey="payment-failed" />} />
            <Route path="payments/successful" element={<OrdersPage statusKey="successful-payments" />} />
            <Route path="payments/offline" element={<OrdersPage statusKey="offline-payments" />} />
            <Route path="payments/refund-pending" element={<OrdersPage statusKey="refund-pending" />} />
            <Route path="payments/refunded" element={<OrdersPage statusKey="refunded" />} />

            {/* Backwards compatibility aliases for old payment routes under orders/ */}
            <Route path="orders/payment-failed" element={<Navigate to="/admin/food/payments/failed" replace />} />
            <Route path="orders/refunded" element={<Navigate to="/admin/food/payments/refunded" replace />} />
            <Route path="orders/offline-payments" element={<Navigate to="/admin/food/payments/offline" replace />} />

            {/* RESTAURANT MANAGEMENT */}
            <Route path="zone-setup" element={<ZoneSetup />} />
            <Route path="zone-setup/map" element={<AllZonesMap />} />
            <Route path="zone-setup/delivery-boy-view" element={<DeliveryBoyViewMap />} />
            <Route path="zone-setup/add" element={<AddZone />} />
            <Route path="zone-setup/edit/:id" element={<AddZone />} />
            <Route path="zone-setup/view/:id" element={<ViewZone />} />
            <Route path="food-approval" element={<FoodApproval />} />
            {/* The seller pages. Food calls them restaurants; Quick and Medical
                call them stores, under /stores (a /restaurants address there
                redirects). Same screens either way, from one list. */}
            {/* Outlets sit under a restaurant (brand). Food only: the sidebar hides them in Quick Commerce. */}
            <Route path="outlets" element={<OutletsPage />} />
            <Route path="outlets/add" element={<OutletForm />} />
            <Route path="outlets/edit/:id" element={<OutletForm />} />
            <Route path="outlets/documents" element={<DocumentReviews outletsOnly />} />
            {SELLER_PAGES.map(([sub, Page]) => (
              <Route key={`restaurants/${sub}`} path={sub ? `restaurants/${sub}` : "restaurants"} element={<StoresRedirect><Page /></StoresRedirect>} />
            ))}
            {SELLER_PAGES.map(([sub, Page]) => (
              <Route key={`stores/${sub}`} path={sub ? `stores/${sub}` : "stores"} element={<Page />} />
            ))}

            {/* FOOD & CATEGORY MANAGEMENT */}
            <Route path="categories" element={<Category />} />
            <Route path="fee-settings" element={<FeeSettings />} />
            <Route path="free-delivery" element={<FreeDeliveryPage />} />
            <Route path="delivery-radius" element={<DeliveryRadiusPage />} />
            <Route path="99-store" element={<NinetyNineStore />} />
            <Route path="packaging-charges" element={<PackagingCharges />} />
            <Route path="referral-settings" element={<ReferralSettings />} />
            <Route path="foods" element={<FoodsList />} />
            <Route path="store-99" element={<Store99 />} />
            <Route path="combos" element={<Combos />} />
            <Route path="price-adjustment" element={<PriceAdjustment />} />
            <Route path="food/list" element={<FoodsList />} />
            <Route path="addons" element={<AddonsList />} />

            {/* PROMOTIONS, CUSTOMERS, DELIVERYMEN, etc. */}
            <Route path="campaigns/basic" element={<BasicCampaign />} />
            <Route path="campaigns/food" element={<FoodCampaign />} />
            <Route path="coupons" element={<Coupons />} />
            <Route path="cashback" element={<Cashback />} />
            <Route path="banners" element={<Banners />} />
            <Route path="promotional-banner" element={<PromotionalBanner />} />
            <Route path="advertisement" element={<AdsList />} />
            <Route path="advertisement/new" element={<NewAdvertisement />} />
            <Route path="advertisement/requests" element={<AdRequests />} />
            
            <Route path="chattings" element={<Chattings />} />
            <Route path="contact-messages" element={<ContactMessages />} />
            <Route path="safety-emergency-reports" element={<SafetyEmergencyReports />} />
            
            <Route path="customers" element={<Customers />} />
            <Route path="support-tickets" element={<SupportTickets />} />
            <Route path="wallet/add-fund" element={<AddFund />} />
            <Route path="wallet/bonus" element={<Bonus />} />
            <Route path="payment-monitor" element={<PaymentMonitor />} />
            <Route path="loyalty-point/report" element={<LoyaltyPointReport />} />
            <Route path="subscribed-mail-list" element={<SubscribedMailList />} />

            <Route path="delivery-cash-limit" element={<DeliveryCashLimit />} />
            <Route path="cash-limit-settlement" element={<CashLimitSettlement />} />
            <Route path="delivery-withdrawal" element={<DeliveryWithdrawal />} />
            <Route path="delivery-boy-wallet" element={<DeliveryBoyWallet />} />
            <Route path="delivery-emergency-help" element={<DeliveryEmergencyHelp />} />
            <Route path="delivery-partners/order-help" element={<OrderHelpRequests />} />
            <Route path="delivery-support-tickets" element={<DeliverySupportTickets />} />
            <Route path="delivery-partners" element={<DeliverymanList />} />
            <Route path="delivery-partners/add" element={<AddDeliveryman />} />
            <Route path="delivery-partners/join-request" element={<JoinRequest />} />
            <Route path="delivery-partners/reviews" element={<DeliverymanReviews />} />
            <Route path="delivery-partners/bonus" element={<DeliverymanBonus />} />
            <Route path="delivery-partners/earning-addons" element={<EarningAddons />} />
            <Route path="delivery-partners/earnings" element={<DeliveryEarnings />} />


            {/* REPORTS & SETTINGS */}
            <Route path="transaction-report" element={<TransactionReport />} />
            <Route path="expense-report" element={<ExpenseReport />} />
            <Route path="disbursement-report/restaurants" element={<DisbursementReportRestaurants />} />
            <Route path="disbursement-report/deliverymen" element={<DisbursementReportDeliverymen />} />
            <Route path="order-report/regular" element={<RegularOrderReport />} />
            <Route path="order-report/campaign" element={<CampaignOrderReport />} />
            <Route path="restaurant-report" element={<RestaurantReport />} />
            <Route path="customer-report/feedback-experience" element={<FeedbackExperienceReport />} />
            <Route path="tax-report" element={<TaxReport />} />
            <Route path="restaurant-vat-report" element={<RestaurantVATReport />} />
            
            <Route path="restaurant-withdraws" element={<RestaurantWithdraws />} />
            <Route path="withdraw-method" element={<WithdrawMethod />} />
            
             <Route path="employee-role" element={<Navigate to="../management/admins" replace />} />
             <Route path="employees" element={<Navigate to="../management/admins" replace />} />
             <Route path="employees/add" element={<Navigate to="../management/admins/create" replace />} />

            {/* SUBADMIN MANAGEMENT */}
            {/* One admin-accounts screen for every panel, under Master. */}
            <Route path="management/admins" element={<FoodSubadmins />} />
            <Route path="management/admins/create" element={<FoodSubadminCreate />} />
            <Route path="management/admins/edit/:id" element={<FoodSubadminCreate />} />

            {/* SYSTEM & BUSINESS SETTINGS */}
            <Route path="business-setup" element={<BusinessSetup />} />
            <Route path="order-cancellation" element={<OrderCancellation />} />
            <Route path="delivery-instructions" element={<DeliveryInstructions />} />
            <Route path="email-template" element={<EmailTemplate />} />
            <Route path="theme-settings" element={<ThemeSettings />} />
            <Route path="gallery" element={<Gallery />} />
            <Route path="login-setup" element={<LoginSetup />} />
            <Route path="business-settings/fcm-index" element={<FirebaseNotification />} />
            <Route path="pages-social-media/terms" element={<TermsAndCondition />} />
            <Route path="pages-social-media/privacy" element={<PrivacyPolicy />} />
            <Route path="pages-social-media/about" element={<AboutUs />} />
            <Route path="pages-social-media/refund" element={<RefundPolicy />} />
            <Route path="pages-social-media/shipping" element={<ShippingPolicy />} />
            <Route path="pages-social-media/cancellation" element={<CancellationPolicy />} />
            <Route path="pages-social-media/react-registration" element={<ReactRegistration />} />
            <Route path="pages-social-media/help-support" element={<HelpSupportContent />} />
            <Route path="cms/:slug" element={<CmsPageEditor />} />
            
            <Route path="3rd-party-configurations/firebase" element={<FirebaseNotification />} />
            <Route path="3rd-party-configurations/offline-payment" element={<OfflinePaymentSetup />} />
            <Route path="3rd-party-configurations/join-us" element={<JoinUsPageSetup />} />
            <Route path="3rd-party-configurations/analytics" element={<AnalyticsScript />} />
            <Route path="3rd-party-configurations/ai" element={<AISetup />} />
            <Route path="app-web-settings" element={<AppWebSettings />} />
            <Route path="notifications" element={<AdminNotifications />} />
            <Route path="broadcast-notification" element={<NotificationBroadcast />} />
            <Route path="notification-channels" element={<NotificationChannels />} />
            <Route path="landing-page-settings/admin" element={<LandingPageSettings type="admin" />} />
            <Route path="landing-page-settings/react" element={<LandingPageSettings type="react" />} />
            <Route path="page-meta-data" element={<PageMetaData />} />
            <Route path="react-site" element={<ReactSite />} />
            <Route path="clean-database" element={<CleanDatabase />} />
            <Route path="addon-activation" element={<AddonActivation />} />
            <Route path="hero-banner-management" element={<LandingPageManagement />} />
            <Route path="dining-management" element={<DiningManagement />} />
            <Route path="dining-list" element={<DiningList />} />

            {/* SUPPORT & FEEDBACK: tickets, safety reports, enquiries, reviews, emergency numbers, FAQs. */}
            <Route path="support/tickets" element={<MasterTickets />} />
            <Route path="support/safety" element={<SafetyEmergencyReports />} />
            <Route path="support/enquiries" element={<ContactMessages />} />
            <Route path="support/emergency" element={<MasterEmergency />} />
            <Route path="support/reviews" element={<MasterReviews />} />
            <Route path="support/faqs" element={<MasterFaqs />} />

            {/* Brand, payment keys, money rules, legal pages. */}
            <Route path="platform-settings" element={<PlatformSettings />} />
            <Route path="platform-settings/:tab" element={<PlatformSettings />} />
  </>
);

/*
 * Master > Feature flags: a module switched off is gone from the panel. Its pages redirect to the first module
 * still on (or Master), so an old bookmark or a typed URL does not open an empty screen. The server refuses the
 * module's API anyway (404).
 */
const adminLandingPath = (flags) => {
  if (adminModuleOn(flags, "food")) return "/admin/food";
  if (adminModuleOn(flags, "quickCommerce")) return "/admin/quick-commerce";
  if (adminModuleOn(flags, "taxi")) return "/taxi/admin/dashboard";
  if (adminModuleOn(flags, "serviceProvider")) return "/admin/sp/dashboard";
  return "/admin/master/settings";
};

/** /admin: the first module that is on. */
function AdminLanding() {
  const flags = useFeatureFlags();
  return <Navigate to={adminLandingPath(flags)} replace />;
}

/** Renders the module's pages only while it is on (children, or the nested routes). */
function ModuleGate({ module, children }) {
  const flags = useFeatureFlags();
  if (!adminModuleOn(flags, module)) return <Navigate to={adminLandingPath(flags)} replace />;
  return children || <Outlet />;
}

/*
 * Food off: the Food panel is gone, but Master keeps opening the shared screens that live under /admin/food
 * (customers, CMS pages, fee settings, zones...). Those, and only those, stay reachable.
 */
const masterFoodPaths = masterSidebarMenu
  .flatMap((section) => section.items || [])
  .flatMap((item) => (item.path ? [item] : item.subItems || []))
  .filter((item) => !String(item.label || "").startsWith("Food ·")) // Food's own screens gathered in Master go with Food
  .map((item) => item.path)
  .filter((path) => typeof path === "string" && path.startsWith("/admin/food/"));
function FoodGate() {
  const flags = useFeatureFlags();
  const { pathname } = useLocation();
  if (adminModuleOn(flags, "food")) return <Outlet />;
  const shared = masterFoodPaths.some((path) => pathname === path || pathname.startsWith(`${path}/`));
  return shared ? <Outlet /> : <Navigate to={adminLandingPath(flags)} replace />;
}

export default function AdminRouter() {
  return (
    <Suspense fallback={<Loader />}>
      <Routes>
        {/* Protected Routes - With Layout */}
        {/* Admin Login - Same as earlier */}
        <Route path="login" element={<AdminLogin />} />
        <Route path="forgot-password" element={<AdminForgotPassword />} />
        <Route path="signup" element={<AdminSignup />} />

        {/* Protected Routes - With Layout */}
        <Route
          element={
            <ProtectedRoute>
              <AdminLayout />
            </ProtectedRoute>
          }
        >
          {/* SERVICE PROVIDER ADMIN (switched off in the developer panel's feature flags). Inside master's AdminLayout so it
              gets the same sidebar (menu: utils/spSidebarMenu.js) as every other panel. */}
          <Route path="sp/*" element={<ModuleGate module="serviceProvider"><SPAdminRoutes /></ModuleGate>} />

          {/* Default Admin Redirect */}
          <Route path="/" element={<AdminLanding />} />

          {/*
            MASTER / GLOBAL
            Outside every vertical, on purpose. These are the rules that apply to all
            of them, so the screen exists ONCE and is reached at the same URL whatever
            panel the operator came from. It is deliberately not part of
            verticalAdminRoutes: those get re-pointed per vertical by rewriting URLs
            and substituting words in the menu, which is right for screens that exist
            once per vertical and wrong for a screen that does not.
          */}
          <Route path="master/settings" element={<PlatformSettings />} />
          <Route path="master/settings/:tab" element={<PlatformSettings />} />
          {/* Help & Support: opened here, inside Master, never in the Food panel. */}
          <Route path="master/support" element={<Navigate to="/admin/master/support/tickets" replace />} />
          <Route path="master/support/tickets" element={<MasterTickets />} />
          <Route path="master/support/safety" element={<SafetyEmergencyReports />} />
          <Route path="master/support/enquiries" element={<ContactMessages />} />
          <Route path="master/support/emergency" element={<MasterEmergency />} />
          <Route path="master/support/reviews" element={<MasterReviews />} />
          <Route path="master/support/faqs" element={<MasterFaqs />} />
          <Route path="master/delivery-earnings" element={<MasterDeliveryEarnings />} />
          <Route path="master/promotions" element={<MasterPromotions />} />
          <Route path="master/order-batching" element={<OrderBatching />} />
          <Route path="master/zones" element={<MasterZones />} />
          <Route path="master/delivery-partners" element={<DeliverymanList />} />
          <Route path="master/delivery-partners/join-requests" element={<JoinRequest />} />
          <Route element={<ModuleGate module="taxi" />}>
            <Route path="master/taxi-drivers" element={<TaxiDriverList />} />
            <Route path="master/taxi-drivers/pending" element={<TaxiPendingDrivers />} />
            <Route path="master/taxi-drivers/create" element={<TaxiDriverCreate />} />
            <Route path="master/taxi-drivers/edit/:id" element={<TaxiDriverEdit />} />
            <Route path="master/taxi-drivers/:id" element={<TaxiDriverDetails />} />
          </Route>
          <Route path="master/partner-documents" element={<PartnerDocuments />} />
          <Route path="master/payment-methods" element={<PaymentMethodsSettings />} />
          <Route path="master/pickup-verification" element={<PickupVerificationSettings />} />
          <Route path="master/bulk-orders" element={<BulkOrderSettings />} />
          <Route path="master/partner-documents/create" element={<PartnerDocumentForm />} />
          <Route path="master/partner-documents/edit/:id" element={<PartnerDocumentForm />} />
          <Route path="master/admins" element={<FoodSubadmins />} />
          <Route path="master/admins/create" element={<FoodSubadminCreate />} />
          <Route path="master/admins/edit/:id" element={<FoodSubadminCreate />} />

          {/* FOOD ADMIN - All food related routes nested here */}
          {/* FOOD ADMIN */}
          <Route path="food/*" element={<FoodGate />}>
            {verticalAdminRoutes}
            {/* Brands with several outlets: Food only (a Quick Commerce store has no brand). */}
            {/* Food dishes are not counted per size; availability is set on the dish. (Quick Commerce has its own /stock.) */}
            <Route path="stock" element={<FoodAvailability />} />
            <Route path="brands" element={<BrandsPage />} />
            {/* The makes a dish is sold under: feeds the Brand dropdown of the dish forms and "Shop by brand" in the customer app. */}
            <Route path="item-brands" element={<ItemBrands />} />
            <Route path="brands/:id" element={<BrandDetail />} />
          </Route>

          {/* TAXI ADMIN - Redirect to integrated taxi admin */}
          <Route path="taxi/*" element={<Navigate to="/taxi/admin/dashboard" replace />} />


                    {/* QUICK COMMERCE ADMIN - the same screens, pointed at /v1/qc/admin. */}
          {/* The vocabulary layer rewrites the shared screens' copy (Food -> Product,
              Restaurant -> Seller) for every screen in this subtree, present and
              future, instead of forking dozens of components for their strings. */}
          <Route
            path="quick-commerce/*"
            element={
              <ModuleGate module="quickCommerce">
                <VerticalVocabulary>
                  <Outlet />
                </VerticalVocabulary>
              </ModuleGate>
            }
          >
            {verticalAdminRoutes}
            <Route path="stock" element={<StockManager scope="admin" />} />
            <Route path="products" element={<FoodsList />} />
          </Route>

        </Route>

        {/* Redirect unknown admin routes to food admin */}
        <Route path="*" element={<Navigate to="/admin/food" replace />} />
      </Routes>
    </Suspense>
  );
}
