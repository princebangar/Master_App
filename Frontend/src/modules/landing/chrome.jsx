// Shared pieces of the public site: header, footer, buttons, FAQ, and the page-level hooks
// (fonts, title, smooth scroll, reveal on scroll).
import { useEffect, useId, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import Lenis from 'lenis'
import { ArrowUpRight, Bike, ChevronDown, Menu, Minus, Plus, Store, X } from 'lucide-react'
import { FONT_HREF, PLAY_URL, reducedMotion } from './content'

const EASE = [0.22, 1, 0.36, 1]

/* ---------- page hooks ---------- */

let activeLenis = null
export const getLenis = () => activeLenis

/** Fonts, document title, Lenis smooth scrolling and the "scrolled" flag for the header. */
export function useSitePage(title) {
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    if (!document.querySelector(`link[href="${FONT_HREF}"]`)) {
      const l = document.createElement('link')
      l.rel = 'stylesheet'
      l.href = FONT_HREF
      document.head.appendChild(l)
    }
    const prevTitle = document.title
    document.title = title
    window.scrollTo(0, 0)
    const onScroll = () => setScrolled(window.scrollY > 24)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    let lenis = null
    if (!reducedMotion()) {
      lenis = new Lenis({ autoRaf: true, lerp: 0.1 })
      activeLenis = lenis
    }
    return () => {
      window.removeEventListener('scroll', onScroll)
      document.title = prevTitle
      lenis?.destroy()
      if (activeLenis === lenis) activeLenis = null
    }
  }, [title])
  return scrolled
}

/** Fades and lifts each [data-reveal] block once, the first time it scrolls into view. */
export function useReveal(deps = []) {
  useEffect(() => {
    const nodes = document.querySelectorAll('.ao [data-reveal]:not(.is-in)')
    if (reducedMotion() || !('IntersectionObserver' in window)) {
      nodes.forEach((n) => n.classList.add('is-in'))
      return undefined
    }
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => {
        if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target) }
      }),
      { rootMargin: '0px 0px 10% 0px' },
    )
    nodes.forEach((n) => io.observe(n))
    return () => io.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
}

export function scrollToId(id) {
  const el = document.getElementById(id)
  if (!el) return
  const lenis = getLenis()
  if (lenis) lenis.scrollTo(el, { duration: 1.4 })
  else el.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth' })
}

/* ---------- small pieces ---------- */

export function Logo({ size = 32 }) {
  return (
    <span className="ao-logo">
      <img src="/landing/aodo-logo.webp" width={size} height={size} alt="" />
      <span>Aodo</span>
    </span>
  )
}

function PlayGlyph() {
  return (
    <svg width="18" height="20" viewBox="0 0 18 20" aria-hidden="true">
      <path d="M1.2 0.6 L10.6 10 L1.2 19.4 C0.8 19.2 0.5 18.7 0.5 18.1 V1.9 C0.5 1.3 0.8 0.8 1.2 0.6 Z" fill="currentColor" opacity=".9" />
      <path d="M13.6 7 L10.6 10 L13.6 13 L16.9 11.1 C17.7 10.6 17.7 9.4 16.9 8.9 Z" fill="currentColor" opacity=".7" />
      <path d="M1.2 0.6 C1.5 0.4 2 0.4 2.4 0.6 L13.6 7 L10.6 10 Z" fill="currentColor" opacity=".55" />
      <path d="M10.6 10 L13.6 13 L2.4 19.4 C2 19.6 1.5 19.6 1.2 19.4 Z" fill="currentColor" opacity=".75" />
    </svg>
  )
}

/** The Play store link. tone lime: the solid primary pill. tone light / ink: a quiet text link (on dark / on paper). */
export function StoreButton({ href = PLAY_URL, tone = 'lime', top = 'Get it on', label = 'Google Play' }) {
  const solid = tone === 'lime'
  return (
    <a className={solid ? 'ao-pill' : `ao-link ao-link--${tone === 'ink' ? 'paper' : 'night'}`} href={href} target="_blank" rel="noreferrer">
      <PlayGlyph />
      <span className={solid ? undefined : 'ao-link__text'}>{top} {label}</span>
    </a>
  )
}

