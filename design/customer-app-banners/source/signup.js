// Sign up: "everything in one app": a phone showing the app, with food, a ride and groceries floating around it
el('rect', { width: W, height: H, fill: lin('bg', [[0, '#fff1e4'], [1, '#ffe0c4']], 0, 0, 1, 1) });
el('circle', { cx: 720, cy: 450, r: 420, fill: '#ffd0a6', opacity: .55, filter: blur('h', 30) });
[[720, 450, 300], [720, 450, 380]].forEach(([x, y, r]) => el('circle', { cx: x, cy: y, r, fill: 'none', stroke: '#f5731f', 'stroke-width': 2, opacity: .18, 'stroke-dasharray': '6 12' }));
for (let i = 0; i < 40; i++) el('circle', { cx: R(80, 1360), cy: R(60, 840), r: R(3, 7), fill: ['#f5731f', '#ffb27a', '#4caf50', '#2f80ed'][Math.floor(R(0, 4))], opacity: R(.25, .6) });

// phone
const p = g({ transform: 'translate(720 450) rotate(-6)' });
shadow(20, 40, 170, 300, .35, 30, p);
el('rect', { x: -165, y: -320, width: 330, height: 640, rx: 46, fill: '#1c1f26' }, p);
el('rect', { x: -150, y: -305, width: 300, height: 610, rx: 36, fill: '#fafafa' }, p);
el('rect', { x: -40, y: -296, width: 80, height: 18, rx: 9, fill: '#1c1f26' }, p);
// app header
el('path', { d: 'M-150 -269 Q -150 -305 -114 -305 L 114 -305 Q 150 -305 150 -269 L 150 -170 L -150 -170 Z', fill: lin('ah', [[0, '#ff8a3d'], [1, '#f5731f']], 0, 0, 1, 1) }, p);
el('rect', { x: -125, y: -255, width: 120, height: 14, rx: 7, fill: '#fff', opacity: .9 }, p);
el('rect', { x: -125, y: -230, width: 80, height: 10, rx: 5, fill: '#fff', opacity: .6 }, p);
el('rect', { x: -125, y: -205, width: 250, height: 24, rx: 12, fill: '#fff' }, p);
// service tiles
[['#fff1e4', '#f5731f'], ['#e8f5e9', '#43a047'], ['#e3f0ff', '#2f80ed']].forEach(([bg, fg], i) => { const x = -125 + i * 88; el('rect', { x, y: -150, width: 74, height: 74, rx: 16, fill: bg }, p); el('circle', { cx: x + 37, cy: -113, r: 16, fill: fg, opacity: .9 }, p); el('rect', { x: x + 12, y: -66, width: 50, height: 8, rx: 4, fill: '#cfd3da' }, p); });
// cards
for (let k = 0; k < 3; k++) { const y = -40 + k * 108; el('rect', { x: -125, y, width: 250, height: 92, rx: 16, fill: '#fff', stroke: '#eceef2' }, p); el('rect', { x: -113, y: y + 12, width: 68, height: 68, rx: 12, fill: ['#ffcf9e', '#c8e6c9', '#ffe082'][k] }, p); el('rect', { x: -33, y: y + 18, width: 120, height: 12, rx: 6, fill: '#2b2f38', opacity: .85 }, p); el('rect', { x: -33, y: y + 40, width: 90, height: 9, rx: 4, fill: '#9aa0aa' }, p); el('rect', { x: -33, y: y + 60, width: 50, height: 14, rx: 7, fill: '#f5731f', opacity: .9 }, p); }

