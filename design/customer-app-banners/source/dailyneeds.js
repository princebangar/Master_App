// Dailyneeds tab: a paper grocery bag full of fresh produce on a bright kitchen counter
el('rect', { width: W, height: H, fill: lin('bg', [[0, '#fff4e3'], [.6, '#f3f9ef'], [1, '#e3f2e6']], 0, 0, 1, 1) });
el('circle', { cx: 300, cy: 260, r: 340, fill: '#ffe6c7', opacity: .55, filter: blur('c1', 40) });
el('circle', { cx: 1180, cy: 330, r: 360, fill: '#d7f0dc', opacity: .7, filter: blur('c2', 40) });
// counter top
el('rect', { y: 640, width: W, height: 260, fill: lin('ct', [[0, '#e9cfa8'], [1, '#c99d6a']]) });
el('rect', { y: 636, width: W, height: 8, fill: '#f7e6cb' });
for (let i = 0; i < 16; i++) { const y = R(660, 890); el('path', { d: `M0 ${y} C 400 ${y + R(-8, 8)}, 1000 ${y + R(-8, 8)}, 1440 ${y + R(-6, 6)}`, stroke: '#b3854f', 'stroke-width': R(.6, 1.6), fill: 'none', opacity: .25 }); }

const cx = 720;
shadow(cx + 10, 690, 260, 30, .35, 16);
// items behind the bag
const back = g();
// baguette
el('path', { d: 'M650 520 L 600 170 Q 600 140 630 140 Q 660 140 668 170 L 705 520 Z', fill: lin('bq', [[0, '#e8b46a'], [1, '#c07a2e']], 0, 0, 1, 0) }, back);
for (let y = 190; y < 480; y += 50) el('path', { d: `M612 ${y} q 30 -14 54 6`, stroke: '#8a4f1a', 'stroke-width': 5, fill: 'none', 'stroke-linecap': 'round', opacity: .7 }, back);
// leafy greens
for (let i = 0; i < 26; i++) { const x = R(700, 880), y = R(170, 330); el('ellipse', { cx: x, cy: y, rx: R(30, 50), ry: R(45, 70), fill: rnd() < .5 ? '#5aa344' : '#3f8a2e', transform: `rotate(${R(-50, 50)} ${x} ${y})` }, back); }
for (let i = 0; i < 10; i++) { const x = R(720, 860); el('path', { d: `M${x} 420 Q ${x + R(-20, 20)} 300 ${x + R(-40, 40)} ${R(190, 260)}`, stroke: '#d9efc4', 'stroke-width': 4, fill: 'none', opacity: .8 }, back); }
// milk bottle
el('rect', { x: 810, y: 260, width: 86, height: 260, rx: 30, fill: lin('mk', [[0, '#ffffff'], [1, '#e3e8ee']], 0, 0, 1, 0) }, back);
el('rect', { x: 828, y: 222, width: 50, height: 50, rx: 8, fill: '#f3f6f9' }, back);
el('rect', { x: 824, y: 206, width: 58, height: 22, rx: 6, fill: '#2f80ed' }, back);
el('rect', { x: 810, y: 330, width: 86, height: 80, fill: '#2f80ed' }, back);
el('text', { x: 853, y: 380, 'font-family': 'Arial', 'font-weight': 700, 'font-size': 24, fill: '#fff', 'text-anchor': 'middle' }, back).textContent = 'MILK';
el('rect', { x: 822, y: 270, width: 10, height: 220, rx: 5, fill: '#fff', opacity: .7 }, back);
// carrots with leaves
[[560, 250, -18], [590, 230, -8]].forEach(([x, y, r], i) => { const c = g({ transform: `rotate(${r} ${x} ${y})` }, back); el('path', { d: `M${x - 22} ${y} Q ${x} ${y + 300} ${x + 4} ${y + 300} Q ${x + 8} ${y + 300} ${x + 22} ${y} Z`, fill: lin('cr' + i, [[0, '#ff9a3c'], [1, '#e8650f']], 0, 0, 1, 0) }, c); for (let k = 0; k < 6; k++) el('path', { d: `M${x - 18} ${y + 50 + k * 40} l 14 4`, stroke: '#b9480a', 'stroke-width': 2.5 }, c); for (let k = -2; k <= 2; k++) el('path', { d: `M${x} ${y} Q ${x + k * 18} ${y - 60} ${x + k * 30} ${y - 110}`, stroke: '#3f8a2e', 'stroke-width': 7, fill: 'none', 'stroke-linecap': 'round' }, c); });

