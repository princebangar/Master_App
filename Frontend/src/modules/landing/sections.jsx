// Home page sections that are not WebGL: the statement, live tracking, the receipt and the partner index.
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowUpRight, Banknote, Check, Heart, LifeBuoy, MapPin, Phone, RotateCcw, Star, TicketPercent,
} from 'lucide-react'
import { STATEMENT, STATEMENT_ACCENT, THINGS, TRACK_STEPS, reducedMotion } from './content'

const clamp01 = (v) => Math.min(Math.max(v, 0), 1)

/* Calls fn(progress) every frame while the element is on screen. Progress runs 0 → 1 across `span`. */
function useScrollProgress(ref, fn, { pinned = false } = {}) {
  const cb = useRef(fn)
  cb.current = fn
  useEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const measure = () => {
      const r = el.getBoundingClientRect()
      const vh = window.innerHeight
      if (pinned) {
        const span = r.height - vh
        return span > 0 ? clamp01(-r.top / span) : 0
      }
      // from the top entering at 85% of the viewport to the bottom passing 45%
      return clamp01((vh * 0.85 - r.top) / (r.height + vh * 0.4))
    }
    if (reducedMotion()) { cb.current(1); return undefined }
    let raf = 0
    let last = -1
    const loop = () => {
      raf = requestAnimationFrame(loop)
      const r = el.getBoundingClientRect()
      if (r.bottom < -100 || r.top > window.innerHeight + 100) return
      const p = measure()
      if (Math.abs(p - last) > 0.0005) { last = p; cb.current(p) }
    }
    // start after the page's smooth-scroll loop, so this never trails it by a frame
    const t = setTimeout(() => { raf = requestAnimationFrame(loop) }, 0)
    return () => { clearTimeout(t); cancelAnimationFrame(raf) }
  }, [ref, pinned])
}

/* ---------- statement: words light up as you read down ---------- */

export function Statement() {
  const ref = useRef(null)
  const wordsRef = useRef([])
  const words = STATEMENT.split(' ')
  useScrollProgress(ref, (p) => {
    const n = words.length
    wordsRef.current.forEach((el, i) => {
      if (!el) return
      const local = clamp01(p * 1.25 * n - i)
      el.style.opacity = String(0.18 + 0.82 * local)
    })
  })
  return (
    <section className="ao-statement ao-ink" aria-label="About Aodo">
      <div className="ao-wrap">
        <p className="ao-kicker ao-kicker--dark"><span className="ao-dot" />What is Aodo</p>
        <p ref={ref} className="ao-statement__text">
          {words.map((w, i) => {
            const bare = w.replace(/[^a-z]/gi, '').toLowerCase()
            return (
              <span key={i} ref={(el) => { wordsRef.current[i] = el }} className={STATEMENT_ACCENT.includes(bare) ? 'is-accent' : ''}>
                {w}{' '}
              </span>
            )
          })}
        </p>
      </div>
    </section>
  )
}

/* ---------- live tracking: pinned, the route draws and the rider moves with scroll ---------- */

const MAP_ROUTE = 'M 92 388 L 92 300 Q 92 280 112 280 L 268 280 Q 288 280 288 260 L 288 168 Q 288 148 308 148 L 452 148 Q 472 148 472 128 L 472 84'

