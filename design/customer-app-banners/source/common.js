// tiny helpers shared by every banner
let _s = 7; const rnd = () => (_s = (_s * 16807) % 2147483647) / 2147483647;
const R = (a, b) => a + rnd() * (b - a);
const NS = 'http://www.w3.org/2000/svg';
const svg = document.getElementById('s');
const defs = document.createElementNS(NS, 'defs'); svg.appendChild(defs);
function el(tag, attrs, parent = svg) { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); parent.appendChild(e); return e; }
function g(attrs = {}, parent = svg) { return el('g', attrs, parent); }
function lin(id, stops, x1 = 0, y1 = 0, x2 = 0, y2 = 1) { const l = el('linearGradient', { id, x1, y1, x2, y2 }, defs); stops.forEach(([o, c, op = 1]) => el('stop', { offset: o, 'stop-color': c, 'stop-opacity': op }, l)); return `url(#${id})`; }
function rad(id, stops, cx = .5, cy = .5, r = .5, fx, fy) { const a = { id, cx, cy, r }; if (fx != null) { a.fx = fx; a.fy = fy; } const l = el('radialGradient', a, defs); stops.forEach(([o, c, op = 1]) => el('stop', { offset: o, 'stop-color': c, 'stop-opacity': op }, l)); return `url(#${id})`; }
function blur(id, sd) { const f = el('filter', { id, x: '-50%', y: '-50%', width: '200%', height: '200%' }, defs); el('feGaussianBlur', { stdDeviation: sd }, f); return `url(#${id})`; }
function shadow(cx, cy, rx, ry, op = .45, sd = 18, parent = svg) { return el('ellipse', { cx, cy, rx, ry, fill: '#000', opacity: op, filter: blur('b' + Math.round(rnd() * 1e9), sd) }, parent); }
const W = 1440, H = 900;
