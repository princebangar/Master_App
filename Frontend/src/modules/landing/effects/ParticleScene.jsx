/**
 * Effect #4, particle disintegration, adapted for Aodo.
 * Lime particles form the Aodo wordmark, a steaming bowl (Food) and the logo's shopping bag (Quick).
 * The cursor blasts them apart in proportion to its speed, a click detonates the whole shape, and
 * `shape` morphs between the three with a per-particle stagger. Everything after setup runs in the shader.
 * Loaded lazily: this file is the only place the hero imports Three.js.
 */
import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { MeshSurfaceSampler } from 'three/examples/jsm/math/MeshSurfaceSampler.js'

const VERT = /* glsl */ `
  attribute vec3 aShape1;
  attribute vec3 aShape2;
  attribute float aSeed;
  uniform float uFrom;
  uniform float uTo;
  uniform float uMorph;
  uniform vec3 uMouse;
  uniform float uForce;
  uniform float uBurst;
  uniform float uTime;
  uniform float uSize;
  varying float vSeed;
  varying float vHeat;

  vec3 pick(float i) {
    if (i < 0.5) return position;
    if (i < 1.5) return aShape1;
    return aShape2;
  }
  vec3 hashDir(float s) {
    vec3 d = vec3(fract(sin(s * 91.3) * 4375.85), fract(sin(s * 47.7) * 2381.13), fract(sin(s * 13.1) * 9137.7)) - 0.5;
    return normalize(d + 0.0001);
  }
  void main() {
    vSeed = aSeed;
    float t = smoothstep(aSeed * 0.5, aSeed * 0.5 + 0.5, uMorph);
    vec3 p = mix(pick(uFrom), pick(uTo), t);
    p += hashDir(aSeed * 3.1) * sin(t * 3.14159) * 0.7;
    p += hashDir(aSeed) * sin(uTime * 1.5 + aSeed * 40.0) * 0.014;

    vec4 world = modelMatrix * vec4(p, 1.0);
    vec3 d = world.xyz - uMouse;
    float fall = smoothstep(1.4, 0.0, length(d));
    world.xyz += normalize(d + 0.0001) * fall * uForce * (0.6 + aSeed);
    world.xyz += hashDir(aSeed * 7.0) * fall * uForce * 0.35;
    world.xyz += hashDir(aSeed * 11.0) * uBurst * (2.0 + aSeed * 4.0);
    vHeat = clamp(fall * uForce + uBurst, 0.0, 1.0);

    vec4 mv = viewMatrix * world;
    gl_PointSize = uSize * (0.6 + aSeed * 0.8) * (6.0 / -mv.z);
    gl_Position = projectionMatrix * mv;
  }
`

// Colours in linear space; colorspace_fragment converts to sRGB
const FRAG = /* glsl */ `
  varying float vSeed;
  varying float vHeat;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float r = length(c);
    if (r > 0.5) discard;
    float a = smoothstep(0.5, 0.0, r);
    vec3 lime = vec3(0.34, 0.74, 0.045);
    vec3 spark = vec3(1.0, 0.98, 0.86);
    vec3 col = mix(lime, spark, step(0.88, vSeed) + vHeat * 0.6);
    gl_FragColor = vec4(col, a * 0.8);
    #include <colorspace_fragment>
  }
`

/* ---------------------------------------------------------------- shapes */

// Samples several geometries into one point cloud, each part getting its share of the points
function sampleParts(parts, count) {
  const out = new Float32Array(count * 3)
  const v = new THREE.Vector3()
  let offset = 0
  parts.forEach(({ geo, share }, i) => {
    const n = i === parts.length - 1 ? count - offset : Math.round(count * share)
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial())
    const sampler = new MeshSurfaceSampler(mesh).build()
    for (let k = 0; k < n; k++) {
      sampler.sample(v)
      out.set([v.x, v.y, v.z], (offset + k) * 3)
    }
    offset += n
    geo.dispose()
    mesh.material.dispose()
  })
  // shuffle so the stagger mixes parts instead of morphing them one after another
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    for (let a = 0; a < 3; a++) {
      const t = out[i * 3 + a]; out[i * 3 + a] = out[j * 3 + a]; out[j * 3 + a] = t
    }
  }
  return out
}

function sampleWordmark(count) {
  const W = 640
  const H = 256
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const ctx = c.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.font = "600 200px 'Bricolage Grotesque', 'Figtree', sans-serif"
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('Aodo', W / 2, H / 2 + 6)
  const data = ctx.getImageData(0, 0, W, H).data
  const filled = []
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (data[(y * W + x) * 4 + 3] > 128) filled.push(x, y)
  const out = new Float32Array(count * 3)
  const pairs = filled.length / 2
  const scale = 5.4 / W
  for (let i = 0; i < count; i++) {
    const k = Math.floor(Math.random() * pairs) * 2
    out.set([(filled[k] + Math.random() - W / 2) * scale, -(filled[k + 1] + Math.random() - H / 2) * scale, (Math.random() - 0.5) * 0.5], i * 3)
  }
  return out
}