/** primary: the solid lime pill. ghost (on night) / dark (on paper): a text link with an underline that draws in on hover. */
export function ArrowButton({ to, href, onClick, tone = 'ghost', children }) {
  const cls = tone === 'primary' ? 'ao-pill' : `ao-link ao-link--${tone === 'dark' ? 'paper' : 'night'}`
  const inner = (
    <>
      <span className={tone === 'primary' ? undefined : 'ao-link__text'}>{children}</span>
      <ArrowUpRight className="ao-link__arrow" size={18} strokeWidth={1.75} aria-hidden="true" />
    </>
  )
  if (to) return <Link className={cls} to={to}>{inner}</Link>
  if (href) return <a className={cls} href={href} target="_blank" rel="noreferrer" onClick={onClick}>{inner}</a>
  return <a className={cls} href="#" onClick={onClick}>{inner}</a>
}

export function Faq({ items, tone = 'paper' }) {
  const [open, setOpen] = useState(0)
  const base = useId()
  return (
    <div className={`ao-faq ao-faq--${tone}`}>
      {items.map(([q, a], i) => {
        const isOpen = open === i
        return (
          <div className={`ao-faq__item ${isOpen ? 'is-open' : ''}`} key={q}>
            <h3>
              <button
                type="button"
                aria-expanded={isOpen}
                aria-controls={`${base}-${i}`}
                onClick={() => setOpen(isOpen ? -1 : i)}
              >
                <span>{q}</span>
                <span className="ao-faq__icon" aria-hidden="true">{isOpen ? <Minus size={16} strokeWidth={1.75} /> : <Plus size={16} strokeWidth={1.75} />}</span>
              </button>
            </h3>
            <AnimatePresence initial={false}>
              {isOpen && (
                <motion.div
                  id={`${base}-${i}`}
                  className="ao-faq__a"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.32, ease: EASE }}
                >
                  <p>{a}</p>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )
      })}
    </div>
  )
}

/* ---------- header ---------- */

const PARTNER_LINKS = [
  { to: '/restaurant-partner', icon: Store, title: 'Restaurants and stores', body: 'List your menu or shelves on Aodo' },
  { to: '/delivery-partner', icon: Bike, title: 'Delivery partners', body: 'Deliver on your own schedule' },
]

