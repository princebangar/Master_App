// Copy and data for the public site (home, restaurant partner, delivery partner).
// Kept out of the lazily loaded WebGL modules so importing it never pulls Three.js into the main bundle.
// Every claim here is a feature that exists in the apps today. No numbers, no cities, by request.

// Android listings, from the applicationId in each app's android/app/build.gradle
export const PLAY_URL = 'https://play.google.com/store/apps/details?id=in.aodo.user'
export const RIDER_PLAY_URL = 'https://play.google.com/store/apps/details?id=in.aodo.driver'
export const PARTNER_PLAY_URL = 'https://play.google.com/store/apps/details?id=in.aodo.partner'

export const INTRO_KEY = 'aodo_intro_seen'

export const FONT_HREF =
  'https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,500;12..96,600&family=Figtree:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&display=swap'

export const HERO_SHAPES = [
  { key: 'brand', label: 'Aodo' },
  { key: 'food', label: 'Food' },
  { key: 'daily', label: 'Quick' },
]

export const STATEMENT =
  'Aodo is one app for the two things you order most: a proper meal from a kitchen you love, and the groceries that keep a home running. Order in a few taps, follow it live, pay your way.'
export const STATEMENT_ACCENT = ['meal', 'groceries']

export const WORLDS = [
  {
    key: 'food',
    kicker: 'Food delivery',
    title: 'Your favourite restaurants, at the door while it’s still hot',
    body: 'Browse full menus from kitchens around you and check out in a few taps. From the moment the restaurant accepts, you can see where your food is.',
    points: ['Menus from restaurants near you', 'Coupons applied at checkout', 'Your rider, live on the map', 'Pay online or cash on delivery'],
  },
  {
    key: 'daily',
    kicker: 'Quick',
    title: 'Milk, fruit and home basics, delivered in minutes',
    body: 'Ran out of eggs halfway through breakfast? Fill a basket from the store nearby and it is on its way before you have cleared the table.',
    points: ['Fresh fruit and vegetables', 'Dairy, bread and eggs', 'Snacks and household essentials', 'At your door in minutes'],
  },
]

export const TRACK_STEPS = [
  ['Order placed', 'Sent to the restaurant'],
  ['Accepted', 'The kitchen has it'],
  ['Being prepared', 'Your rider is assigned'],
  ['Picked up', 'On the road now'],
  ['Arriving', 'Almost at your door'],
  ['Delivered', 'Enjoy your meal'],
]

// Cards on the cylinder, cropped from the app's own banner art
export const ITEMS = [
  { id: 'biryani', name: 'Chicken biryani', world: 'Food' },
  { id: 'milk', name: 'Milk and dairy', world: 'Quick' },
  { id: 'paneer', name: 'Paneer curry', world: 'Food' },
  { id: 'tomatoes', name: 'Fresh vegetables', world: 'Quick' },
  { id: 'dal', name: 'Dal tadka', world: 'Food' },
  { id: 'apple', name: 'Fruit', world: 'Quick' },
  { id: 'naan', name: 'Butter naan', world: 'Food' },
  { id: 'eggs', name: 'Eggs', world: 'Quick' },
  { id: 'raita', name: 'Raita', world: 'Food' },
  { id: 'greens', name: 'Greens and herbs', world: 'Quick' },
].map((it) => ({ ...it, src: `/landing/items/${it.id}.webp` }))

// The small things, each one pinned to a line of the receipt beside it
export const THINGS = [
  { key: 'addr', title: 'Saved addresses', body: 'Save home, work and more once. Switch between them with a tap at checkout.' },
  { key: 'coupon', title: 'Coupons at checkout', body: 'Pick an offer and see the new total before you place the order.' },
  { key: 'pay', title: 'Pay the way you like', body: 'Pay online at checkout, or keep cash ready and pay the rider at your door.' },
  { key: 'rate', title: 'Rate and save favourites', body: 'Rate what you ordered and keep a wishlist of the dishes you love.' },
  { key: 'again', title: 'Order again', body: 'Every past order is one tap away from being your next one.' },
  { key: 'help', title: 'Help when something goes wrong', body: 'Raise a support ticket from the order itself and follow it until it is sorted.' },
]

export const STOPS = [
  ['Choose Food or Quick', 'Pick a restaurant, or fill a basket from the store nearby'],
  ['Place your order', 'Apply a coupon, then pay online or choose cash on delivery'],
  ['Follow it home', 'Watch your rider on the map until they reach your door'],
]

export const HOME_FAQ = [
  ['What can I order on Aodo?', 'Meals from restaurants, cafés and cloud kitchens near you, and everyday essentials on Quick, like fruit, vegetables, dairy, bread, eggs, snacks and household essentials from stores nearby.'],
  ['How do I pay?', 'Pay online at checkout, or choose cash on delivery and pay the rider when your order arrives. You can also apply a coupon before you pay.'],
  ['Can I see where my order is?', 'Yes. Once your order is accepted you can follow it in the app, and when it is picked up you can watch your rider on the map until they reach your door.'],
  ['Where do I get the app?', 'Aodo is on Google Play for Android phones. Install it, sign in with your phone number and set your delivery address.'],
  ['Can I save my addresses and order again?', 'Yes. Save home, work or any other address once, and reorder a past order from your order history in a couple of taps.'],
  ['What if something is wrong with my order?', 'Open the order in the app and raise a support ticket, or visit the Support page. Our team will pick it up from there.'],
]

