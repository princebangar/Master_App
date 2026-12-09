// Log in: a delivery rider on an orange scooter, morning city street
el('rect', { width: W, height: H, fill: lin('sky', [[0, '#ffcf9e'], [.55, '#ffe9d2'], [1, '#fff6ec']]) });
el('circle', { cx: 1080, cy: 260, r: 120, fill: '#fff3d6' }); el('circle', { cx: 1080, cy: 260, r: 260, fill: rad('sun', [[0, '#fff', .6], [1, '#fff', 0]]) });
// pastel skyline layers
function city(base, minH, maxH, color, win) {
  let x = -10; while (x < W) { const w = R(70, 150), h = R(minH, maxH); el('rect', { x, y: base - h, width: w, height: h, fill: color, rx: 3 }); if (win) for (let wy = base - h + 16; wy < base - 16; wy += 26) for (let wx = x + 12; wx < x + w - 16; wx += 22) el('rect', { x: wx, y: wy, width: 10, height: 14, fill: '#fff', opacity: .35 }); x += w + R(4, 14); }
}
city(640, 120, 330, '#f6c79d', false);
city(640, 80, 220, '#eeb184', true);
// trees
for (let x = 60; x < W; x += R(150, 240)) { el('rect', { x: x - 5, y: 560, width: 10, height: 80, fill: '#9a6b47' }); el('circle', { cx: x, cy: 545, r: R(38, 52), fill: '#7cb36b' }); el('circle', { cx: x - 20, cy: 560, r: 30, fill: '#6aa45a' }); }
// sidewalk + road
el('rect', { y: 640, width: W, height: 40, fill: '#e7d3c2' });
el('rect', { y: 680, width: W, height: 220, fill: lin('rd', [[0, '#5d5a66'], [1, '#3f3c47']]) });
for (let x = 0; x < W; x += 160) el('rect', { x, y: 785, width: 90, height: 10, rx: 3, fill: '#f5f5f5', opacity: .8 });
// speed lines
for (let i = 0; i < 6; i++) el('line', { x1: R(150, 380), y1: 470 + i * 34, x2: R(420, 520), y2: 470 + i * 34, stroke: '#fff', 'stroke-width': R(3, 6), 'stroke-linecap': 'round', opacity: .7 });

el('path', { d: 'M520 590 C 700 520, 900 600, 1150 500', stroke: '#e2560c', 'stroke-width': 5, 'stroke-dasharray': '4 14', 'stroke-linecap': 'round', fill: 'none', opacity: .7 });
// scooter + rider, side view, facing right
const s = g({ transform: 'translate(720 520)' });
shadow(0, 205, 260, 18, .35, 10, s);
function wheel(x) { el('circle', { cx: x, cy: 160, r: 58, fill: '#1e1e24' }, s); el('circle', { cx: x, cy: 160, r: 34, fill: '#b9bcc6' }, s); el('circle', { cx: x, cy: 160, r: 12, fill: '#55585f' }, s); }
wheel(-165); wheel(175);
// body
el('path', { d: 'M-230 120 Q -240 40 -150 30 L 40 30 Q 70 30 80 60 L 110 120 Q 120 150 90 150 L -200 150 Q -230 150 -230 120Z', fill: lin('bd', [[0, '#ff9a4d'], [1, '#e2560c']]) }, s);
el('path', { d: 'M90 140 L 150 -60 L 175 -60 L 120 145Z', fill: '#e2560c' }, s);
el('path', { d: 'M110 110 Q 175 80 230 120 L 235 150 L 115 150Z', fill: lin('fd', [[0, '#ff9a4d'], [1, '#d24e08']]) }, s);
el('rect', { x: 140, y: -78, width: 60, height: 14, rx: 7, fill: '#2b2b33' }, s);
el('path', { d: 'M195 -50 q 30 0 30 22 q -18 6 -32 0Z', fill: '#fff6cc' }, s);
el('path', { d: 'M-190 22 L 0 22 Q 15 22 15 8 L -170 8 Q -195 8 -190 22Z', fill: '#2b2b33' }, s);
// delivery box
el('rect', { x: -300, y: -150, width: 170, height: 165, rx: 14, fill: lin('bx', [[0, '#ff8a3d'], [1, '#d9480f']]) }, s);
el('rect', { x: -300, y: -150, width: 170, height: 28, rx: 14, fill: '#ffb27a' }, s);
el('path', { d: 'M-247 -80 h 64 l -8 56 h -48 Z', fill: 'none', stroke: '#fff', 'stroke-width': 8, 'stroke-linejoin': 'round' }, s);
el('path', { d: 'M-233 -80 q 0 -24 18 -24 q 18 0 18 24', fill: 'none', stroke: '#fff', 'stroke-width': 7 }, s);
el('rect', { x: -150, y: -10, width: 40, height: 30, fill: '#2b2b33' }, s);
// rider
el('path', { d: 'M-70 8 L -20 100 L 30 100', stroke: '#24324f', 'stroke-width': 34, fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, s);
el('path', { d: 'M28 100 h 36', stroke: '#1a1a1f', 'stroke-width': 22, 'stroke-linecap': 'round' }, s);
el('path', { d: 'M-110 0 Q -120 -120 -50 -170 L 0 -160 Q 20 -80 -20 10 Z', fill: lin('jk', [[0, '#ff8a3d'], [1, '#e2560c']]) }, s);
el('path', { d: 'M-40 -150 Q 60 -120 150 -70', stroke: '#e2560c', 'stroke-width': 28, fill: 'none', 'stroke-linecap': 'round' }, s);
el('circle', { cx: 150, cy: -70, r: 15, fill: '#2b2b33' }, s);
el('path', { d: 'M-90 -110 L -10 -150', stroke: '#fff', 'stroke-width': 6, opacity: .7 }, s);
// helmet
el('circle', { cx: -40, cy: -215, r: 56, fill: lin('hm', [[0, '#ffffff'], [1, '#d9dde5']]) }, s);
el('path', { d: 'M-12 -240 Q 26 -230 22 -195 L -20 -190 Q -30 -215 -12 -240Z', fill: '#1c2a44' }, s);
el('path', { d: 'M-80 -250 Q -40 -280 0 -258', stroke: '#ff8a3d', 'stroke-width': 10, fill: 'none', 'stroke-linecap': 'round' }, s);
// little floating map pin over the route
const pin = g({ transform: 'translate(1180 430)' });
shadow(0, 70, 26, 6, .25, 4, pin);
el('path', { d: 'M0 60 C -40 10, -40 -40, 0 -40 C 40 -40, 40 10, 0 60Z', fill: '#e2560c' }, pin);
el('circle', { cx: 0, cy: -8, r: 14, fill: '#fff' }, pin);
