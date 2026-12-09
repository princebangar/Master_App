// Rides tab: a city road at dusk, a cab and a bike taxi coming towards you with their lights on
const HZ = 500;
el('rect', { width: W, height: H, fill: lin('sky', [[0, '#141a45'], [.35, '#4a2f6b'], [.55, '#d45d5d'], [.68, '#f59a4a'], [.75, '#ffc06a']]) });
// stars
for (let i = 0; i < 90; i++) el('circle', { cx: R(0, W), cy: R(0, 260), r: R(.6, 1.8), fill: '#fff', opacity: R(.3, .9) });
// sun
el('circle', { cx: 720, cy: HZ, r: 260, fill: rad('sg', [[0, '#ffd37a', .9], [.4, '#ff9b4a', .35], [1, '#ff6b3d', 0]]) });
el('circle', { cx: 720, cy: HZ - 10, r: 95, fill: lin('sun', [[0, '#fff1b8'], [1, '#ffb347']]) });
// skyline: far and near layers with lit windows
function skyline(base, minH, maxH, color, winOp, seed) {
  const layer = g();
  let x = -20;
  while (x < W + 20) {
    const w = R(50, 120), h = R(minH, maxH);
    el('rect', { x, y: base - h, width: w, height: h + 5, fill: color }, layer);
    if (rnd() < .3) el('rect', { x: x + w * .4, y: base - h - R(20, 50), width: 4, height: 50, fill: color }, layer);
    for (let wy = base - h + 12; wy < base - 10; wy += 16) for (let wx = x + 8; wx < x + w - 10; wx += 14) if (rnd() < winOp) el('rect', { x: wx, y: wy, width: 6, height: 8, fill: rnd() < .8 ? '#ffd27a' : '#bfe3ff', opacity: R(.5, 1) }, layer);
    x += w + R(2, 10);
  }
  return layer;
}
const far = skyline(HZ, 80, 220, '#3a2c5e', .18); far.setAttribute('opacity', .75);
skyline(HZ + 2, 60, 170, '#1f1736', .32);
// ground + road in perspective
el('rect', { y: HZ, width: W, height: H - HZ, fill: lin('gr', [[0, '#3a2d4f'], [1, '#15111d']]) });
el('path', { d: `M690 ${HZ} L750 ${HZ} L1300 ${H} L140 ${H} Z`, fill: lin('road', [[0, '#3a3346'], [1, '#1d1924']]) });
el('path', { d: `M690 ${HZ} L140 ${H}`, stroke: '#f2f2f2', 'stroke-width': 6, opacity: .7 });
el('path', { d: `M750 ${HZ} L1300 ${H}`, stroke: '#f2f2f2', 'stroke-width': 6, opacity: .7 });
for (let i = 0; i < 9; i++) { const t0 = Math.pow(i / 9, 1.6), t1 = Math.pow((i + .45) / 9, 1.6); const y0 = HZ + t0 * (H - HZ), y1 = HZ + t1 * (H - HZ); const w0 = 2 + t0 * 14, w1 = 2 + t1 * 14; el('path', { d: `M${720 - w0 / 2} ${y0} L${720 + w0 / 2} ${y0} L${720 + w1 / 2} ${y1} L${720 - w1 / 2} ${y1}Z`, fill: '#ffd166', opacity: .85 }); }
// light trails
const trails = g({ filter: blur('tr', 3) });
[[700, '#ff4d4d'], [712, '#ff7a59']].forEach(([x, c]) => el('path', { d: `M${x} ${HZ + 4} L${x - 520} ${H}`, stroke: c, 'stroke-width': 5, opacity: .8 }, trails));
[[740, '#fff2c4'], [728, '#ffe08a']].forEach(([x, c]) => el('path', { d: `M${x} ${HZ + 4} L${x + 520} ${H}`, stroke: c, 'stroke-width': 5, opacity: .7 }, trails));
// street lamps
[[-1, 470], [1, 970]].forEach(([side, x], i) => { for (let k = 0; k < 3; k++) { const t = [.15, .45, .9][k], lx = 720 + side * (40 + t * 640), ly = HZ + t * (H - HZ), h = 40 + t * 260; el('line', { x1: lx, y1: ly, x2: lx, y2: ly - h, stroke: '#16121f', 'stroke-width': 2 + t * 6 }); el('circle', { cx: lx - side * (6 + t * 18), cy: ly - h, r: 30 + t * 50, fill: rad('lg' + i + k, [[0, '#ffd27a', .7], [1, '#ffd27a', 0]]) }); el('circle', { cx: lx - side * (6 + t * 18), cy: ly - h, r: 3 + t * 6, fill: '#fff4cf' }); } });

