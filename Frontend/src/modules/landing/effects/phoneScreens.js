// Draws the two app screens shown on the 3D phone, at 2x of a 320 x 680 screen.
// They mirror the real customer app: a picture header with the Food / Quick tabs, then content.

export const SCREEN_W = 640
export const SCREEN_H = 1360
const R = 72 // screen corner radius, matches the phone's glass

const loadImage = (src) =>
  new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = src
  })

function rr(ctx, x, y, w, h, r) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function cover(ctx, img, x, y, w, h, focusY = 0.5) {
  if (!img) { ctx.fillStyle = '#e6e8ee'; ctx.fillRect(x, y, w, h); return }
  const s = Math.max(w / img.width, h / img.height)
  const sw = w / s
  const sh = h / s
  ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) * focusY, sw, sh, x, y, w, h)
}

const font = (size, weight = 400) => `${weight} ${size}px Figtree, system-ui, sans-serif`
const display = (size) => `500 ${size}px 'Bricolage Grotesque', Figtree, sans-serif`

function header(ctx, img, dark, activeTab) {
  cover(ctx, img, 0, 0, SCREEN_W, 440, 0.45)
  const g = ctx.createLinearGradient(0, 0, 0, 440)
  if (dark) {
    g.addColorStop(0, 'rgba(3,6,15,0.65)'); g.addColorStop(0.55, 'rgba(3,6,15,0)'); g.addColorStop(1, 'rgba(3,6,15,0.4)')
  } else {
    g.addColorStop(0, 'rgba(255,255,255,0.7)'); g.addColorStop(0.5, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(18,24,49,0.18)')
  }
  ctx.fillStyle = g
  ctx.fillRect(0, 0, SCREEN_W, 440)

  const ink = dark ? '#ffffff' : '#121831'
  ctx.fillStyle = ink
  ctx.font = font(26, 600)
  ctx.fillText('9:41', 56, 62)
  ctx.font = font(34, 600)
  ctx.fillText('Deliver to Home', 40, 140)
  ctx.globalAlpha = 0.8
  ctx.font = font(24)
  ctx.fillText('Flat 304, Sunrise Residency', 40, 178)
  ctx.globalAlpha = 1

  // tabs
  ctx.fillStyle = dark ? 'rgba(3,6,15,0.5)' : 'rgba(18,24,49,0.45)'
  rr(ctx, 32, 352, SCREEN_W - 64, 68, 24); ctx.fill()
  const half = (SCREEN_W - 64 - 16) / 2
  const ax = activeTab === 0 ? 40 : 40 + half + 0
  ctx.fillStyle = '#ffffff'
  rr(ctx, ax, 360, half, 52, 18); ctx.fill()
  ctx.font = font(24, 600)
  ctx.textAlign = 'center'
  ;['Food', 'Quick'].forEach((t, i) => {
    ctx.fillStyle = i === activeTab ? '#121831' : 'rgba(255,255,255,0.9)'
    ctx.fillText(t, 40 + half * i + half / 2, 394)
  })
  ctx.textAlign = 'left'
}

function bottomNav(ctx) {
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, SCREEN_H - 120, SCREEN_W, 120)
  ctx.fillStyle = 'rgba(18,24,49,0.08)'
  ctx.fillRect(0, SCREEN_H - 120, SCREEN_W, 2)
  ctx.font = font(22, 500)
  ctx.textAlign = 'center'
  ;['Home', 'Search', 'Orders', 'Profile'].forEach((t, i) => {
    const x = 80 + i * 160
    ctx.fillStyle = i === 0 ? '#3b7a0c' : '#8a90a3'
    rr(ctx, x - 14, SCREEN_H - 96, 28, 28, 8); ctx.fill()
    ctx.fillText(t, x, SCREEN_H - 36)
  })
  ctx.textAlign = 'left'
}

function frame() {
  const c = document.createElement('canvas')
  c.width = SCREEN_W
  c.height = SCREEN_H
  const ctx = c.getContext('2d')
  rr(ctx, 0, 0, SCREEN_W, SCREEN_H, R)
  ctx.clip()
  ctx.fillStyle = '#f4f5f8'
  ctx.fillRect(0, 0, SCREEN_W, SCREEN_H)
  return [c, ctx]
}

