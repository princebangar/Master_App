/**
 * Effect #6, 3D product flip, adapted from a laptop to the Aodo phone.
 * The phone spins one full turn as you scroll through `trackRef`. Its screen changes from Food to
 * Quick while the back (with the logo) faces the camera, so the swap is never seen.
 * Loaded lazily together with Three.js.
 */
import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { drawScreens } from './phoneScreens'

const PHONE_W = 3.0
const PHONE_H = 6.3
const PHONE_D = 0.3
const BASE_YAW = -0.38
const clamp01 = (v) => Math.min(Math.max(v, 0), 1)
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)

// A flat rounded rectangle with UVs mapped 0..1 across it
function roundedPlane(w, h, r) {
  const s = new THREE.Shape()
  const x = -w / 2
  const y = -h / 2
  s.moveTo(x + r, y)
  s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r)
  s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r)
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y)
  const g = new THREE.ShapeGeometry(s, 16)
  const pos = g.attributes.position
  const uv = g.attributes.uv
  for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) - x) / w, (pos.getY(i) - y) / h)
  return g
}

function shadowTexture() {
  const c = document.createElement('canvas')
  c.width = c.height = 256
  const ctx = c.getContext('2d')
  const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128)
  g.addColorStop(0, 'rgba(0,0,0,0.45)')
  g.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 256, 256)
  return new THREE.CanvasTexture(c)
}

