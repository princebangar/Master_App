// /restaurant-partner and /delivery-partner: one layout, filled from PARTNER_PAGES in content.js
import { motion } from 'framer-motion'
import {
  Bike, BarChart3, Clock, Gift, History, LifeBuoy, ListChecks, Navigation, Power, Star, Store, Tag, UtensilsCrossed, Wallet,
} from 'lucide-react'
import './landing.css'
import { PARTNER_PAGES } from './content'
import { ArrowButton, Faq, SiteFooter, SiteNav, StoreButton, useReveal, useSitePage } from './chrome'

const EASE = [0.22, 1, 0.36, 1]
const ICONS = {
  menu: UtensilsCrossed, offers: Tag, clock: Clock, orders: ListChecks, star: Star, wallet: Wallet,
  power: Power, route: Navigation, gift: Gift, history: History, help: LifeBuoy, chart: BarChart3,
}

function RestaurantVisual() {
  return (
    <div className="ao-kot" role="img" aria-label="Kitchen order tickets: a new order waiting to be accepted, with two more behind it">
      <div className="ao-kot__ticket ao-kot__ticket--back2" aria-hidden="true"><span>#AD 2509 · Ready for pickup</span></div>
      <div className="ao-kot__ticket ao-kot__ticket--back1" aria-hidden="true"><span>#AD 2514 · Preparing</span></div>
      <div className="ao-kot__ticket">
        <header><span className="ao-kot__brand">New order</span><span className="ao-num">Just now</span></header>
        <p className="ao-kot__meta ao-num">#AD 2517 · 2 items · Delivery</p>
        <ul>
          <li><span className="ao-veg ao-veg--non" /><span>Chicken dum biryani</span><span className="ao-num">× 1</span></li>
          <li><span className="ao-veg" /><span>Raita</span><span className="ao-num">× 1</span></li>
        </ul>
        <p className="ao-kot__note">Note: less spicy, please</p>
        <div className="ao-kot__actions"><span className="ao-kot__reject">Reject</span><span className="ao-kot__accept">Accept order</span></div>
      </div>
    </div>
  )
}

const RIDE_ROUTE = 'M 70 300 L 200 300 Q 220 300 220 280 L 220 140 Q 220 120 240 120 L 310 120'

function RiderVisual() {
  return (
    <div className="ao-phone" role="img" aria-label="The rider app: a map with the route from pickup to drop, and a new delivery to accept">
      <div className="ao-phone__screen">
        <svg className="ao-phone__map" viewBox="0 0 360 560" preserveAspectRatio="xMidYMin slice" aria-hidden="true">
          <rect width="360" height="560" fill="#0c1534" />
          <g fill="#111c42">
            {[[0, 0, 50, 100], [90, 0, 110, 100], [240, 0, 120, 100], [0, 140, 50, 140], [90, 140, 110, 140], [240, 140, 120, 140], [0, 320, 50, 240], [90, 320, 110, 240], [240, 320, 120, 240]].map(([x, y, w, h]) => (
              <rect key={`${x}-${y}`} x={x + 4} y={y + 4} width={w - 8} height={h - 8} rx="8" />
            ))}
          </g>
          <rect x="102" y="152" width="86" height="116" rx="10" fill="#14321f" opacity=".9" />
          <path d={RIDE_ROUTE} stroke="#1d2a5c" strokeWidth="6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          <path d={RIDE_ROUTE} className="ao-phone__route" stroke="#9ee03a" strokeWidth="6" fill="none" strokeLinecap="round" strokeLinejoin="round" pathLength="1" />
          <circle cx="70" cy="300" r="10" fill="#eef1fa" />
          <circle cx="310" cy="120" r="16" fill="#9ee03a" opacity=".2" />
          <circle cx="310" cy="120" r="9" fill="#9ee03a" />
        </svg>
        <div className="ao-phone__top">
          <span><span className="ao-dot" />You are online</span>
          <span className="ao-switch is-on" aria-hidden="true"><span /></span>
        </div>
        <div className="ao-phone__sheet">
          <div className="ao-phone__sheet-head"><strong>New delivery</strong><span className="ao-num">0:24</span></div>
          <ol className="ao-phone__stops">
            <li><span className="ao-phone__pin" /><span><small>Pickup</small>Shahi Handi</span></li>
            <li><span className="ao-phone__pin ao-phone__pin--drop" /><span><small>Drop</small>Sunrise Residency</span></li>
          </ol>
          <div className="ao-kot__actions"><span className="ao-kot__reject">Skip</span><span className="ao-kot__accept">Accept</span></div>
        </div>
      </div>
    </div>
  )
}