function foodScreen(img) {
  const [c, ctx] = frame()
  header(ctx, img.food, true, 0)
  ctx.fillStyle = '#121831'
  ctx.font = display(34)
  ctx.fillText('Restaurants near you', 32, 500)

  const rows = [
    ['biryani', 'Shahi Handi', 'Biryani · North Indian', '4.4', '30–35 min', '₹300 for two'],
    ['paneer', 'Punjab Rasoi', 'North Indian · Curries', '4.2', '25–30 min', '₹250 for two'],
    ['dal', 'Dal Baati House', 'Rajasthani · Thali', '4.5', '35–40 min', '₹350 for two'],
  ]
  rows.forEach(([key, name, cuisine, rating, time, price], i) => {
    const y = 532 + i * 196
    ctx.fillStyle = '#ffffff'
    rr(ctx, 24, y, SCREEN_W - 48, 176, 28); ctx.fill()
    ctx.save(); rr(ctx, 40, y + 16, 144, 144, 20); ctx.clip(); cover(ctx, img[key], 40, y + 16, 144, 144); ctx.restore()
    ctx.fillStyle = '#121831'; ctx.font = font(30, 600); ctx.fillText(name, 208, y + 56)
    ctx.fillStyle = '#636a80'; ctx.font = font(22); ctx.fillText(cuisine, 208, y + 92)
    ctx.fillStyle = '#1f7a3a'; rr(ctx, 208, y + 114, 64, 36, 10); ctx.fill()
    ctx.fillStyle = '#ffffff'; ctx.font = font(22, 600); ctx.fillText(rating, 222, y + 140)
    ctx.fillStyle = '#4a5269'; ctx.font = font(22); ctx.fillText(`${time} · ${price}`, 286, y + 140)
  })

  // live order strip
  const y = 1124
  ctx.fillStyle = '#0e1736'
  rr(ctx, 24, y, SCREEN_W - 48, 96, 28); ctx.fill()
  ctx.fillStyle = '#9ee03a'
  ctx.beginPath(); ctx.arc(72, y + 48, 10, 0, Math.PI * 2); ctx.fill()
  ctx.fillStyle = '#ffffff'; ctx.font = font(26, 600); ctx.fillText('Rohit is on the way', 100, y + 44)
  ctx.fillStyle = '#a9b1cc'; ctx.font = font(22); ctx.fillText('Arriving in 12 min', 100, y + 76)
  bottomNav(ctx)
  return c
}

function dailyScreen(img) {
  const [c, ctx] = frame()
  header(ctx, img.daily, false, 1)
  ctx.fillStyle = '#121831'
  ctx.font = display(34)
  ctx.fillText('Shop by category', 32, 500)

  const tiles = [['tomatoes', 'Vegetables'], ['apple', 'Fruits'], ['milk', 'Milk'], ['eggs', 'Eggs'], ['greens', 'Leafy greens'], ['carrots', 'Carrots']]
  const tw = (SCREEN_W - 48 - 32) / 3
  tiles.forEach(([key, label], i) => {
    const x = 24 + (i % 3) * (tw + 16)
    const y = 528 + Math.floor(i / 3) * 252
    ctx.fillStyle = '#ffffff'
    rr(ctx, x, y, tw, 236, 24); ctx.fill()
    ctx.save(); rr(ctx, x + 10, y + 10, tw - 20, 168, 16); ctx.clip(); cover(ctx, img[key], x + 10, y + 10, tw - 20, 168); ctx.restore()
    ctx.fillStyle = '#121831'; ctx.font = font(22, 500); ctx.fillText(label, x + 14, y + 214)
  })

  // basket bar
  const y = 1124
  ctx.fillStyle = '#0e1736'
  rr(ctx, 24, y, SCREEN_W - 48, 96, 28); ctx.fill()
  ctx.fillStyle = '#ffffff'; ctx.font = font(26, 600); ctx.fillText('3 items · ₹128', 56, y + 44)
  ctx.fillStyle = '#a9b1cc'; ctx.font = font(22); ctx.fillText('Arriving in minutes', 56, y + 76)
  ctx.fillStyle = '#9ee03a'; rr(ctx, SCREEN_W - 236, y + 20, 188, 56, 16); ctx.fill()
  ctx.fillStyle = '#0a1226'; ctx.font = font(24, 600); ctx.textAlign = 'center'
  ctx.fillText('View basket', SCREEN_W - 142, y + 56); ctx.textAlign = 'left'
  bottomNav(ctx)
  return c
}

/** Resolves to [foodCanvas, dailyCanvas] once fonts and pictures are ready. */
export async function drawScreens() {
  await Promise.race([
    Promise.all([document.fonts.load(font(26, 600)), document.fonts.load(font(22)), document.fonts.load(display(34))]),
    new Promise((r) => setTimeout(r, 2000)),
  ]).catch(() => undefined)
  const keys = ['biryani', 'paneer', 'dal', 'tomatoes', 'apple', 'milk', 'eggs', 'greens', 'carrots']
  const loaded = await Promise.all([
    loadImage('/landing/food.webp'),
    loadImage('/landing/dailyneeds.webp'),
    ...keys.map((k) => loadImage(`/landing/items/${k}.webp`)),
  ])
  const img = { food: loaded[0], daily: loaded[1] }
  keys.forEach((k, i) => { img[k] = loaded[i + 2] })
  return [foodScreen(img), dailyScreen(img)]
}