export function TrackShowcase() {
  const ref = useRef(null)
  const routeRef = useRef(null)
  const riderRef = useRef(null)
  const etaRef = useRef(null)
  const [step, setStep] = useState(0)
  const stepRef = useRef(0)

  useScrollProgress(ref, (p) => {
    const path = routeRef.current
    const rider = riderRef.current
    // steps 0-2 happen at the restaurant, the ride covers steps 3-5
    const s = Math.min(TRACK_STEPS.length - 1, Math.floor(p * TRACK_STEPS.length * 0.999 + 0.0001))
    if (s !== stepRef.current) { stepRef.current = s; setStep(s) }
    const ride = clamp01((p - 0.42) / 0.5)
    if (path && rider) {
      const len = path.getTotalLength()
      path.style.strokeDasharray = `${len}`
      path.style.strokeDashoffset = `${len * (1 - ride)}`
      const pt = path.getPointAtLength(len * ride)
      rider.setAttribute('transform', `translate(${pt.x.toFixed(1)} ${pt.y.toFixed(1)})`)
    }
    if (etaRef.current) etaRef.current.textContent = p >= 0.97 ? 'Delivered' : `${Math.max(1, Math.round(18 - p * 17))} min`
  }, { pinned: true })

  return (
    <section ref={ref} className="ao-track-sec ao-ink" aria-label="Live order tracking">
      <div className="ao-track-sec__sticky">
        <div className="ao-wrap ao-track-sec__grid">
          <div className="ao-track-sec__copy">
            <p className="ao-kicker ao-kicker--dark"><span className="ao-dot" />Live tracking</p>
            <h2>Watch it come to you</h2>
            <p className="ao-lead ao-lead--dark">
              Every order shows where it is, from the moment the kitchen accepts it to the knock on your door.
              Once it is picked up, your rider moves on the map in real time.
            </p>
            <ol className="ao-timeline">
              {TRACK_STEPS.map(([t, d], i) => (
                <li key={t} className={i < step ? 'is-done' : i === step ? 'is-now' : ''}>
                  <span className="ao-timeline__dot" aria-hidden="true">{i < step && <Check size={10} strokeWidth={3} />}</span>
                  <span className="ao-timeline__t">{t}</span>
                  <span className="ao-timeline__d">{d}</span>
                </li>
              ))}
            </ol>
          </div>

          <div className="ao-map" role="img" aria-label="A map with the rider moving from the restaurant to your home">
            <svg viewBox="0 0 560 460" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
              <rect width="560" height="460" fill="#0c1534" />
              {/* blocks */}
              <g fill="#111c42">
                {[[20, 20, 52, 96], [112, 20, 156, 108], [308, 20, 144, 108], [492, 20, 52, 240], [20, 136, 52, 124], [112, 168, 156, 92],
                  [308, 168, 144, 92], [20, 300, 52, 140], [112, 300, 156, 140], [308, 300, 144, 140], [492, 300, 52, 140]].map(([x, y, w, h]) => (
                  <rect key={`${x}-${y}`} x={x} y={y} width={w} height={h} rx="8" />
                ))}
              </g>
              <g fill="#14321f" opacity=".9">
                <rect x="328" y="320" width="104" height="100" rx="10" />
                <rect x="132" y="40" width="72" height="68" rx="10" />
              </g>
              {/* streets */}
              <g stroke="#18244f" strokeWidth="1" fill="none">
                {[92, 288, 472].map((x) => <path key={x} d={`M ${x} 0 V 460`} />)}
                {[128, 148, 280].map((y) => <path key={y} d={`M 0 ${y} H 560`} />)}
              </g>
              <path d={MAP_ROUTE} stroke="#1d2a5c" strokeWidth="6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
              <path ref={routeRef} d={MAP_ROUTE} stroke="#9ee03a" strokeWidth="6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
              {/* restaurant */}
              <g transform="translate(92 400)">
                <circle r="18" fill="#eef1fa" />
                <path d="M -5 -7 V 7 M 3 -7 V 7 M -8 -7 V -1 Q -5 2 -2 -1 V -7" stroke="#0b1430" strokeWidth="2" fill="none" strokeLinecap="round" />
              </g>
              {/* home */}
              <g transform="translate(472 70)">
                <circle r="20" fill="#9ee03a" opacity=".2" />
                <circle r="12" fill="#9ee03a" />
                <path d="M -5 2 L 0 -4 L 5 2 V 6 H -5 Z" fill="#0b1430" />
              </g>
              {/* rider */}
              <g ref={riderRef} transform="translate(92 388)">
                <circle r="14" fill="#9ee03a" opacity=".25" />
                <circle r="8" fill="#eef1fa" stroke="#9ee03a" strokeWidth="3" />
              </g>
            </svg>
            <div className="ao-map__card">
              <div>
                <span className="ao-map__label">Arriving in</span>
                <strong ref={etaRef} className="ao-num">18 min</strong>
              </div>
              <div className="ao-map__rider">
                <span className="ao-map__face">RK</span>
                <span><strong>Rohit</strong><span>Your delivery partner</span></span>
                <span className="ao-map__call"><Phone size={14} strokeWidth={1.75} aria-hidden="true" /></span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

/* ---------- the small things: one receipt, every feature is a line on it ---------- */

const ITEMS_ON_SLIP = [
  ['non', 'Chicken dum biryani', '1', '249'],
  ['veg', 'Raita', '1', '49'],
  ['veg', 'Butter naan', '2', '80'],
]

function Receipt({ on }) {
  const k = (key) => `ao-slip__k ${on === key ? 'is-on' : ''}`
  return (
    <div className="ao-slip" role="img" aria-label="An Aodo order receipt: saved address, coupon, payment, rating, reorder and help">
      <div className="ao-slip__paper">
        <header className="ao-slip__head">
          <span className="ao-slip__brand">Aodo</span>
          <span className="ao-slip__meta ao-num">#AD 2481</span>
        </header>
        <p className="ao-slip__shop">Shahi Handi<span>Delivered to your door</span></p>

        <div className={k('addr')}>
          <span className="ao-slip__label">Deliver to</span>
          <span className="ao-slip__chips"><b>Home</b><span>Work</span><span>Other</span></span>
          <span className="ao-slip__addr"><MapPin size={14} strokeWidth={1.5} aria-hidden="true" />Flat 304, Sunrise Residency</span>
        </div>

        <ul className="ao-slip__items">
          {ITEMS_ON_SLIP.map(([v, name, q, price]) => (
            <li key={name}>
              <span className={`ao-veg ${v === 'non' ? 'ao-veg--non' : ''}`} />
              <span>{name}</span>
              <span className="ao-num">× {q}</span>
              <span className="ao-num">₹{price}</span>
            </li>
          ))}
        </ul>

        <div className="ao-slip__sums">
          <p><span>Item total</span><span className="ao-num">₹378</span></p>
          <p className={k('coupon')}><span><TicketPercent size={14} strokeWidth={1.5} aria-hidden="true" />Coupon applied</span><span className="ao-num">−₹50</span></p>
          <p className="ao-slip__total"><span>To pay</span><span className="ao-num">₹328</span></p>
          <p className={k('pay')}><span><Banknote size={14} strokeWidth={1.5} aria-hidden="true" />Cash on delivery</span><span>Pay at the door</span></p>
        </div>

        <div className={`ao-slip__row ${k('rate')}`}>
          <span>How was it?</span>
          <span className="ao-slip__stars" aria-hidden="true">
            {[0, 1, 2, 3, 4].map((i) => <Star key={i} size={16} strokeWidth={1.5} className={i < 4 ? 'is-on' : ''} />)}
            <Heart size={16} strokeWidth={1.5} className="ao-slip__heart" />
          </span>
        </div>

        <div className={`ao-slip__row ${k('again')}`}>
          <span>Same again?</span>
          <span className="ao-slip__btn"><RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />Reorder</span>
        </div>

        <div className={`ao-slip__row ao-slip__help ${k('help')}`}>
          <LifeBuoy size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>Something missing? Raise a ticket</span>
        </div>
      </div>
    </div>
  )
}

export function SmallThings() {
  const [on, setOn] = useState(THINGS[0].key)
  const rows = useRef([])

  // on wide screens the row crossing the middle of the viewport lights its line on the receipt
  useEffect(() => {
    if (!window.matchMedia('(min-width: 861px)').matches || !('IntersectionObserver' in window)) return undefined
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => { if (e.isIntersecting) setOn(e.target.dataset.k) }),
      { rootMargin: '-48% 0px -48% 0px' },
    )
    rows.current.forEach((el) => el && io.observe(el))
    return () => io.disconnect()
  }, [])

  return (
    <section className="ao-section ao-paper ao-things" aria-label="Why people use Aodo">
      <div className="ao-wrap ao-things__grid">
        <div className="ao-things__list">
          <div className="ao-sec-head" data-reveal>
            <p className="ao-kicker"><span className="ao-dot" />The small things</p>
            <h2>Everything that matters fits on one receipt</h2>
          </div>
          <ol>
            {THINGS.map((t, i) => (
              <li key={t.key} data-k={t.key} ref={(el) => { rows.current[i] = el }} className={on === t.key ? 'is-on' : ''}>
                <button type="button" onClick={() => setOn(t.key)} onMouseEnter={() => setOn(t.key)} onFocus={() => setOn(t.key)} aria-pressed={on === t.key}>
                  <span className="ao-things__n ao-num">0{i + 1}</span>
                  <span className="ao-things__t">{t.title}</span>
                  <span className="ao-things__b">{t.body}</span>
                </button>
              </li>
            ))}
          </ol>
        </div>
        <div className="ao-things__aside">
          <div className="ao-things__sticky"><Receipt on={on} /></div>
        </div>
      </div>
    </section>
  )
}

