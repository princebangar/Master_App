// Food tab: top-down biryani spread on a dark wooden table, warm light from above
el('rect', { width: W, height: H, fill: rad('bg', [[0, '#5a3520'], [.55, '#2b170c'], [1, '#110904']], .5, .5, .75) });
// wood planks
for (let x = -40; x < W; x += 180) {
  el('rect', { x, y: 0, width: 176, height: H, fill: '#000', opacity: R(.04, .12) });
  for (let i = 0; i < 9; i++) el('path', { d: `M${x + R(10, 170)} 0 C ${x + R(0, 180)} 300, ${x + R(0, 180)} 600, ${x + R(10, 170)} 900`, stroke: '#7a4a2a', 'stroke-width': R(.6, 2), fill: 'none', opacity: R(.08, .22) });
}
el('rect', { width: W, height: H, fill: rad('warm', [[0, '#ffb35c', .28], [.5, '#ff8a2a', .08], [1, '#000', 0]], .5, .48, .5) });

// a banana leaf under the main bowl
const leaf = g({ transform: 'translate(720 455) rotate(-18)' });
shadow(0, 20, 470, 210, .5, 25, leaf);
el('path', { d: 'M-480 0 C -300 -230, 300 -250, 480 0 C 300 230, -300 240, -480 0Z', fill: lin('leaf', [[0, '#2f7d32'], [.5, '#4caf50'], [1, '#1f5e24']], 0, 0, 1, 1) }, leaf);
el('path', { d: 'M-470 0 L470 0', stroke: '#a5d6a7', 'stroke-width': 4, opacity: .6 }, leaf);
for (let i = -420; i < 440; i += 38) { el('path', { d: `M${i} 0 Q ${i + 40} -90 ${i + 90} -170`, stroke: '#1b5e20', 'stroke-width': 1.5, fill: 'none', opacity: .35 }, leaf); el('path', { d: `M${i} 0 Q ${i + 40} 90 ${i + 90} 170`, stroke: '#1b5e20', 'stroke-width': 1.5, fill: 'none', opacity: .35 }, leaf); }

// main copper handi with biryani
function bowl(cx, cy, r, inner, rimA = '#e09550', rimB = '#7a3b12') {
  const b = g({ transform: `translate(${cx} ${cy})` });
  shadow(14, 26, r * 1.02, r * .95, .6, 22, b);
  el('circle', { r, fill: lin('rim' + cx, [[0, rimA], [.5, '#b5642a'], [1, rimB]], 0, 0, 1, 1) }, b);
  el('circle', { r: r * .93, fill: 'none', stroke: '#ffd2a1', 'stroke-width': 3, opacity: .55 }, b);
  el('circle', { r: r * .88, fill: inner }, b);
  return b;
}
const main = bowl(720, 450, 235, rad('rice', [[0, '#fff3d6'], [.6, '#f5dfa8'], [1, '#d9b26a']]));
// saffron patches
for (let i = 0; i < 9; i++) el('circle', { cx: R(-140, 140), cy: R(-140, 140), r: R(40, 85), fill: '#f2a53a', opacity: .45, filter: blur('sp' + i, 18) }, main);
// rice grains
for (let i = 0; i < 1700; i++) {
  const a = R(0, Math.PI * 2), d = Math.sqrt(rnd()) * 200, x = Math.cos(a) * d, y = Math.sin(a) * d;
  const c = rnd() < .28 ? '#f0a02d' : rnd() < .5 ? '#fffaf0' : '#f7e7c2';
  el('ellipse', { cx: x, cy: y, rx: R(5, 7.5), ry: R(1.8, 2.6), fill: c, transform: `rotate(${R(0, 180)} ${x} ${y})`, stroke: '#c9a061', 'stroke-width': .3 }, main);
}
// chicken pieces
[[-70, -40], [60, 50], [20, -95], [-40, 80], [105, -30]].forEach(([x, y], i) => {
  el('ellipse', { cx: x + 4, cy: y + 6, rx: 40, ry: 30, fill: '#000', opacity: .25, filter: blur('cs' + i, 5) }, main);
  el('ellipse', { cx: x, cy: y, rx: 40, ry: 29, fill: rad('ck' + i, [[0, '#d9772e'], [.7, '#9c4416'], [1, '#6b2a0b']], .4, .35, .7), transform: `rotate(${R(-40, 40)} ${x} ${y})` }, main);
  el('ellipse', { cx: x - 10, cy: y - 9, rx: 14, ry: 6, fill: '#ffd09a', opacity: .45 }, main);
});
// boiled egg halves
[[-110, 30], [90, 110]].forEach(([x, y]) => { el('ellipse', { cx: x, cy: y, rx: 30, ry: 22, fill: '#fffdf6', stroke: '#e8dcc0' }, main); el('circle', { cx: x, cy: y, r: 11, fill: rad('yk' + x, [[0, '#ffe066'], [1, '#f4a81d']]) }, main); });
// fried onions + mint
for (let i = 0; i < 70; i++) { const x = R(-180, 180), y = R(-180, 180); if (x * x + y * y > 190 * 190) continue; el('path', { d: `M${x} ${y} q ${R(-10, 10)} ${R(-12, 12)} ${R(8, 16)} ${R(-4, 4)}`, stroke: '#7a3a12', 'stroke-width': R(2, 3.5), fill: 'none', 'stroke-linecap': 'round' }, main); }
for (let i = 0; i < 26; i++) { const x = R(-170, 170), y = R(-170, 170); if (x * x + y * y > 180 * 180) continue; el('ellipse', { cx: x, cy: y, rx: 9, ry: 5, fill: rnd() < .5 ? '#2e8b3a' : '#43a047', transform: `rotate(${R(0, 180)} ${x} ${y})` }, main); }

