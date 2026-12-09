/**
 * The CMS pages the Food admin edits. One editor (CmsPageEditor) serves all of them.
 *
 * `slug`  is the admin address:   /admin/food/cms/<slug>
 * `key`   is the stored page:     GET/PUT /food/admin/pages-social-media/<key>  (collection cms_pages)
 *         and the public read:    GET /food/pages/<key>
 *
 * Pages that already existed keep their old key (terms, privacy, about, refund, cancellation, shipping,
 * terms_restaurant, terms_delivery) so the text an admin already wrote, and the links the apps already use, still work.
 * "Delivery Policy" is stored under `shipping` for that reason.
 */
export const CMS_PAGES = [
  { slug: "about-us", key: "about", title: "About Us", hint: "Who you are and what the platform does." },
  { slug: "terms-and-conditions", key: "terms", title: "Terms & Conditions", hint: "The terms customers accept when they use the app." },
  { slug: "privacy-policy", key: "privacy", title: "Privacy Policy", hint: "What data is collected and how it is used." },
  { slug: "cancellation-policy", key: "cancellation", title: "Cancellation Policy", hint: "When and how an order can be cancelled, and any charges." },
  { slug: "refund-policy", key: "refund", title: "Refund Policy", hint: "When a refund is given and how long it takes." },
  { slug: "delivery-policy", key: "shipping", title: "Delivery Policy", hint: "Delivery areas, timings, fees and what happens on a delay." },
  { slug: "faq", key: "faq", title: "FAQ", hint: "Common questions and their answers." },
  { slug: "how-it-works", key: "how_it_works", title: "How It Works", hint: "The steps from choosing food to getting it delivered." },
  { slug: "restaurant-partner-terms", key: "terms_restaurant", title: "Restaurant Partner Terms", hint: "The agreement a restaurant accepts to join the platform." },
  { slug: "delivery-partner-terms", key: "terms_delivery", title: "Delivery Partner Terms", hint: "The agreement a delivery partner accepts to ride with the platform." },
  { slug: "commission-policy", key: "commission_policy", title: "Commission Policy", hint: "The commission charged to partners and how it is settled." },
  { slug: "packaging-policy", key: "packaging_policy", title: "Packaging Policy", hint: "Packaging standards and packaging charges." },
]

export const cmsPageBySlug = (slug) => CMS_PAGES.find((p) => p.slug === slug) || null