// floating: burger (top left)
function float(x, y, r, draw) { const f = g({ transform: `translate(${x} ${y}) rotate(${r})` }); shadow(0, 95, 70, 12, .2, 10, f); el('circle', { r: 82, fill: '#fff' }, f); draw(f); return f; }
float(370, 300, -8, f => { el('path', { d: 'M-52 -8 Q -50 -52 0 -52 Q 50 -52 52 -8 Z', fill: '#e9a14b' }, f); for (let i = 0; i < 7; i++) el('ellipse', { cx: R(-30, 30), cy: R(-40, -18), rx: 3, ry: 1.6, fill: '#fff5d6' }, f); el('rect', { x: -56, y: -8, width: 112, height: 10, rx: 5, fill: '#5fbf3f' }, f); el('rect', { x: -54, y: 2, width: 108, height: 16, rx: 6, fill: '#7a3a17' }, f); el('rect', { x: -56, y: 16, width: 112, height: 8, rx: 4, fill: '#ffcd38' }, f); el('path', { d: 'M-52 24 L 52 24 Q 50 46 0 46 Q -50 46 -52 24Z', fill: '#e9a14b' }, f); });
// pizza slice (bottom left)
float(330, 640, 12, f => { el('path', { d: 'M-45 -50 L 50 -40 L 0 55 Z', fill: '#ffc94d' }, f); el('path', { d: 'M-48 -54 Q 2 -66 54 -44 L 50 -36 Q 0 -54 -44 -44 Z', fill: '#d9862f' }, f); [[-12, -22], [16, -16], [4, 10]].forEach(([x, y]) => el('circle', { cx: x, cy: y, r: 9, fill: '#d0322a' }, f)); el('ellipse', { cx: -20, cy: 0, rx: 5, ry: 3, fill: '#3f8a2e' }, f); });
// grocery bag (top right)
float(1080, 290, 8, f => { el('path', { d: 'M-40 -20 L 40 -20 L 34 50 L -34 50 Z', fill: '#d9a467' }, f); el('path', { d: 'M-22 -20 q 0 -28 22 -28 q 22 0 22 28', fill: 'none', stroke: '#b97a3e', 'stroke-width': 6 }, f); el('ellipse', { cx: -16, cy: -30, rx: 14, ry: 24, fill: '#4caf50' }, f); el('path', { d: 'M12 -28 l 6 -36 l 8 36 Z', fill: '#ff8a3d' }, f); el('circle', { cx: 0, cy: 15, r: 12, fill: '#fff', opacity: .8 }, f); });
// scooter (bottom right)
float(1110, 620, -6, f => { el('circle', { cx: -34, cy: 26, r: 16, fill: '#2b2b33' }, f); el('circle', { cx: 36, cy: 26, r: 16, fill: '#2b2b33' }, f); el('path', { d: 'M-50 18 Q -52 -10 -20 -10 L 10 -10 L 30 18 Z', fill: '#f5731f' }, f); el('path', { d: 'M24 18 L 40 -30 L 48 -30 L 34 18Z', fill: '#d9480f' }, f); el('rect', { x: 34, y: -38, width: 26, height: 8, rx: 4, fill: '#2b2b33' }, f); el('rect', { x: -40, y: -26, width: 34, height: 10, rx: 5, fill: '#2b2b33' }, f); });
// location pin + check bubble near phone
const pin = g({ transform: 'translate(930 170)' }); el('path', { d: 'M0 50 C -34 8, -34 -34, 0 -34 C 34 -34, 34 8, 0 50Z', fill: '#f5731f' }, pin); el('circle', { cx: 0, cy: -6, r: 12, fill: '#fff' }, pin);
const ok = g({ transform: 'translate(520 760)' }); el('rect', { x: -70, y: -26, width: 140, height: 52, rx: 26, fill: '#fff' }, ok); shadow(0, 34, 60, 6, .15, 6, ok); el('circle', { cx: -40, cy: 0, r: 16, fill: '#43a047' }, ok); el('path', { d: 'M-48 0 l 6 6 l 12 -12', stroke: '#fff', 'stroke-width': 4, fill: 'none', 'stroke-linecap': 'round' }, ok); el('rect', { x: -14, y: -6, width: 66, height: 12, rx: 6, fill: '#cfd3da' }, ok);