// raita bowl (left top)
const raita = bowl(330, 290, 112, rad('ra', [[0, '#ffffff'], [1, '#e9e6dc']]), '#f4f4f4', '#9e9e9e');
for (let i = 0; i < 40; i++) { const a = R(0, 6.28), d = R(0, 85); el('rect', { x: Math.cos(a) * d, y: Math.sin(a) * d, width: R(5, 9), height: R(4, 7), fill: rnd() < .6 ? '#7cb342' : '#c5e1a5', transform: `rotate(${R(0, 90)})`, rx: 1 }, raita); }
for (let i = 0; i < 8; i++) { const a = R(0, 6.28), d = R(0, 70); el('circle', { cx: Math.cos(a) * d, cy: Math.sin(a) * d, r: 2.5, fill: '#b71c1c' }, raita); }

// curry bowl (right bottom)
const curry = bowl(1105, 600, 125, rad('cu', [[0, '#e8642a'], [.7, '#c0391a'], [1, '#8e2410']]), '#3d3d3d', '#111');
el('path', { d: 'M-60 -10 C -20 -50, 40 -40, 60 0 C 30 30, -30 40, -50 10', stroke: '#fff3e0', 'stroke-width': 7, fill: 'none', opacity: .85 }, curry);
for (let i = 0; i < 6; i++) el('ellipse', { cx: R(-70, 70), cy: R(-70, 70), rx: 22, ry: 16, fill: '#f6efe0', stroke: '#d9c9a8' }, curry);
for (let i = 0; i < 14; i++) el('ellipse', { cx: R(-80, 80), cy: R(-80, 80), rx: 7, ry: 4, fill: '#2e7d32', transform: `rotate(${R(0, 180)})` }, curry);

// dal bowl (right top)
const dal = bowl(1120, 250, 95, rad('da', [[0, '#ffcc4d'], [1, '#e09a14']]), '#3d3d3d', '#111');
for (let i = 0; i < 18; i++) el('circle', { cx: R(-60, 60), cy: R(-60, 60), r: R(2, 4), fill: '#7a3e00' }, dal);
el('path', { d: 'M-40 -20 q 40 -20 70 10', stroke: '#fff2c2', 'stroke-width': 6, fill: 'none', opacity: .7 }, dal);

// naan (left bottom)
const naan = g({ transform: 'translate(330 650) rotate(-12)' });
shadow(10, 18, 165, 95, .55, 16, naan);
el('path', { d: 'M-170 0 C -150 -95, 120 -110, 170 -10 C 160 80, -110 110, -170 0Z', fill: rad('na', [[0, '#f7d58f'], [.7, '#e2a957'], [1, '#b8742e']], .45, .4, .7) }, naan);
for (let i = 0; i < 26; i++) el('ellipse', { cx: R(-130, 130), cy: R(-60, 60), rx: R(6, 16), ry: R(4, 9), fill: '#8a4b16', opacity: R(.35, .75) }, naan);
for (let i = 0; i < 30; i++) el('circle', { cx: R(-130, 130), cy: R(-60, 60), r: 1.6, fill: '#2b1a0a' }, naan);

// lemons, chillies, onion rings
const side = g({ transform: 'translate(1130 800)' });
[[-80, 0], [0, 15]].forEach(([x, y], i) => { shadow(x + 5, y + 10, 38, 28, .5, 8, side); el('path', { d: `M${x - 40} ${y} A 40 40 0 0 1 ${x + 40} ${y} Z`, fill: '#fdd835', transform: `rotate(${i ? 20 : -15} ${x} ${y})` }, side); el('path', { d: `M${x - 32} ${y} A 32 32 0 0 1 ${x + 32} ${y} Z`, fill: '#fff59d', transform: `rotate(${i ? 20 : -15} ${x} ${y})` }, side); });
[[100, -40, 30], [140, 0, -10]].forEach(([x, y, r]) => el('path', { d: `M${x} ${y} q 60 -10 95 25 q -50 -5 -95 -15Z`, fill: '#2e7d32', transform: `rotate(${r} ${x} ${y})` }, side));
[[560, 820], [610, 850]].forEach(([x, y]) => { el('ellipse', { cx: x, cy: y, rx: 40, ry: 26, fill: 'none', stroke: '#b05aa8', 'stroke-width': 9, opacity: .9 }); el('ellipse', { cx: x, cy: y, rx: 40, ry: 26, fill: 'none', stroke: '#f3d6f0', 'stroke-width': 3 }); });
// coriander leaves scattered
for (let i = 0; i < 30; i++) { const x = R(100, 1340), y = R(80, 860); if (Math.hypot(x - 720, y - 450) < 270) continue; el('path', { d: `M${x} ${y} c 6 -10 16 -8 16 2 c 8 2 6 14 -4 14 c -2 8 -14 6 -12 -4 c -8 -2 -6 -12 0 -12Z`, fill: rnd() < .5 ? '#388e3c' : '#2e7d32', opacity: .9, transform: `rotate(${R(0, 360)} ${x} ${y})` }); }
// steam
const steam = g({ filter: blur('st', 9), opacity: .35 });
[680, 730, 780].forEach((x, i) => el('path', { d: `M${x} 360 C ${x - 30} 300, ${x + 30} 250, ${x} 190 C ${x - 25} 150, ${x + 20} 110, ${x} 80`, stroke: '#fff', 'stroke-width': 14 - i * 2, fill: 'none', 'stroke-linecap': 'round' }, steam));
// vignette
el('rect', { width: W, height: H, fill: rad('vg', [[.55, '#000', 0], [1, '#000', .55]], .5, .5, .75) });
