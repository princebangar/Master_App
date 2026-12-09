import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import {
  Apple, House, MapPin, Milk, TicketPercent, Timer, UtensilsCrossed, Wallet,
} from 'lucide-react'
import './landing.css'
import {
  HERO_SHAPES, HOME_FAQ, INTRO_KEY, STOPS, WORLDS,
  hasWebGL, isSmall, reducedMotion,
} from './content'
import { ArrowButton, Faq, SiteFooter, SiteNav, StoreButton, scrollToId, useReveal, useSitePage } from './chrome'
import { PartnerIndex, SmallThings, Statement, TrackShowcase } from './sections'
import Preloader, { OPEN_AT } from './effects/Preloader'
import ItemCylinder from './effects/ItemCylinder'
import NightStreet from './effects/NightStreet'

// Three.js only loads with these two
const ParticleScene = lazy(() => import('./effects/ParticleScene'))
const PhoneScene = lazy(() => import('./effects/PhoneScene'))

const EASE = [0.22, 1, 0.36, 1]
const WORLD_ICONS = {
  food: [UtensilsCrossed, TicketPercent, MapPin, Wallet],
  daily: [Apple, Milk, House, Timer],
}
const HEADLINE = 'Tonight’s dinner and tomorrow’s milk, from one app'

/* Becomes true once the element is within `margin` of the viewport, and stays true */
function useNear(ref, margin = '100% 0px') {
  const [near, setNear] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || near) return undefined
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setNear(true); io.disconnect() } }, { rootMargin: margin })
    io.observe(el)
    return () => io.disconnect()
  }, [ref, margin, near])
  return near
}

/* ---------- hero: #4 particle disintegration ---------- */

function Hero({ revealed, delay, webgl, onWebglError }) {
  const [shape, setShape] = useState(0)
  const [picked, setPicked] = useState(false)
  const reduced = reducedMotion()

  // the particles cycle Aodo → Food → Quick until someone picks one
  useEffect(() => {
    if (!revealed || picked || reduced) return undefined
    const id = setInterval(() => setShape((s) => (s + 1) % HERO_SHAPES.length), 4200)
    return () => clearInterval(id)
  }, [revealed, picked, reduced])

  const words = HEADLINE.split(' ')
  const container = { hide: {}, show: { transition: { delayChildren: delay, staggerChildren: 0.035 } } }
  const word = { hide: { y: '110%' }, show: { y: '0%', transition: { duration: 0.8, ease: EASE } } }
  const rise = { hide: { opacity: 0, y: 14 }, show: { opacity: 1, y: 0, transition: { duration: 0.7, ease: EASE } } }

  return (
    <section id="top" className="ao-hero">
      <div className="ao-wrap ao-hero__grid">
        <motion.div className="ao-hero__copy" initial="hide" animate={revealed ? 'show' : 'hide'} variants={container}>
          <motion.p className="ao-eyebrow" variants={rise}><span className="ao-dot" />Food delivery and Quick</motion.p>
          <h1 aria-label={HEADLINE}>
            {words.map((w, i) => (
              <span className="ao-w" key={i} aria-hidden="true">
                <motion.span variants={reduced ? undefined : word}>{w}</motion.span>
              </span>
            ))}
          </h1>
          <motion.p className="ao-hero__lead" variants={rise}>
            Order from restaurants near you, or restock fruit, vegetables, dairy and home basics in minutes.
            Follow every order live on the map, and pay online or cash on delivery.
          </motion.p>
          <motion.div className="ao-hero__actions" variants={rise}>
            <StoreButton />
            <ArrowButton onClick={(e) => { e.preventDefault(); scrollToId('food') }}>See what’s on Aodo</ArrowButton>
          </motion.div>
        </motion.div>

        <motion.div
          className="ao-hero__stage"
          initial={{ opacity: 0, scale: 0.94 }}
          animate={revealed ? { opacity: 1, scale: 1 } : { opacity: 0, scale: 0.94 }}
          transition={{ duration: 1.2, ease: EASE, delay: delay + 0.1 }}
        >
          {webgl ? (
            <Suspense fallback={null}>
              <ParticleScene count={isSmall() ? 24000 : 60000} shape={shape} className="ao-particles" onError={onWebglError} />
            </Suspense>
          ) : (
            <img className="ao-hero__still" src="/landing/aodo-logo.png" width="192" height="192" alt="" />
          )}
          <div className="ao-shapes" role="group" aria-label="What the particles show">
            {HERO_SHAPES.map((s, i) => (
              <button type="button" key={s.key} className={i === shape ? 'is-on' : ''} aria-pressed={i === shape}
                onClick={() => { setPicked(true); setShape(i) }}>
                {s.label}
                {i === shape && <motion.span layoutId="ao-shape-line" className="ao-shapes__line" transition={{ duration: 0.45, ease: EASE }} />}
              </button>
            ))}
          </div>
          {webgl && !reduced && <p className="ao-hint">Move through it, click to scatter</p>}
        </motion.div>
      </div>
      <div className="ao-hero__scroll" aria-hidden="true"><span /></div>
    </section>
  )
}

/* ---------- worlds: #6 phone flip, pinned ---------- */

function WorldCopy({ world }) {
  const Icons = WORLD_ICONS[world.key]
  return (
    <>
      <p className="ao-kicker"><span className="ao-dot" />{world.kicker}</p>
      <h2>{world.title}</h2>
      <p className="ao-lead">{world.body}</p>
      <ul className="ao-points">
        {world.points.map((pt, i) => {
          const Icon = Icons[i]
          return <li key={pt}><Icon size={18} strokeWidth={1.5} aria-hidden="true" />{pt}</li>
        })}
      </ul>
    </>
  )
}

