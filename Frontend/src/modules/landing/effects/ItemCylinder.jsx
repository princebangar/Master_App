/**
 * Effect #9, cylinder carousel, pure CSS 3D.
 * Dishes and groceries wrap a big tilted cylinder. Scrolling the pinned section spins it and dragging adds
 * spin with inertia. Cards fade as they turn away and the one facing you is captioned underneath.
 */
import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { ITEMS } from '../content'

const CARDS = [...ITEMS, ...ITEMS] // 20 faces make a fuller cylinder
const STEP = 360 / CARDS.length
const ease = [0.22, 1, 0.36, 1]

const useMedia = (q) => {
  const [m, setM] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches)
  useEffect(() => {
    const mq = window.matchMedia(q)
    const on = () => setM(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [q])
  return m
}

export default function ItemCylinder() {
  const sectionRef = useRef(null)
  const cylinderRef = useRef(null)
  const cardRefs = useRef([])
  const small = useMedia('(max-width: 860px)')
  const reduced = useMedia('(prefers-reduced-motion: reduce)')
  const [front, setFront] = useState(0)

  const cardW = small ? 168 : 240
  const radius = Math.round(((cardW + (small ? 14 : 24)) * CARDS.length) / (2 * Math.PI))

  useEffect(() => {
    const section = sectionRef.current
    const cylinder = cylinderRef.current
    if (!section || !cylinder) return undefined

    let drag = 0
    let velocity = 0
    let pointer = null
    let smooth = 0
    let frontIndex = -1

    const stage = cylinder.parentElement.parentElement
    const onDown = (e) => { pointer = { x: e.clientX, id: e.pointerId }; velocity = 0 }
    const onMove = (e) => {
      if (!pointer || e.pointerId !== pointer.id) return
      const dx = e.clientX - pointer.x
      pointer.x = e.clientX
      velocity = dx * 0.25
      drag += velocity
    }
    const onUp = () => { pointer = null }
    stage.addEventListener('pointerdown', onDown)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)

    let raf = 0
    const loop = () => {
      raf = requestAnimationFrame(loop)
      const rect = section.getBoundingClientRect()
      if (rect.bottom < 0 || rect.top > window.innerHeight) return
      const span = rect.height - window.innerHeight
      const p = span > 0 ? Math.min(Math.max(-rect.top / span, 0), 1) : 0
      if (!pointer) { drag += velocity; velocity *= 0.94 }
      const target = (reduced ? 0 : -p * 360) + drag
      smooth += (target - smooth) * 0.12
      cylinder.style.transform = `translateZ(${-radius}px) rotateY(${smooth}deg)`

      let best = 0
      let bestCos = -2
      cardRefs.current.forEach((el, i) => {
        if (!el) return
        const cos = Math.cos(((i * STEP + smooth) * Math.PI) / 180)
        el.style.opacity = String(0.14 + 0.86 * Math.max(cos, 0) ** 1.5)
        if (cos > bestCos) { bestCos = cos; best = i }
      })
      if (best !== frontIndex) { frontIndex = best; setFront(best % ITEMS.length) }
    }
    const startTimer = setTimeout(() => { raf = requestAnimationFrame(loop) }, 0)

    return () => {
      clearTimeout(startTimer)
      cancelAnimationFrame(raf)
      stage.removeEventListener('pointerdown', onDown)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [radius, reduced])

  const item = ITEMS[front]

  return (
    <section ref={sectionRef} className="ao-cyl" aria-label="Dishes and groceries on Aodo">
      <div className="ao-cyl__sticky">
        <div className="ao-wrap ao-cyl__head">
          <h2>On the menu and on the shelf</h2>
          <p>Scroll or drag to turn it</p>
        </div>
        <div className="ao-cyl__stage">
          <div className="ao-cyl__tilt">
            <div ref={cylinderRef} className="ao-cyl__drum" style={{ width: cardW, height: Math.round(cardW * 1.33) }}>
              {CARDS.map((it, i) => (
                <figure
                  key={`${it.id}-${i}`}
                  ref={(el) => { cardRefs.current[i] = el }}
                  aria-hidden={i >= ITEMS.length || undefined}
                  className="ao-cyl__card"
                  style={{ transform: `rotateY(${i * STEP}deg) translateZ(${radius}px)` }}
                >
                  <img src={it.src} alt={i < ITEMS.length ? it.name : ''} draggable={false} loading="lazy" width="480" height="640" />
                  <figcaption>
                    <span className={`ao-tag ${it.world === 'Food' ? 'ao-tag--food' : ''}`}>{it.world}</span>
                    <strong>{it.name}</strong>
                  </figcaption>
                </figure>
              ))}
            </div>
          </div>
        </div>
        <div className="ao-cyl__caption" aria-live="polite">
          <AnimatePresence mode="wait">
            <motion.p
              key={item.id}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.3, ease }}
            >
              <span>{item.world}</span>
              {item.name}
            </motion.p>
          </AnimatePresence>
        </div>
      </div>
    </section>
  )
}
