# Backend-v2 folder structure

One codebase, one database, strict walls between parts ("modular monolith").

Dependency direction, one way only:

    apps  ->  verticals  ->  engines  ->  core  ->  platform

A folder may use folders to its right, never to its left. Verticals never import each
other.

```
Backend-v2/
  apps/
    api/            HTTP server and sockets (what the mobile apps and admin panel call)
    worker/         background process: queues, scheduled jobs, retries
  src/
    platform/       technical base, knows nothing about the business
    core/           business parts every vertical shares
    engines/        the 3 reusable order lifecycles
    verticals/      one folder per product (food, grocery, taxi, ...)
    compat/         old API paths kept alive for apps already in users' hands
    migrations/     database migrations and backfills
  tests/
    e2e/            full flows, success and failure paths
    parity/         same request to old and new backend, compare answers
    load/           peak-time load tests
  scripts/          seed data, one-off ops scripts
```

## src/platform  (technical base)
config, logger, errors, http middleware, db, redis, queue, socket, health, jobs,
module registry. No business words in here.

## src/core  (shared business parts)
| Folder | What lives there |
|---|---|
| system | health endpoints |
| identity | accounts, roles (user, vendor, rider, admin), sub-admin zone access |
| customers | addresses, favourites, reviews, customer profile |
| auth | login, tokens, sessions |
| otp | one-time passwords and their rate limits |
| zones | geo zones, is-this-address-serviceable, per-zone settings |
| pricing | fees, GST, surge, delivery charge (pure functions) |
| payments | Razorpay, webhooks, refunds, idempotency |
| wallet | user, vendor and rider wallets |
| ledger | append-only double-entry record of every rupee (integer paise) |
| dispatch | "assign someone" engine: offers, timeouts, retries |
| tracking | live location, ETA, routes, maps lookups |
| promotions | coupons, cashback, referral, incentives |
| notifications | push, SMS, WhatsApp, email, in-app inbox |
| support | tickets and chat |
| content | home banners, stories, CMS pages |
| settings | platform settings, feature flags, per-module kill switch |
| files | uploads, private documents, signed links |
| audit | record of admin actions |
| activity | a customer's history across all verticals |

## src/engines  (reusable lifecycles)
| Engine | Used by | Contains |
|---|---|---|
| commerce | food, quickCommerce, future delivery products | cart, checkout, orders, delivery, returns, settlement |
| mobility | taxi | ride state machine, fare, driver matching, safety |
| booking | serviceProvider (Pronto home services) | slots, worker assignment, job lifecycle, penalties |

## src/verticals  (one product each, only what is different)
food (built out below), quickCommerce (Daily Needs and Medical Store are store types
inside it), taxi, serviceProvider. A new product is a new folder here plus one line in
the registry.

### Inside a vertical
```
verticals/<name>/
  <name>.module.js     manifest: routes, jobs, sockets, permissions, kill switch
  domains/<domain>/    one business area, same files every time (see below)
  integrations/        third-party systems (e.g. petpooja)
  jobs/                recurring work for this vertical
  sockets/             realtime events for this vertical
  __tests__/           this vertical's end-to-end flows
```

### Inside a domain, the same files every time
```
<domain>.model.js         database schema, nothing else
<domain>.repository.js    the only place that queries the database
<domain>.service.js       business rules
<domain>.controller.js    HTTP only: read request, call service, send response
<domain>.routes.js        URLs, grouped by who calls them (user / vendor / rider / admin)
<domain>.validators.js    input rules (zod)
<domain>.events.js        things this domain announces (order.placed, ...)
__tests__/                unit and service tests for this domain
```
Small domains skip the files they do not need.

## verticals/food
```
verticals/food/
  food.module.js
  domains/
    restaurants/   restaurant profile, hours, documents, FSSAI, onboarding, approval
    menu/          categories (with sub-categories), dishes, variants, add-ons, stock
    wishlist/      the customer's favourite restaurants and dishes
    dining/        dining-in restaurants and table bookings
    offers/        food-specific offers and deals
    content/       food landing page, hero banners
    search/        food search
    chat/          customer, rider and support chat for food orders
    admin/         food admin only: dashboard, reports, settings
  integrations/
    petpooja/      POS webhook and sync
  jobs/            expire offers, FSSAI expiry alerts, manual-assign expiry
  sockets/         order tracking and rider-offer events
  __tests__/       food end-to-end flows
```
Orders, cart, checkout, delivery and returns are NOT here. They live in
engines/commerce because grocery and medical use the same ones. Food only plugs its own
rules into them.