// a cab, front view
function cab(cx, cy, s) {
  const c = g({ transform: `translate(${cx} ${cy}) scale(${s})` });
  [-95, 95].forEach(x => el('ellipse', { cx: x * 1.4, cy: 170, rx: 170, ry: 60, fill: rad('hb' + x + cx, [[0, '#fff3c4', .55], [1, '#fff3c4', 0]]) }, c));
  shadow(0, 92, 175, 22, .7, 10, c);
  el('rect', { x: -150, y: 40, width: 46, height: 60, rx: 12, fill: '#111' }, c); el('rect', { x: 104, y: 40, width: 46, height: 60, rx: 12, fill: '#111' }, c);
  el('path', { d: 'M-160 30 Q -165 -10 -130 -20 L -95 -95 Q -88 -110 -70 -110 L 70 -110 Q 88 -110 95 -95 L 130 -20 Q 165 -10 160 30 L 160 70 Q 160 85 145 85 L -145 85 Q -160 85 -160 70 Z', fill: lin('cb', [[0, '#ffd23f'], [.6, '#f5a623'], [1, '#c77d0a']]) }, c);
  el('path', { d: 'M-88 -90 L 88 -90 L 115 -25 L -115 -25 Z', fill: lin('ws', [[0, '#5a6b9a'], [1, '#1d2440']]) }, c);
  el('path', { d: 'M-70 -82 L 10 -82 L -30 -32 L -100 -32Z', fill: '#fff', opacity: .12 }, c);
  el('rect', { x: -40, y: -132, width: 80, height: 22, rx: 5, fill: '#1c1c1c' }, c); el('text', { x: 0, y: -116, 'font-family': 'Arial', 'font-weight': 700, 'font-size': 15, fill: '#ffd23f', 'text-anchor': 'middle' }, c).textContent = 'TAXI';
  el('rect', { x: -60, y: 10, width: 120, height: 34, rx: 8, fill: '#222' }, c);
  for (let i = -50; i <= 50; i += 12) el('rect', { x: i - 3, y: 14, width: 6, height: 26, fill: '#444' }, c);
  [-1, 1].forEach(sd => { el('ellipse', { cx: sd * 112, cy: 10, rx: 30, ry: 18, fill: '#fffbe6' }, c); el('ellipse', { cx: sd * 112, cy: 10, rx: 70, ry: 45, fill: rad('hl' + sd + cx, [[0, '#fff', .8], [1, '#fff', 0]]) }, c); });
  el('rect', { x: -45, y: 55, width: 90, height: 20, rx: 3, fill: '#f4f4f4' }, c);
  el('rect', { x: -185, y: -40, width: 30, height: 16, rx: 5, fill: '#e09a14' }, c); el('rect', { x: 155, y: -40, width: 30, height: 16, rx: 5, fill: '#e09a14' }, c);
}
// a bike taxi with a rider, front view
function bike(cx, cy, s) {
  const b = g({ transform: `translate(${cx} ${cy}) scale(${s})` });
  el('ellipse', { cx: 0, cy: 190, rx: 120, ry: 50, fill: rad('bb' + cx, [[0, '#fff3c4', .5], [1, '#fff3c4', 0]]) }, b);
  shadow(0, 128, 60, 12, .7, 6, b);
  el('rect', { x: -14, y: 60, width: 28, height: 70, rx: 12, fill: '#111' }, b);
  el('path', { d: 'M-45 10 L 45 10 L 30 80 L -30 80 Z', fill: lin('bk', [[0, '#ff8a3d'], [1, '#d4560f']]) }, b);
  el('rect', { x: -75, y: -8, width: 150, height: 9, rx: 4, fill: '#222' }, b);
  [-1, 1].forEach(sd => el('rect', { x: sd * 72 - (sd > 0 ? 0 : 14), y: -14, width: 14, height: 20, rx: 4, fill: '#333' }, b));
  el('circle', { cx: 0, cy: 28, r: 17, fill: '#fffbe6' }, b); el('circle', { cx: 0, cy: 28, r: 60, fill: rad('bh' + cx, [[0, '#fff', .8], [1, '#fff', 0]]) }, b);
  // rider
  el('path', { d: 'M-50 -10 Q -55 -90 0 -95 Q 55 -90 50 -10 Z', fill: '#2a3b5f' }, b);
  [-1, 1].forEach(sd => el('path', { d: `M${sd * 40} -70 Q ${sd * 75} -40 ${sd * 72} -8`, stroke: '#2a3b5f', 'stroke-width': 18, fill: 'none', 'stroke-linecap': 'round' }, b));
  el('circle', { cx: 0, cy: -128, r: 38, fill: lin('hm', [[0, '#ff9a4d'], [1, '#e0600f']]) }, b);
  el('path', { d: 'M-30 -132 Q 0 -150 30 -132 L 26 -110 Q 0 -100 -26 -110 Z', fill: '#16213a' }, b);
  el('path', { d: 'M-20 -138 Q 0 -146 14 -138', stroke: '#fff', 'stroke-width': 3, opacity: .4, fill: 'none' }, b);
}
cab(600, 640, .95);
bike(905, 630, .82);
// glow on the road under the lights + vignette
el('rect', { width: W, height: H, fill: rad('vg', [[.55, '#000', 0], [1, '#000', .5]], .5, .5, .75) });
