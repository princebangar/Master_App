/**
 * The night street from the first version of the page: an evening skyline, street lamps, and a lime rider
 * who rides the route line once and parks at the pin. Used behind the closing section; `play` starts the ride.
 */
import { useEffect, useRef } from 'react'

// Fixed window layout so the skyline looks the same on every visit
const FAR = [[0, 690, 90], [96, 660, 70], [172, 700, 110], [290, 670, 80], [376, 690, 120], [502, 650, 70], [578, 610, 100], [684, 560, 90], [780, 480, 70], [856, 410, 100], [962, 470, 80], [1048, 380, 120], [1174, 450, 90], [1270, 400, 80], [1356, 480, 100]]
const NEAR = [[-20, 730, 150], [140, 716, 110], [258, 736, 170], [436, 724, 120], [562, 700, 150], [720, 640, 130], [858, 580, 160], [1024, 620, 120], [1150, 560, 140], [1296, 600, 170]]
const LAMPS = [180, 520, 860, 1200]
const ROUTE = 'M -40 838 C 220 838 360 838 520 832 C 640 828 700 812 760 790'

function windows(x, top, w, seed) {
  const out = []
  for (let r = 0; r < 14; r++) {
    for (let c = 0; c < Math.floor(w / 22); c++) {
      const k = (seed * 31 + r * 7 + c * 13) % 23
      if (k < 4) out.push(<rect key={`${r}-${c}`} x={x + 10 + c * 22} y={top + 18 + r * 26} width="8" height="10" rx="1" />)
    }
  }
  return out
}

// matches the page easing, cubic-bezier(0.22, 1, 0.36, 1), closely enough
const easeOut = (t) => 1 - Math.pow(1 - t, 3.2)

export default function NightStreet({ play, still }) {
  const routeRef = useRef(null)
  const riderRef = useRef(null)

  // the rider follows the route once, then parks at the pin
  useEffect(() => {
    const path = routeRef.current
    const rider = riderRef.current
    if (!path || !rider) return
    const len = path.getTotalLength()
    path.style.strokeDasharray = `${len}`
    const place = (t) => {
      path.style.strokeDashoffset = `${len * (1 - t)}`
      const p = path.getPointAtLength(len * t)
      rider.setAttribute('transform', `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`)
    }
    if (still) { place(1); return undefined }
    place(0)
    if (!play) return undefined
    let raf
    const start = performance.now() + 350
    const tick = (now) => {
      const t = Math.min(1, Math.max(0, (now - start) / 2400))
      place(easeOut(t))
      if (t < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [play, still])

  return (
    <svg className="ao-scene" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
      <defs>
        <linearGradient id="ao-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#0c1846" />
          <stop offset="1" stopColor="#060b20" />
        </linearGradient>
        <radialGradient id="ao-pool" cx=".5" cy=".5" r=".5">
          <stop offset="0" stopColor="#ffd88a" stopOpacity=".22" />
          <stop offset="1" stopColor="#ffd88a" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="ao-beam" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#fff2c4" stopOpacity=".35" />
          <stop offset="1" stopColor="#fff2c4" stopOpacity="0" />
        </linearGradient>
      </defs>

      <rect width="1440" height="900" fill="url(#ao-sky)" />
      <g fill="#c9d3ff" opacity=".5">
        {[[120, 90], [340, 160], [610, 70], [820, 140], [1010, 60], [1260, 120], [1380, 210], [470, 250], [60, 300]].map(([x, y]) => (
          <circle key={`${x}${y}`} cx={x} cy={y} r="1.2" />
        ))}
      </g>

      {/* far towers */}
      <g fill="#101c4a">
        {FAR.map(([x, top, w]) => <rect key={x} x={x} y={top} width={w} height={900 - top} />)}
      </g>
      <g fill="#f5c96a" opacity=".38">
        {FAR.map(([x, top, w], i) => <g key={x}>{windows(x, top, w, i + 3)}</g>)}
      </g>

      {/* near buildings */}
      <g fill="#0a1332">
        {NEAR.map(([x, top, w]) => <rect key={x} x={x} y={top} width={w} height={900 - top} />)}
      </g>
      <g fill="#ffd27a" opacity=".62">
        {NEAR.map(([x, top, w], i) => <g key={x}>{windows(x, top, w, i + 11)}</g>)}
      </g>

      {/* street */}
      <rect y="800" width="1440" height="100" fill="#060a1c" />
      <rect y="800" width="1440" height="2" fill="#1a2552" />
      <g fill="#1b2550">
        {Array.from({ length: 24 }, (_, i) => <rect key={i} x={i * 64} y="866" width="32" height="3" rx="1.5" />)}
      </g>

      {/* street lamps and their pools of light */}
      {LAMPS.map((x) => (
        <g key={x}>
          <ellipse cx={x + 22} cy="822" rx="120" ry="26" fill="url(#ao-pool)" />
          <rect x={x} y="700" width="4" height="102" fill="#141f4a" />
          <rect x={x} y="700" width="26" height="4" rx="2" fill="#141f4a" />
          <circle cx={x + 24} cy="706" r="4" fill="#ffe1a0" />
        </g>
      ))}

      {/* the route: the logo's swoosh, used as a road line */}
      <path ref={routeRef} className="ao-route" d={ROUTE} />
      <g className={`ao-pin ${still ? '' : play ? 'is-arriving' : 'is-waiting'}`} transform="translate(760 790)">
        <circle r="14" fill="#9ee03a" opacity=".18" />
        <circle r="6" fill="#9ee03a" />
      </g>

      {/* rider */}
      <g ref={riderRef} transform="translate(-200 838)">
        <g transform="translate(-38 -50)">
          <path d="M70 34 L180 18 L180 58 L70 46 Z" fill="url(#ao-beam)" />
          <circle cx="16" cy="44" r="9" fill="#050916" stroke="#2b3a75" strokeWidth="3" />
          <circle cx="62" cy="44" r="9" fill="#050916" stroke="#2b3a75" strokeWidth="3" />
          <path d="M8 36 Q 14 24 30 26 L 52 26 Q 62 26 66 36 L 70 40 L 6 40 Z" fill="#8fd12f" />
          <path d="M58 26 L 64 10 L 70 10" stroke="#8fd12f" strokeWidth="4" fill="none" strokeLinecap="round" />
          <rect x="4" y="4" width="24" height="20" rx="3" fill="#9ee03a" />
          <path d="M12 18 L16 8 L20 18 M13.5 14.5 H18.5" stroke="#0b1430" strokeWidth="1.8" fill="none" strokeLinecap="round" />
          <path d="M34 26 L 40 6" stroke="#2f7d14" strokeWidth="8" strokeLinecap="round" />
          <circle cx="42" cy="-2" r="8" fill="#9ee03a" />
          <rect x="44" y="-5" width="7" height="4" rx="2" fill="#0b1430" />
          <path d="M40 10 L 58 14" stroke="#2f7d14" strokeWidth="5" strokeLinecap="round" />
          <circle cx="70" cy="34" r="3" fill="#fff6d8" />
        </g>
      </g>
    </svg>
  )
}