function Worlds({ animated, onWebglError }) {
  const trackRef = useRef(null)
  const barRef = useRef(null)
  const near = useNear(trackRef)
  const [screen, setScreen] = useState(0)

  if (!animated) {
    return (
      <section id="food" className="ao-section ao-paper">
        {WORLDS.map((w, i) => (
          <div id={i ? 'quick' : undefined} key={w.key} className={`ao-wrap ao-split ${i ? 'ao-split--flip' : ''}`}>
            <figure className="ao-art">
              <img src={i ? '/landing/dailyneeds.webp' : '/landing/food.webp'} width="1440" height="900" loading="lazy" alt="" />
            </figure>
            <div className="ao-copy"><WorldCopy world={w} /></div>
          </div>
        ))}
      </section>
    )
  }

  const world = WORLDS[screen]
  return (
    <section id="food" ref={trackRef} className="ao-worlds" aria-label="Food and Quick">
      <span id="quick" className="ao-worlds__anchor" />
      <div className="ao-worlds__sticky">
        <div className="ao-wrap ao-worlds__grid">
          <div className="ao-worlds__copy">
            <div className="ao-rail" aria-hidden="true">
              {WORLDS.map((w, i) => <span key={w.key} className={i === screen ? 'is-on' : ''}>{w.kicker}</span>)}
              <div className="ao-rail__track"><div ref={barRef} className="ao-rail__fill" /></div>
            </div>
            <AnimatePresence mode="wait">
              <motion.div key={world.key} className="ao-copy"
                initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -16 }}
                transition={{ duration: 0.45, ease: EASE }}>
                <WorldCopy world={world} />
              </motion.div>
            </AnimatePresence>
          </div>
          <div className="ao-worlds__phone">
            {near && (
              <Suspense fallback={null}>
                <PhoneScene
                  trackRef={trackRef}
                  lite={isSmall()}
                  className="ao-worlds__canvas"
                  onScreen={setScreen}
                  onProgress={(p) => { if (barRef.current) barRef.current.style.transform = `scaleX(${p})` }}
                  onError={onWebglError}
                />
              </Suspense>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}

/* ---------- closing: the night street ---------- */

function Closing() {
  const ref = useRef(null)
  const [play, setPlay] = useState(false)
  const still = reducedMotion()
  useEffect(() => {
    const el = ref.current
    if (!el || still) return undefined
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setPlay(true); io.disconnect() } }, { threshold: 0.45 })
    io.observe(el)
    return () => io.disconnect()
  }, [still])
  return (
    <section ref={ref} className="ao-close">
      <NightStreet play={play} still={still} />
      <div className="ao-wrap ao-close__inner" data-reveal>
        <p className="ao-kicker ao-kicker--dark"><span className="ao-dot" />Get the app</p>
        <h2>Dinner tonight, milk tomorrow morning</h2>
        <p>Aodo is on Android. Install it, set your address and place your first order.</p>
        <StoreButton />
      </div>
    </section>
  )
}

/* ---------- page ---------- */

export default function LandingPage() {
  const [intro, setIntro] = useState(() => {
    if (reducedMotion()) return false
    try { return !sessionStorage.getItem(INTRO_KEY) } catch { return false }
  })
  const [revealed, setRevealed] = useState(!intro)
  const [webgl, setWebgl] = useState(() => hasWebGL())
  const heroDelay = useRef(intro ? OPEN_AT + 0.15 : 0.1).current
  const scrolled = useSitePage('Aodo · Food and Quick, delivered')
  const location = useLocation()
  useReveal()

  // arriving from another page with /#section: scroll there once the page has laid out
  useEffect(() => {
    const id = location.hash.replace('#', '')
    if (!id) return undefined
    const t = setTimeout(() => scrollToId(id), 400)
    return () => clearTimeout(t)
  }, [location.hash])

  return (
    <div className="ao">
      <AnimatePresence>
        {intro && <Preloader key="pre" onComplete={() => { setIntro(false); setRevealed(true) }} />}
      </AnimatePresence>

      <SiteNav scrolled={scrolled} />

      <main>
        <Hero revealed={revealed} delay={heroDelay} webgl={webgl} onWebglError={() => setWebgl(false)} />
        <Statement />
        <Worlds animated={webgl && !reducedMotion()} onWebglError={() => setWebgl(false)} />
        <TrackShowcase />
        <ItemCylinder />
        <SmallThings />

        <section id="how" className="ao-section ao-ink">
          <div className="ao-wrap">
            <div className="ao-sec-head" data-reveal>
              <p className="ao-kicker ao-kicker--dark"><span className="ao-dot" />How it works</p>
              <h2>From your phone to your door in three stops</h2>
            </div>
            <ol className="ao-stops" data-reveal>
              <svg className="ao-stops__line" viewBox="0 0 1000 8" preserveAspectRatio="none" aria-hidden="true">
                <path d="M0 4 H1000" pathLength="1" />
              </svg>
              {STOPS.map(([t, d], i) => (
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

        <PartnerIndex />

        <section id="faq" className="ao-section ao-paper-alt" aria-label="Questions">
          <div className="ao-wrap ao-faq-sec">
            <div className="ao-faq-sec__head" data-reveal>
              <p className="ao-kicker"><span className="ao-dot" />Questions</p>
              <h2>Good to know before your first order</h2>
              <p className="ao-lead">Something else on your mind? The Support page has more answers and a way to reach us.</p>
              <ArrowButton to="/support" tone="dark">Visit Support</ArrowButton>
            </div>
            <div data-reveal><Faq items={HOME_FAQ} /></div>
          </div>
        </section>

        <Closing />
      </main>

      <SiteFooter />
    </div>
  )
}