// the paper bag
const bag = g();
el('path', { d: `M${cx - 210} 400 L ${cx + 210} 400 L ${cx + 190} 690 L ${cx - 190} 690 Z`, fill: lin('bag', [[0, '#d9a467'], [.5, '#e8b97f'], [1, '#c48a4c']], 0, 0, 1, 0) }, bag);
el('path', { d: `M${cx - 210} 400 L ${cx - 230} 360 L ${cx + 230} 360 L ${cx + 210} 400 Z`, fill: '#c88f50' }, bag);
for (let i = 0; i < 14; i++) el('line', { x1: cx - 200 + i * 30, y1: 405, x2: cx - 182 + i * 28, y2: 688, stroke: '#a9733a', 'stroke-width': 1, opacity: .25 }, bag);
el('circle', { cx, cy: 545, r: 62, fill: '#fff', opacity: .9 }, bag);
el('path', { d: `M${cx - 28} 532 l 8 38 h 42 l 10 -30 h -54`, stroke: '#3f8a2e', 'stroke-width': 6, fill: 'none', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, bag);
el('circle', { cx: cx - 12, cy: 582, r: 5, fill: '#3f8a2e' }, bag); el('circle', { cx: cx + 18, cy: 582, r: 5, fill: '#3f8a2e' }, bag);

// produce on the counter
function tomato(x, y, r) { shadow(x + 5, y + r * .8, r * .9, r * .25, .3, 6); el('circle', { cx: x, cy: y, r, fill: rad('tm' + x, [[0, '#ff6b5b'], [.7, '#e5332a'], [1, '#a81d16']], .38, .35, .7) }); el('ellipse', { cx: x - r * .35, cy: y - r * .4, rx: r * .22, ry: r * .12, fill: '#fff', opacity: .55 }); for (let k = 0; k < 5; k++) el('ellipse', { cx: x, cy: y - r + 6, rx: 4, ry: 12, fill: '#2e7d32', transform: `rotate(${k * 72} ${x} ${y - r + 6})` }); }
function apple(x, y, r) { shadow(x + 5, y + r * .8, r * .9, r * .25, .3, 6); el('path', { d: `M${x} ${y - r * .7} C ${x + r * 1.3} ${y - r * 1.3}, ${x + r * 1.2} ${y + r}, ${x} ${y + r * .9} C ${x - r * 1.2} ${y + r}, ${x - r * 1.3} ${y - r * 1.3}, ${x} ${y - r * .7}Z`, fill: rad('ap' + x, [[0, '#ff8a65'], [.6, '#d32f2f'], [1, '#8e1b1b']], .35, .35, .7) }); el('path', { d: `M${x} ${y - r * .7} q 2 -18 8 -24`, stroke: '#5d3a1a', 'stroke-width': 4, fill: 'none' }); el('ellipse', { cx: x + 14, cy: y - r - 12, rx: 13, ry: 6, fill: '#43a047', transform: `rotate(-30 ${x + 14} ${y - r - 12})` }); }
function egg(x, y) { shadow(x + 4, y + 26, 22, 6, .25, 4); el('ellipse', { cx: x, cy: y, rx: 24, ry: 31, fill: rad('eg' + x, [[0, '#fffaf0'], [1, '#e8d6b8']], .4, .35, .7) }); }
function lemon(x, y) { shadow(x + 4, y + 24, 34, 8, .25, 5); el('ellipse', { cx: x, cy: y, rx: 40, ry: 30, fill: rad('lm' + x, [[0, '#fff59d'], [.7, '#fdd835'], [1, '#e0b000']], .4, .35, .7) }); }
function broccoli(x, y) { shadow(x, y + 60, 50, 10, .3, 6); el('path', { d: `M${x - 14} ${y + 60} L ${x - 10} ${y} L ${x + 10} ${y} L ${x + 14} ${y + 60}Z`, fill: '#9ccc65' }); for (let i = 0; i < 14; i++) el('circle', { cx: x + R(-45, 45), cy: y - R(0, 45), r: R(16, 24), fill: rnd() < .5 ? '#2e7d32' : '#388e3c' }); }
broccoli(320, 600);
tomato(445, 650, 44); tomato(520, 690, 38);
apple(1000, 640, 46); lemon(1110, 690); lemon(1180, 660);
egg(1270, 690); egg(1320, 700);
// banana bunch
const ban = g({ transform: 'translate(250 700) rotate(-10)' });
shadow(80, 30, 120, 14, .3, 8, ban);
[0, 16, 32].forEach((o, i) => el('path', { d: `M0 ${o - 20} Q 90 ${o + 40} 190 ${o - 40} Q 100 ${o + 20} 0 ${o - 34}Z`, fill: lin('bn' + i, [[0, '#ffe36b'], [1, '#f2c21b']]), stroke: '#c79a12', 'stroke-width': 1.5 }, ban));
el('rect', { x: -14, y: -40, width: 16, height: 40, rx: 4, fill: '#7a5a1a' }, ban);
// soft light
el('rect', { width: W, height: H, fill: rad('lt', [[0, '#fff', .25], [1, '#fff', 0]], .5, .35, .6) });