export default function PartnerPage({ kind }) {
  const page = PARTNER_PAGES[kind]
  const scrolled = useSitePage(`${page.title} · Aodo`)
  useReveal([kind])
  const rise = { hidden: { opacity: 0, y: 14 }, show: (i) => ({ opacity: 1, y: 0, transition: { duration: 0.7, ease: EASE, delay: 0.1 + i * 0.07 } }) }
  const AudienceIcon = kind === 'delivery' ? Bike : Store

  return (
    <div className="ao">
      <SiteNav scrolled={scrolled} />
      <main>
        <section className="ao-phero">
          <div className="ao-wrap ao-phero__grid">
            <div className="ao-phero__copy">
              <motion.p className="ao-eyebrow" initial="hidden" animate="show" custom={0} variants={rise}><span className="ao-dot" />{page.kicker}</motion.p>
              <motion.h1 initial="hidden" animate="show" custom={1} variants={rise}>{page.headline}</motion.h1>
              <motion.p className="ao-hero__lead" initial="hidden" animate="show" custom={2} variants={rise}>{page.lead}</motion.p>
              <motion.div className="ao-hero__actions" initial="hidden" animate="show" custom={3} variants={rise}>
                {page.primary.href
                  ? <StoreButton href={page.primary.href} top="Get the rider app on" />
                  : <ArrowButton to={page.primary.to} tone="primary">{page.primary.label}</ArrowButton>}
                {page.secondary && <StoreButton href={page.secondary.href} tone="light" top="Partner app on" />}
              </motion.div>
            </div>
            <motion.div className="ao-phero__vis" initial={{ opacity: 0, y: 32 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.9, ease: EASE, delay: 0.25 }}>
              {kind === 'delivery' ? <RiderVisual /> : <RestaurantVisual />}
            </motion.div>
          </div>
        </section>

        <section className="ao-section ao-paper">
          <div className="ao-wrap">
            <div className="ao-sec-head" data-reveal>
              <p className="ao-kicker"><span className="ao-dot" />Who it is for</p>
              <h2>{kind === 'delivery' ? 'Ride with us if you have a vehicle and some time' : 'Made for kitchens and stores of every size'}</h2>
            </div>
            <div className="ao-audience">
              {page.audience.map(([t, d], i) => (
                <div key={t} className="ao-audience__item" data-reveal style={{ transitionDelay: `${i * 60}ms` }}>
                  <AudienceIcon size={20} strokeWidth={1.5} aria-hidden="true" />
                  <h3>{t}</h3>
                  <p>{d}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="ao-section ao-ink">
          <div className="ao-wrap">
            <div className="ao-sec-head" data-reveal>
              <p className="ao-kicker ao-kicker--dark"><span className="ao-dot" />Getting started</p>
              <h2>{page.stepsTitle}</h2>
            </div>
            <ol className="ao-stops ao-stops--four" data-reveal>
              <svg className="ao-stops__line" viewBox="0 0 1000 8" preserveAspectRatio="none" aria-hidden="true">
                <path d="M0 4 H1000" pathLength="1" />
              </svg>
              {page.steps.map(([t, d], i) => (
                <li key={t}>
                  <span className="ao-stop__dot" aria-hidden="true" />
                  <span className="ao-stop__n ao-num">0{i + 1}</span>
                  <h3>{t}</h3>
                  <p>{d}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="ao-section ao-paper">
          <div className="ao-wrap ao-fsec">
            <div className="ao-fsec__head" data-reveal>
              <p className="ao-kicker"><span className="ao-dot" />{kind === 'delivery' ? 'The rider app' : 'The partner panel'}</p>
              <h2>{page.featuresTitle}</h2>
            </div>
            <ol className="ao-flist">
              {page.features.map(([icon, t, d], i) => {
                const Icon = ICONS[icon]
                return (
                  <li key={t} className="ao-frow" data-reveal>
                    <span className="ao-frow__n ao-num">0{i + 1}</span>
                    <span className="ao-frow__text"><h3>{t}</h3><p>{d}</p></span>
                    <Icon size={20} strokeWidth={1.5} aria-hidden="true" className="ao-frow__icon" />
                  </li>
                )
              })}
            </ol>
          </div>
        </section>

        <section className="ao-section ao-paper-alt">
          <div className="ao-wrap ao-faq-sec">
            <div className="ao-faq-sec__head" data-reveal>
              <p className="ao-kicker"><span className="ao-dot" />Questions</p>
              <h2>Before you sign up</h2>
              <p className="ao-lead">Anything else? Reach our team from the Support page.</p>
              <ArrowButton to="/support" tone="dark">Visit Support</ArrowButton>
            </div>
            <div data-reveal><Faq items={page.faq} /></div>
          </div>
        </section>

        <section className="ao-cta-band ao-ink">
          <div className="ao-wrap ao-cta-band__inner" data-reveal>
            <h2>{kind === 'delivery' ? 'Ready to ride?' : 'Ready to take orders?'}</h2>
            <p>{kind === 'delivery' ? 'Download the rider app and sign up in a few minutes.' : 'Register your restaurant or store and our team will take it from there.'}</p>
            <div className="ao-hero__actions">
              {page.primary.href
                ? <StoreButton href={page.primary.href} top="Get the rider app on" />
                : <ArrowButton to={page.primary.to} tone="primary">{page.primary.label}</ArrowButton>}
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  )
}