export default function PhoneScene({ trackRef, lite = false, className, onScreen, onProgress, onError }) {
  const mountRef = useRef(null)
  const cb = useRef({ onScreen, onProgress, onError })
  cb.current = { onScreen, onProgress, onError }

  useEffect(() => {
    const mount = mountRef.current
    const track = trackRef.current
    if (!mount || !track) return undefined

    let renderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
    } catch {
      cb.current.onError?.()
      return undefined
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, lite ? 1.5 : 2))
    renderer.setClearColor(0x000000, 0)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    const canvas = renderer.domElement
    Object.assign(canvas.style, { width: '100%', height: '100%', display: 'block' })
    mount.appendChild(canvas)

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100)
    scene.add(new THREE.AmbientLight(0xffffff, 0.9))
    const key = new THREE.DirectionalLight(0xffffff, 2.2)
    key.position.set(-5, 6, 8)
    const rim = new THREE.DirectionalLight(0x9ee03a, 2.4) // the brand lime catches the edges
    rim.position.set(6, 1, -5)
    const fill = new THREE.DirectionalLight(0x6f8cff, 0.8)
    fill.position.set(-6, -3, -4)
    scene.add(key, rim, fill)

    const phone = new THREE.Group()
    scene.add(phone)

    const body = new THREE.Mesh(
      new RoundedBoxGeometry(PHONE_W, PHONE_H, PHONE_D, 6, 0.42),
      new THREE.MeshStandardMaterial({ color: 0x14204a, metalness: 0.55, roughness: 0.32 }),
    )
    phone.add(body)

    const glass = new THREE.Mesh(roundedPlane(PHONE_W - 0.1, PHONE_H - 0.1, 0.38), new THREE.MeshBasicMaterial({ color: 0x03060f }))
    glass.position.z = PHONE_D / 2 + 0.002
    phone.add(glass)

    const screenMat = new THREE.MeshBasicMaterial({ color: 0x0e1736, transparent: true, toneMapped: false })
    const screen = new THREE.Mesh(roundedPlane(PHONE_W - 0.26, PHONE_H - 0.26, 0.32), screenMat)
    screen.position.z = PHONE_D / 2 + 0.004
    phone.add(screen)

    // back: the Aodo logo and a camera block
    const textures = []
    const logoMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, toneMapped: false })
    const logo = new THREE.Mesh(roundedPlane(1.25, 1.25, 0.28), logoMat)
    logo.position.set(0, 0.2, -PHONE_D / 2 - 0.003)
    logo.rotation.y = Math.PI
    phone.add(logo)
    new THREE.TextureLoader().load('/landing/aodo-logo.png', (t) => {
      t.colorSpace = THREE.SRGBColorSpace
      logoMat.map = t
      logoMat.needsUpdate = true
      textures.push(t)
    })
    const cam = new THREE.Mesh(
      new RoundedBoxGeometry(0.95, 0.95, 0.12, 4, 0.22),
      new THREE.MeshStandardMaterial({ color: 0x0b1430, metalness: 0.6, roughness: 0.3 }),
    )
    cam.position.set(0.82, 2.38, -PHONE_D / 2 - 0.04)
    phone.add(cam)
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.16, 32), new THREE.MeshBasicMaterial({ color: 0x03060f }))
    lens.position.set(0.82, 2.5, -PHONE_D / 2 - 0.105)
    lens.rotation.y = Math.PI
    phone.add(lens)
    const lens2 = lens.clone()
    lens2.position.y = 2.18
    phone.add(lens2)

    const shTex = shadowTexture()
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(5, 2.2), new THREE.MeshBasicMaterial({ map: shTex, transparent: true, depthWrite: false }))
    shadow.rotation.x = -Math.PI / 2
    shadow.position.y = -PHONE_H / 2 - 0.5
    scene.add(shadow)

    // screens
    const screenTex = []
    let shown = -1
    let disposed = false
    const apply = (i) => {
      if (i === shown || !screenTex[i]) return
      screenMat.map = screenTex[i]
      screenMat.color.set(0xffffff)
      screenMat.needsUpdate = true
      shown = i
      cb.current.onScreen?.(i)
    }
    drawScreens().then((canvases) => {
      if (disposed) return
      canvases.forEach((c, i) => {
        const t = new THREE.CanvasTexture(c)
        t.colorSpace = THREE.SRGBColorSpace
        t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy())
        screenTex[i] = t
      })
      apply(Math.max(shownWanted, 0))
    })

    const pointer = new THREE.Vector2()
    const onPointer = (e) => {
      if (e.pointerType !== 'mouse') return
      pointer.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1)
    }
    window.addEventListener('pointermove', onPointer, { passive: true })

    const onContextLost = (e) => { e.preventDefault(); cb.current.onError?.() }
    canvas.addEventListener('webglcontextlost', onContextLost)

    let distance = 16
    const resize = () => {
      const { clientWidth: w, clientHeight: h } = mount
      if (!w || !h) return
      renderer.setSize(w, h, false)
      camera.aspect = w / h
      // keep the whole phone in frame whatever the box shape
      distance = Math.max(15.5, 9.4 / camera.aspect)
      camera.updateProjectionMatrix()
    }
    const ro = new ResizeObserver(resize)
    ro.observe(mount)
    resize()

    let inView = false
    const io = new IntersectionObserver(([e]) => { inView = e.isIntersecting })
    io.observe(mount)

    const progressOf = () => {
      const rect = track.getBoundingClientRect()
      const span = rect.height - window.innerHeight
      return span > 0 ? clamp01(-rect.top / span) : 0
    }

    let spin = 0
    let shownWanted = 0
    let lastP = -1
    let raf = 0
    const start = performance.now()
    const loop = () => {
      raf = requestAnimationFrame(loop)
      if (!inView) return
      const t = (performance.now() - start) / 1000
      const p = progressOf()
      if (Math.abs(p - lastP) > 0.001) { lastP = p; cb.current.onProgress?.(p) }

      const target = easeInOut(clamp01((p - 0.12) / 0.72)) * Math.PI * 2
      spin += (target - spin) * 0.09
      const yaw = BASE_YAW + spin
      phone.rotation.y = yaw + pointer.x * 0.18
      phone.rotation.x = 0.06 - pointer.y * 0.06
      phone.rotation.z = Math.sin(spin) * 0.06
      phone.position.y = Math.sin(t * 1.1) * 0.08
      shadow.scale.setScalar(1 - Math.sin(t * 1.1) * 0.04)

      // swap while the back faces the camera (yaw passes π)
      shownWanted = Math.min(Math.max(Math.floor((yaw + Math.PI) / (Math.PI * 2)), 0), 1)
      apply(shownWanted)

      camera.position.set(pointer.x * 0.5, 0.8 + pointer.y * 0.3, distance)
      camera.lookAt(0, -0.1, 0)
      renderer.render(scene, camera)
    }
    // start after the page's smooth-scroll loop has registered, so the phone never trails it by a frame
    const startTimer = setTimeout(() => { raf = requestAnimationFrame(loop) }, 0)

    return () => {
      disposed = true
      clearTimeout(startTimer)
      cancelAnimationFrame(raf)
      ro.disconnect()
      io.disconnect()
      window.removeEventListener('pointermove', onPointer)
      canvas.removeEventListener('webglcontextlost', onContextLost)
      scene.traverse((o) => {
        o.geometry?.dispose()
        const m = o.material
        if (Array.isArray(m)) m.forEach((x) => x.dispose())
        else m?.dispose()
      })
      screenTex.forEach((x) => x?.dispose())
      textures.forEach((x) => x.dispose())
      shTex.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    }
  }, [trackRef, lite])

  return <div ref={mountRef} className={className} aria-hidden="true" />
}