export const PARTNER_PAGES = {
  restaurant: {
    path: '/restaurant-partner',
    title: 'Aodo for restaurants and stores',
    kicker: 'For restaurants and stores',
    headline: 'Bring your kitchen or your store to customers nearby',
    lead: 'List your menu or your shelves on Aodo, take orders from people around you, and run it all from one partner panel: menu, offers, timings, orders and earnings.',
    primary: { label: 'Register your business', to: '/partner' },
    secondary: { label: 'Get the partner app', href: PARTNER_PLAY_URL },
    audience: [
      ['Restaurants, cafés and cloud kitchens', 'Delivering cooked food, from a single outlet to several.'],
      ['Grocery, kirana and supermarkets', 'Selling fruit, vegetables, dairy and daily essentials.'],
    ],
    stepsTitle: 'From sign-up to your first order',
    steps: [
      ['Register', 'Choose restaurant or store and sign up with your phone number.'],
      ['Add your details', 'Business details, address, FSSAI and GST, PAN and your bank account.'],
      ['Get reviewed', 'Our team checks your application. You can follow its status any time.'],
      ['Go live', 'Set your menu or catalogue and timings, then start accepting orders.'],
    ],
    featuresTitle: 'Everything you need to run it',
    features: [
      ['menu', 'Menu and prices you control', 'Categories, items, prices and stock. Switch an item off the moment it runs out.'],
      ['offers', 'Offers your way', 'Coupons, combos, buy one get one and freebies, set up by you.'],
      ['clock', 'Timings and delivery radius', 'Set your opening hours, day slots and how far you deliver.'],
      ['orders', 'A live order screen', 'New orders come in with a sound. Accept, prepare and hand over to the rider.'],
      ['star', 'Ratings and reviews', 'See what customers say about you and every dish.'],
      ['wallet', 'Earnings and reports', 'Track earnings, download reports and withdraw to your bank account.'],
    ],
    faq: [
      ['Who can partner with Aodo?', 'Restaurants, cafés and cloud kitchens that deliver food, and grocery, kirana and supermarket stores that sell daily essentials.'],
      ['What documents do I need?', 'Keep your FSSAI licence, GST details, PAN and bank account details handy. The form tells you exactly what to upload.'],
      ['How long does approval take?', 'Once you submit, our team reviews your application. You can check its status any time from the partner page.'],
      ['How do I manage orders?', 'Use the partner panel on the web or the Aodo partner app to accept orders, update your menu and track earnings.'],
    ],
  },
  delivery: {
    path: '/delivery-partner',
    title: 'Deliver with Aodo',
    kicker: 'For delivery partners',
    headline: 'Deliver with Aodo, on your own schedule',
    lead: 'Pick up meals from restaurants and groceries from stores, and bring them to customers nearby. Go online when it suits you, and see every order, trip and payout in the rider app.',
    primary: { label: 'Get the rider app', href: RIDER_PLAY_URL },
    secondary: null,
    audience: [
      ['Anyone with a two-wheeler', 'Choose your vehicle when you sign up and deliver around your area.'],
      ['Full time or a few hours', 'There are no fixed shifts. Go online when you want to take orders.'],
    ],
    stepsTitle: 'Four steps to your first delivery',
    steps: [
      ['Download the app', 'Get the Aodo rider app from Google Play.'],
      ['Sign up', 'Verify your phone number and fill in your details.'],
      ['Add documents', 'Aadhaar, driving licence, vehicle RC, PAN and your bank account.'],
      ['Go online', 'Once you are verified, switch online and start accepting orders.'],
    ],
    featuresTitle: 'Built for the road',
    features: [
      ['power', 'Online when you want', 'One switch to start or stop taking orders. No fixed shifts.'],
      ['route', 'Directions to every stop', 'Pickup and drop addresses with the route on the map.'],
      ['wallet', 'Wallet and withdrawals', 'See what each trip earned and withdraw to your bank account.'],
      ['gift', 'Incentives and referrals', 'Check running incentives and invite friends to ride.'],
      ['history', 'Trip history', 'Every delivery you have made, with its details.'],
      ['help', 'Help inside the app', 'Reach support from the app whenever you are stuck.'],
    ],
    faq: [
      ['What do I need to start?', 'A smartphone, a vehicle, and your Aadhaar, driving licence, vehicle RC, PAN and bank account details.'],
      ['Do I have fixed hours?', 'No. Switch online in the app when you want to take orders, and offline when you are done.'],
      ['How do I get paid?', 'Your earnings show up in the wallet in the rider app, and you can withdraw them to your bank account.'],
      ['How long does verification take?', 'After you upload your documents, our team verifies them. The app shows your status until you are approved.'],
    ],
  },
}

export const reducedMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

export const isSmall = () => typeof window !== 'undefined' && window.matchMedia?.('(max-width: 860px)').matches

export const hasWebGL = () => {
  try {
    const c = document.createElement('canvas')
    return !!(c.getContext('webgl2') || c.getContext('webgl'))
  } catch {
    return false
  }
}
