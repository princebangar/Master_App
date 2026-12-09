/**
 * Effect #8, clip-path reveal, as the intro.
 * The wordmark counts up, then a lime line (the route line) draws across the middle and the screen
 * splits open along it: navy halves first, lime halves a beat behind. Shown once per browser session.
 */
import { useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { INTRO_KEY } from '../content'

const DURATION = 1500
export const OPEN_AT = 0.55 // seconds into the exit when the halves start to part
const ease = [0.76, 0, 0.24, 1]

const halves = [
  { key: 'lime-top', cls: 'ao-pre__half ao-pre__half--top ao-pre__half--lime', open: 'inset(0% 0% 100% 0%)', lag: 0.12 },
  { key: 'lime-bottom', cls: 'ao-pre__half ao-pre__half--bottom ao-pre__half--lime', open: 'inset(100% 0% 0% 0%)', lag: 0.12 },
  { key: 'ink-top', cls: 'ao-pre__half ao-pre__half--top', open: 'inset(0% 0% 100% 0%)', lag: 0 },
  { key: 'ink-bottom', cls: 'ao-pre__half ao-pre__half--bottom', open: 'inset(100% 0% 0% 0%)', lag: 0 },
]

export default function Preloader({ onComplete }) {
  const [count, setCount] = useState(0)
  const done = useRef(onComplete)
  done.current = onComplete

  useEffect(() => {
    const root = document.documentElement
    const prev = root.style.overflow
    root.style.overflow = 'hidden'
    let raf = 0
    let timeout = 0
    const start = performance.now()
    const tick = (now) => {
      const p = Math.min((now - start) / DURATION, 1)
      setCount(Math.round((1 - Math.pow(1 - p, 3)) * 100))
      if (p < 1) raf = requestAnimationFrame(tick)
      else {
        try { sessionStorage.setItem(INTRO_KEY, '1') } catch { /* private mode */ }
        timeout = window.setTimeout(() => done.current(), 200)
      }
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      clearTimeout(timeout)
      root.style.overflow = prev
    }
  }, [])

  return (
    <motion.div className="ao-pre" aria-label="Loading Aodo" role="status">
      {halves.map(({ key, cls, open, lag }) => (
        <motion.div
          key={key}
          className={cls}
          initial={{ clipPath: 'inset(0% 0% 0% 0%)' }}
          exit={{ clipPath: open, transition: { duration: 0.95, ease, delay: OPEN_AT + lag } }}
        />
      ))}
      <motion.div
        aria-hidden="true"
        className="ao-pre__line"
        initial={{ scaleX: 0, opacity: 1 }}
        exit={{
          scaleX: [0, 1, 1],
          opacity: [1, 1, 0],
          transition: { duration: OPEN_AT + 0.5, times: [0.1, OPEN_AT / (OPEN_AT + 0.5), 1], ease: 'easeInOut' },
        }}
      />
      <motion.div className="ao-pre__content" exit={{ opacity: 0, transition: { duration: 0.22 } }}>
        <div className="ao-pre__top">
          <span className="ao-logo"><img src="/landing/aodo-logo.webp" width="32" height="32" alt="" /><span>Aodo</span></span>
          <span className="ao-pre__meta">Food · Quick</span>
        </div>
        <p className="ao-pre__count ao-num">
          {String(count).padStart(3, '0')}
        </p>
        <div className="ao-pre__bar"><div style={{ transform: `scaleX(${count / 100})` }} /></div>
      </motion.div>
    </motion.div>
  )
}