function sampleBowl(count) {
  const profile = [[0.55, -1.25], [1.15, -1.1], [1.65, -0.7], [1.95, -0.1], [2.02, 0.05]].map(([x, y]) => new THREE.Vector2(x, y))
  const bowl = new THREE.LatheGeometry(profile, 72)
  const dome = new THREE.SphereGeometry(1.95, 64, 16, 0, Math.PI * 2, 0, 0.95)
  dome.scale(1, 0.32, 1)
  dome.translate(0, -0.18, 0)
  const steam = [-0.6, 0, 0.6].map((x, i) => {
    const pts = [0, 1, 2, 3, 4].map((k) => new THREE.Vector3(x + Math.sin(k * 1.7 + i) * 0.22, 0.45 + k * 0.42, 0))
    return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 48, 0.035, 6)
  })
  const base = new THREE.CircleGeometry(0.55, 32)
  base.rotateX(-Math.PI / 2)
  base.translate(0, -1.25, 0)
  const parts = [{ geo: bowl, share: 0.43 }, { geo: base, share: 0.03 }, { geo: dome, share: 0.36 }, ...steam.map((geo) => ({ geo, share: 0.06 }))]
  parts.forEach(({ geo }) => { geo.rotateX(0.38); geo.translate(0, -0.15, 0) })
  return sampleParts(parts, count)
}

function sampleBag(count) {
  const box = new THREE.BoxGeometry(2.6, 2.3, 1.0, 8, 8, 4)
  box.translate(0, -0.55, 0)
  const handle = new THREE.TorusGeometry(0.72, 0.07, 12, 64, Math.PI)
  handle.translate(0, 0.6, 0)
  // the logo's swoosh across the front of the bag
  const swoosh = new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3([[-1.15, -1.25], [-0.4, -0.95], [0.4, -0.45], [1.15, 0.2]].map(([x, y]) => new THREE.Vector3(x, y, 0.52))),
    64, 0.1, 8,
  )
  const leaf = new THREE.SphereGeometry(1, 24, 12)
  leaf.scale(0.5, 0.2, 0.06)
  leaf.rotateZ(0.7)
  leaf.translate(1.25, 1.05, 0.1)
  const leaf2 = new THREE.SphereGeometry(1, 24, 12)
  leaf2.scale(0.38, 0.15, 0.06)
  leaf2.rotateZ(1.3)
  leaf2.translate(0.85, 1.2, 0.1)
  const parts = [{ geo: box, share: 0.6 }, { geo: handle, share: 0.12 }, { geo: swoosh, share: 0.16 }, { geo: leaf, share: 0.07 }, { geo: leaf2, share: 0.05 }]
  parts.forEach(({ geo }) => geo.rotateY(-0.35))
  return sampleParts(parts, count)
}

/* ---------------------------------------------------------------- component */