/* ---------- partner index: two big rows, the row fills with night on hover ---------- */

const PARTNER_ROWS = [
  {
    to: '/restaurant-partner',
    who: 'Restaurants and stores',
    title: 'Bring your kitchen online',
    body: 'List your menu or your shelves, set your offers and timings, and take orders from customers nearby.',
    vis: (
      <span className="ao-minikot">
        <span className="ao-minikot__head"><b>New order</b><span className="ao-num">#AD 2517</span></span>
        <span className="ao-minikot__line"><span>Chicken dum biryani</span><span className="ao-num">× 1</span></span>
        <span className="ao-minikot__line"><span>Raita</span><span className="ao-num">× 1</span></span>
        <span className="ao-minikot__accept">Accept order</span>
      </span>
    ),
  },
  {
    to: '/delivery-partner',
    who: 'Delivery partners',
    title: 'Ride on your own hours',
    body: 'Deliver meals and groceries around your area. Go online when it suits you and withdraw to your bank.',
    vis: (
      <span className="ao-golive">
        <span className="ao-switch ao-switch--lg is-on" aria-hidden="true"><span /></span>
        <span className="ao-golive__text"><b>You are online</b><span>Orders near you will come in</span></span>
      </span>
    ),
  },
]

export function PartnerIndex() {
  return (
    <section className="ao-section ao-paper ao-partners" aria-label="Partner with Aodo">
      <div className="ao-wrap">
        <div className="ao-sec-head" data-reveal>
          <p className="ao-kicker"><span className="ao-dot" />Partner with Aodo</p>
          <h2>Grow with the people who order near you</h2>
        </div>
        <ul className="ao-pindex">
          {PARTNER_ROWS.map((r) => (
            <li key={r.to} data-reveal>
              <Link to={r.to} className="ao-prow">
                <span className="ao-prow__who">{r.who}</span>
                <span className="ao-prow__title">{r.title}</span>
                <span className="ao-prow__body">{r.body}</span>
                <span className="ao-prow__vis" aria-hidden="true">{r.vis}</span>
                <span className="ao-prow__arrow" aria-hidden="true"><ArrowUpRight size={28} strokeWidth={1.5} /></span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
