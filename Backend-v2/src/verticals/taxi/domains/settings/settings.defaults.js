/**
 * What each Taxi setting is when nobody has saved it. Values are strings ('1', '5') because that is how the panel's
 * inputs and the apps read them. Ported from the old backend's defaults, with two deliberate differences:
 *   - the dispatch search radius is 5 km (the old code carried a 50 km "local testing" fallback elsewhere);
 *   - the old brand ("Quick Drop", K9 contact numbers and e-mail) is not shipped as default data: contact fields start
 *     empty and the Master brand (Platform settings) fills the name and logo on read.
 */
export const DEFAULT_GENERAL = Object.freeze({
    app_name: 'Aodo',
    contact_phone_1: '',
    contact_phone_2: '',
    contact_booking_number: '',
    footer_1: '',
    footer_2: '',
    default_lat: '22.7196',
    default_lng: '75.8577',
    logo: '',
    favicon: '',
    brand_logo: '',
    landing_video_url: '',
});

const ON = '1';
export const DEFAULT_CUSTOMIZATION = Object.freeze({
    admin_theme_color: '#405189',
    landing_theme_color: '#0ab39c',
    sidebar_text_color: '#ffffff',
    disp_sidebar_bg: '#000000',
    disp_side_text: '#000000',
    primary_color: '#dc2626',
    accent_color: '#f97316',
    theme_mode: 'light',
    default_currency_code_for_mobile_app: 'INR',
    currency_symbol: '₹',
    default_country_code: 'IN',
    enable_waze_navigation: ON,
    show_instant_ride_feature_on_mobile_app: ON,
    enable_outstation_round_trip: ON,
    show_incentive_feature_for_driver: ON,
    enable_driver_loyalty: ON,
    enable_country_restrict_on_map: ON,
    enable_owner_module: ON,
    show_ride_otp: ON,
    enable_delivery_otp_load: ON,
    enable_delivery_otp_unload: ON,
    show_ride_without_destination: ON,
    enable_web_booking_feature: ON,
    enable_sub_vehicle_feature: ON,
    enable_landing_site: ON,
    enable_additional_charge_feature: ON,
    enable_driver_disapprove_on_update: ON,
    enable_support_ticket_feature: ON,
    enable_map_appearance_change_on_mobile_app: ON,
    enable_driver_leaderboard_feature: ON,
    enable_multiple_ride_feature: ON,
    enable_max_dist_feature: ON,
    enable_fixed_fare: ON,
    ...Object.fromEntries(['user', 'driver', 'owner'].flatMap((who) => ['email', 'mobile'].flatMap((via) => ['login', 'otp', 'password'].map((how) => [`${who}_${via}_${how}`, ON])))),
});

export const DEFAULT_TRANSPORT_RIDE = Object.freeze({
    enable_bus_service: '0',
    trip_dispatch_type: '3', // '1' one by one, '2' broadcast (5 at once), '3' smart batch (dispatch_batch_size nearest drivers at once, the next batch when they all let it go)
    dispatch_batch_size: '3',
    dispatch_cross_zone: '1', // '1' a driver just across a zone line may be offered the ride (the pickup itself must still be inside a zone); '0' same zone only
    maximum_time_for_accept_reject_bidding_ride: '60',
    maximum_time_for_find_drivers_for_bitting_ride: '300',
    maximum_time_for_find_drivers_for_regular_ride: '300',
    trip_accept_reject_duration_for_driver: '30',
    driver_search_radius: '5', // the radius a search STARTS with (km)
    dispatch_suggest_alternative: '1', // '1' when no driver of the chosen ride type can be found, offer the passenger the types that have one nearby (only they decide)
    dispatch_alternative_after_seconds: '20', // how long the search waits, with nobody left to ask, before it offers them
    dispatch_eta_sort: '1', // '1' among the nearest drivers, the one who can REACH the pickup soonest by road is asked first (needs the Google Maps server key; without it the straight-line order stands)
    dispatch_eta_candidates: '6', // how many of the nearest drivers get an ETA (one Google request per round, this many elements)
    driver_max_gps_accuracy: '100', // metres: a driver whose phone says its position is worse than this is asked only after the drivers with a good fix (0 = do not mind)
    driver_search_max_radius: '15', // ... and grows to, over driver_search_expand_seconds
    driver_search_expand_seconds: '45',
    bidding_ride_maximum_distance: '50',
    user_can_make_a_ride_after_x_miniutes: '15',
    minimum_time_for_search_drivers_for_schedule_ride: '1',
    minimum_time_for_starting_trip_drivers_for_schedule_ride: '15',
    can_round_the_bill_values: '1',
    enable_shipment_load_feature: '1',
    enable_shipment_unload_feature: '1',
    enable_digital_signature: '1',
    enable_eta_price_on_complete: '1',
    enable_secondary_ride: '0',
    max_dist_secondary_ride: '2',
    enable_my_route_booking_feature: '0',
    how_many_times_a_driver_can_enable_the_my_route_booking_per_day: '1',
});

export const DEFAULT_BID_RIDE = Object.freeze({
    bidding_low_percentage: '10',
    bidding_high_percentage: '20',
    bidding_amount_increase_or_decrease: '10',
    user_bidding_low_percentage: '10',
    user_bidding_high_percentage: '20',
    user_bidding_amount_increase_or_decrease: '10',
    user_fare_increase_wait_minutes: '2',
});

export const DEFAULT_WALLET = Object.freeze({
    minimum_wallet_amount_for_transfer: '100',
    driver_wallet_minimum_amount_to_get_an_order: '0',
    owner_wallet_minimum_amount_to_get_an_order: '100',
    minimum_amount_added_to_wallet: '500',
    enable_joining_bonus: ON,
    joining_bonus_for_user: '50',
    joining_bonus_for_driver: '50',
    show_wallet_feature_on_mobile_app: ON,
    show_wallet_feature_for_driver: ON,
    show_wallet_feature_for_owner: ON,
    enable_wallet_transfer_user: ON,
    enable_wallet_transfer_driver: ON,
    enable_wallet_transfer_owner: ON,
});

export const DEFAULT_TIP = Object.freeze({ enable_tips: ON, min_tip_amount: '10' });

export const DEFAULT_COUNTRY = Object.freeze({ default_country_code: 'IN', default_country_name: 'India', supported_countries: ['IN', 'US', 'AE'] });

export const SEED_COUNTRIES = Object.freeze([
    { name: 'India', code: 'IN' },
    { name: 'United Arab Emirates', code: 'AE' },
    { name: 'United Kingdom', code: 'GB' },
    { name: 'United States', code: 'US' },
]);

export const SEED_LANGUAGES = Object.freeze([
    { name: 'English', code: 'en', active: 1, default_status: 1 },
    { name: 'Hindi', code: 'hi', active: 1, default_status: 0 },
    { name: 'Arabic', code: 'ar', active: 0, default_status: 0 },
]);

export const DEFAULT_LANDING = Object.freeze({
    video_url: '',
    logo_url: '',
    hero_title: '',
    hero_description: '',
    hero_image_url: '',
    why_us_image_url: '',
    social_links: { facebook: '', twitter: '', instagram: '', linkedin: '', youtube: '' },
    contact_email: '',
    contact_phone: '',
    contact_address: '',
    contact_location: { lat: 26.7271, lng: 88.3953 },
    play_store_url: '',
    app_store_url: '',
    faqs: [],
    pages: { about_us: '', careers: '', newsroom: '', terms_conditions: '', privacy_policy: '', refund_policy: '', cancellation_policy: '' },
    header_footer: {},
});