export default function ParticleScene({ count, shape, className, onError }) {
  const mountRef = useRef(null)
  const shapeRef = useRef(null)
  const errorRef = useRef(onError)
  errorRef.current = onError
  const initialShape = useRef(shape)

  useEffect(() => {
    const mount = mountRef.current
    if (!mount) return undefined

    let renderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, powerPreference: 'high-performance' })
    } catch {
      errorRef.current?.()
      return undefined
    }
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    renderer.setPixelRatio(dpr)
    renderer.setClearColor(0x000000, 0)
    const canvas = renderer.domElement
    Object.assign(canvas.style, { width: '100%', height: '100%', display: 'block', touchAction: 'pan-y' })
    mount.appendChild(canvas)

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100)
    camera.position.set(0, 0, 8)

    let disposed = false
    let points = null
    const uniforms = {
      uFrom: { value: initialShape.current },
      uTo: { value: initialShape.current },
      uMorph: { value: 1 },
      uMouse: { value: new THREE.Vector3(99, 99, 99) },
      uForce: { value: 0 },
      uBurst: { value: 0 },
      uTime: { value: 0 },
      uSize: { value: 2.3 * dpr },
    }

    const build = () => {
      if (disposed) return
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(sampleWordmark(count), 3))
      geometry.setAttribute('aShape1', new THREE.BufferAttribute(sampleBowl(count), 3))
      geometry.setAttribute('aShape2', new THREE.BufferAttribute(sampleBag(count), 3))
      const seeds = new Float32Array(count)
      for (let i = 0; i < count; i++) seeds[i] = Math.random()
      geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1))
      geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 6)
      const material = new THREE.ShaderMaterial({
        vertexShader: VERT, fragmentShader: FRAG, uniforms,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      })
      points = new THREE.Points(geometry, material)
      scene.add(points)
      requestRender()
    }
    // sample the wordmark only once the real font is in, or it samples the fallback
    Promise.race([document.fonts.load("600 200px 'Bricolage Grotesque'"), new Promise((r) => setTimeout(r, 2000))])
      .catch(() => undefined)
      .then(build)

    let morphStart = -1
    shapeRef.current = {
      set: (s) => {
        if (s === uniforms.uTo.value && uniforms.uMorph.value >= 1) return
        uniforms.uFrom.value = uniforms.uMorph.value >= 0.5 ? uniforms.uTo.value : uniforms.uFrom.value
        uniforms.uTo.value = s
        uniforms.uMorph.value = reduced ? 1 : 0
        morphStart = reduced ? -1 : performance.now()
        requestRender()
      },
    }

    let burstAt = -1
    const raycaster = new THREE.Raycaster()
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0)
    const ndc = new THREE.Vector2()
    const hit = new THREE.Vector3()
    let speed = 0
    let last = null
    const onMove = (e) => {
      const rect = canvas.getBoundingClientRect()
      ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1)
      raycaster.setFromCamera(ndc, camera)
      if (raycaster.ray.intersectPlane(plane, hit)) uniforms.uMouse.value.copy(hit)
      if (last) speed += Math.hypot(e.clientX - last.x, e.clientY - last.y)
      last = { x: e.clientX, y: e.clientY }
      requestRender()
    }
    const onLeave = () => { last = null; uniforms.uMouse.value.set(99, 99, 99) }
    const onDown = () => { burstAt = performance.now(); requestRender() }
    canvas.addEventListener('pointermove', onMove)
    canvas.addEventListener('pointerleave', onLeave)
    canvas.addEventListener('pointerdown', onDown)

    const resize = () => {
      const { clientWidth: w, clientHeight: h } = mount
      if (!w || !h) return
      renderer.setSize(w, h, false)
      camera.aspect = w / h
      camera.position.z = Math.max(6.4, 7.4 / camera.aspect)
      camera.updateProjectionMatrix()
      requestRender()
    }
    const ro = new ResizeObserver(resize)
    ro.observe(mount)

    let inView = true
    const io = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting
      if (inView) requestRender()
    })
    io.observe(mount)

    const onContextLost = (e) => { e.preventDefault(); errorRef.current?.() }
    canvas.addEventListener('webglcontextlost', onContextLost)

    const start = performance.now()
    let raf = 0
    let force = 0
    const frame = () => {
      raf = 0
      if (disposed) return
      const now = performance.now()
      const t = (now - start) / 1000
      force += (Math.min(speed / 40, 1.6) - force) * 0.15
      speed *= 0.6
      if (reduced) force = 0
      uniforms.uForce.value = force
      uniforms.uTime.value = reduced ? 0 : t
      if (morphStart >= 0) {
        uniforms.uMorph.value = Math.min((now - morphStart) / 1600, 1)
        if (uniforms.uMorph.value >= 1) morphStart = -1
      }
      if (burstAt >= 0) {
        const bt = (now - burstAt) / 1000
        uniforms.uBurst.value = bt < 0.25 ? bt / 0.25 : Math.max(0, Math.exp(-(bt - 0.25) * 2.2) * Math.cos((bt - 0.25) * 3))
        if (bt > 3 || reduced) { burstAt = -1; uniforms.uBurst.value = 0 }
      }
      if (points && !reduced) {
        // sway, never spin, so the wordmark is never seen mirrored
        points.rotation.y = Math.sin(t * 0.35) * 0.55
        points.rotation.x = Math.sin(t * 0.3) * 0.12
      }
      renderer.render(scene, camera)
      if (!reduced && inView) raf = requestAnimationFrame(frame)
    }
    function requestRender() {
      if (!raf && !disposed) raf = requestAnimationFrame(frame)
    }
    resize()

    return () => {
      disposed = true
      cancelAnimationFrame(raf)
      ro.disconnect()
      io.disconnect()
      canvas.removeEventListener('pointermove', onMove)
      canvas.removeEventListener('pointerleave', onLeave)
      canvas.removeEventListener('pointerdown', onDown)
      canvas.removeEventListener('webglcontextlost', onContextLost)
      shapeRef.current = null
      points?.geometry.dispose()
      points?.material.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    }
  }, [count])

  useEffect(() => { shapeRef.current?.set(shape) }, [shape])

  return <div ref={mountRef} className={className} aria-hidden="true" />
}