export function SiteNav({ scrolled, tone = 'dark' }) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [partnersOpen, setPartnersOpen] = useState(false)
  const location = useLocation()
  const navigate = useNavigate()
  const ddRef = useRef(null)
  const onHome = location.pathname === '/'

  useEffect(() => { setMenuOpen(false); setPartnersOpen(false) }, [location.pathname])
  useEffect(() => {
    if (!partnersOpen) return undefined
    const close = (e) => { if (!ddRef.current?.contains(e.target)) setPartnersOpen(false) }
    const esc = (e) => { if (e.key === 'Escape') setPartnersOpen(false) }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', esc) }
  }, [partnersOpen])

  // On the home page these scroll; elsewhere they go home and scroll there
  const section = (id) => (e) => {
    e.preventDefault()
    setMenuOpen(false)
    if (onHome) scrollToId(id)
    else navigate(`/#${id}`)
  }

  const solid = scrolled || menuOpen

  return (
    <header className={`ao-nav ao-nav--${tone} ${solid ? 'is-solid' : ''}`}>
      <div className="ao-wrap ao-nav__row">
        <Link to="/" aria-label="Aodo home" onClick={(e) => { if (!onHome) return; e.preventDefault(); const l = getLenis(); if (l) l.scrollTo(0); else window.scrollTo({ top: 0, behavior: 'smooth' }) }}>
          <Logo />
        </Link>

        <nav className="ao-nav__links" aria-label="Main">
          <a href="/#food" onClick={section('food')}>Food</a>
          <a href="/#quick" onClick={section('quick')}>Quick</a>
          <a href="/#how" onClick={section('how')}>How it works</a>
          <div className="ao-dd" ref={ddRef}>
            <button type="button" aria-expanded={partnersOpen} aria-haspopup="true" onClick={() => setPartnersOpen((v) => !v)}>
              Partners <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" className="ao-dd__chev" />
            </button>
            <AnimatePresence>
              {partnersOpen && (
                <motion.div
                  className="ao-dd__panel"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 4 }}
                  transition={{ duration: 0.18, ease: EASE }}
                >
                  {PARTNER_LINKS.map(({ to, icon: Icon, title, body }) => (
                    <Link key={to} to={to} className="ao-dd__item">
                      <Icon className="ao-dd__icon" size={18} strokeWidth={1.5} aria-hidden="true" />
                      <span><strong>{title}</strong><span>{body}</span></span>
                    </Link>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </nav>

        <a className="ao-pill ao-pill--sm ao-nav__cta" href={PLAY_URL} target="_blank" rel="noreferrer">
          Get the app
        </a>
        <button
          type="button"
          className="ao-nav__menu"
          aria-expanded={menuOpen}
          aria-controls="ao-mobile-nav"
          aria-label={menuOpen ? 'Close menu' : 'Open menu'}
          onClick={() => setMenuOpen((v) => !v)}
        >
          {menuOpen ? <X size={20} strokeWidth={1.5} /> : <Menu size={20} strokeWidth={1.5} />}
        </button>
      </div>

      <AnimatePresence>
        {menuOpen && (
          <motion.nav
            id="ao-mobile-nav"
            className="ao-nav__panel"
            aria-label="Main"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.22, ease: EASE }}
          >
            <a href="/#food" onClick={section('food')}>Food</a>
            <a href="/#quick" onClick={section('quick')}>Quick</a>
            <a href="/#how" onClick={section('how')}>How it works</a>
            <p className="ao-nav__group">Partners</p>
            {PARTNER_LINKS.map(({ to, title }) => <Link key={to} to={to}>{title}</Link>)}
            <StoreButton />
          </motion.nav>
        )}
      </AnimatePresence>
    </header>
  )
}

/* ---------- footer ---------- */

export function SiteFooter() {
  const location = useLocation()
  const navigate = useNavigate()
  const section = (id) => (e) => {
    e.preventDefault()
    if (location.pathname === '/') scrollToId(id)
    else navigate(`/#${id}`)
  }
  return (
    <footer className="ao-foot">
      <div className="ao-wrap">
        <div className="ao-foot__top">
          <div className="ao-foot__brand">
            <Logo />
            <p>Meals from local kitchens and groceries from the store nearby, delivered and tracked live.</p>
            <StoreButton tone="light" />
          </div>
          <nav className="ao-foot__cols" aria-label="Footer">
            <div>
              <h4>Order</h4>
              <a href="/#food" onClick={section('food')}>Food</a>
              <a href="/#quick" onClick={section('quick')}>Quick</a>
              <a href="/#how" onClick={section('how')}>How it works</a>
              <a href="/#faq" onClick={section('faq')}>Questions</a>
            </div>
            <div>
              <h4>Partners</h4>
              <Link to="/restaurant-partner">Restaurants and stores</Link>
              <Link to="/delivery-partner">Delivery partners</Link>
              <Link to="/partner">Partner sign in</Link>
            </div>
            <div>
              <h4>Help</h4>
              <Link to="/support">Support</Link>
              <Link to="/terms">Terms</Link>
              <Link to="/privacy">Privacy</Link>
            </div>
          </nav>
        </div>
        <div className="ao-foot__mark" aria-hidden="true">Aodo</div>
        <div className="ao-foot__bottom">
          <span>© {new Date().getFullYear()} Aodo</span>
          <span>Food and Quick, delivered</span>
        </div>
      </div>
    </footer>
  )
}
