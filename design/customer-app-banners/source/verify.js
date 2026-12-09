// Verify OTP: a phone with the code boxes, a shield with a tick and the code message, on a deep navy background with an orange glow
el('rect', { width: W, height: H, fill: lin('bg', [[0, '#0e1430'], [1, '#1f2a5c']], 0, 0, 1, 1) });
el('circle', { cx: 720, cy: 470, r: 380, fill: '#f5731f', opacity: .32, filter: blur('gl', 70) });
el('circle', { cx: 300, cy: 200, r: 200, fill: '#3b5bdb', opacity: .25, filter: blur('gl2', 60) });
[180, 260, 340, 420].forEach((r, i) => el('circle', { cx: 720, cy: 460, r, fill: 'none', stroke: '#fff', 'stroke-width': 1.5, opacity: .1 - i * .02 }));
for (let i = 0; i < 70; i++) el('circle', { cx: R(0, W), cy: R(0, H), r: R(.8, 2.4), fill: '#fff', opacity: R(.15, .6) });
function sparkle(x, y, s, c = '#ffd29a') { el('path', { d: `M${x} ${y - s} Q ${x} ${y} ${x + s} ${y} Q ${x} ${y} ${x} ${y + s} Q ${x} ${y} ${x - s} ${y} Q ${x} ${y} ${x} ${y - s}Z`, fill: c }); }
sparkle(470, 250, 16); sparkle(1010, 690, 12); sparkle(1050, 230, 10, '#fff'); sparkle(420, 640, 9, '#fff');

// phone
const p = g({ transform: 'translate(720 470)' });
shadow(0, 40, 160, 290, .5, 30, p);
el('rect', { x: -160, y: -310, width: 320, height: 620, rx: 44, fill: '#05070f' }, p);
el('rect', { x: -146, y: -296, width: 292, height: 592, rx: 34, fill: lin('scr', [[0, '#ffffff'], [1, '#f1f3f8']]) }, p);
el('rect', { x: -38, y: -288, width: 76, height: 18, rx: 9, fill: '#05070f' }, p);
el('rect', { x: -95, y: -40, width: 190, height: 14, rx: 7, fill: '#2b2f38', opacity: .85 }, p);
el('rect', { x: -70, y: -14, width: 140, height: 10, rx: 5, fill: '#9aa0aa' }, p);
// four code boxes, three filled
['4', '8', '2', ''].forEach((d, i) => { const x = -118 + i * 62; el('rect', { x, y: 24, width: 50, height: 62, rx: 12, fill: '#fff', stroke: d ? '#f5731f' : '#d5d9e0', 'stroke-width': d ? 3 : 2 }, p); if (d) el('text', { x: x + 25, y: 68, 'font-family': 'Arial', 'font-weight': 700, 'font-size': 30, fill: '#1c1f26', 'text-anchor': 'middle' }, p).textContent = d; else el('rect', { x: x + 23, y: 40, width: 3, height: 30, fill: '#f5731f' }, p); });
el('rect', { x: -118, y: 140, width: 236, height: 50, rx: 25, fill: lin('btn', [[0, '#ff8a3d'], [1, '#f5731f']], 0, 0, 1, 0) }, p);
el('rect', { x: -40, y: 160, width: 80, height: 10, rx: 5, fill: '#fff', opacity: .9 }, p);
el('rect', { x: -60, y: 215, width: 120, height: 9, rx: 4, fill: '#c3c8d1' }, p);
// shield on the phone's top
const sh = g({ transform: 'translate(720 270)' });
el('circle', { r: 110, fill: '#f5731f', opacity: .25, filter: blur('sg', 20) }, sh);
el('path', { d: 'M0 -82 L 68 -56 L 68 4 Q 68 60 0 92 Q -68 60 -68 4 L -68 -56 Z', fill: lin('shf', [[0, '#ffa463'], [1, '#e2560c']]) }, sh);
el('path', { d: 'M0 -66 L 54 -45 L 54 4 Q 54 48 0 74 Z', fill: '#fff', opacity: .14 }, sh);
el('path', { d: 'M-28 2 L -6 24 L 32 -18', stroke: '#fff', 'stroke-width': 14, fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, sh);
// message bubble
const m = g({ transform: 'translate(1030 420) rotate(4)' });
shadow(0, 60, 130, 12, .4, 12, m);
el('rect', { x: -150, y: -52, width: 300, height: 104, rx: 22, fill: '#fff' }, m);
el('path', { d: 'M-120 50 L -150 82 L -90 50Z', fill: '#fff' }, m);
el('circle', { cx: -102, cy: 0, r: 26, fill: '#fff1e4' }, m);
el('path', { d: 'M-114 -8 h 24 v 18 h -24 z M-114 -8 l 12 10 l 12 -10', stroke: '#f5731f', 'stroke-width': 3.5, fill: 'none', 'stroke-linejoin': 'round' }, m);
el('rect', { x: -62, y: -22, width: 120, height: 11, rx: 5, fill: '#2b2f38', opacity: .8 }, m);
[0, 1, 2, 3].forEach(i => el('circle', { cx: -54 + i * 26, cy: 18, r: 8, fill: '#f5731f' }, m));
// padlock (left)
const lk = g({ transform: 'translate(410 470) rotate(-8)' });
shadow(0, 72, 60, 10, .35, 10, lk);
el('path', { d: 'M-34 -10 L -34 -40 Q -34 -78 0 -78 Q 34 -78 34 -40 L 34 -10', stroke: '#c6cddb', 'stroke-width': 14, fill: 'none' }, lk);
el('rect', { x: -60, y: -14, width: 120, height: 92, rx: 18, fill: lin('lkb', [[0, '#5c7cfa'], [1, '#364fc7']]) }, lk);
el('rect', { x: -5, y: 22, width: 10, height: 26, rx: 4, fill: '#e7ecff' }, lk);
el('circle', { cx: 0, cy: 22, r: 12, fill: '#e7ecff' }, lk);
