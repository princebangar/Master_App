import sharp from 'sharp'; import fs from 'node:fs';
const dir = process.argv[2];
const files = fs.readdirSync(dir).map(f => ({ f, t: parseInt(f) })).sort((a, b) => a.t - b.t);
const rows = [];
for (const { f, t } of files) {
  const { data, info } = await sharp(`${dir}/${f}`).extract({ left: 0, top: 120, width: 720, height: 260 }).raw().toBuffer({ resolveWithObject: true });
  let s = 0; for (let i = 0; i < data.length; i += info.channels) s += (data[i] + data[i + 1] + data[i + 2]) / 3;
  rows.push({ t, b: Math.round(s / (data.length / info.channels)) });
}
console.log(rows.map(r => `${r.t}:${r.b}`).join('  '));
// home visible = first frame after which the hero band stays darker than 175 (Home hero is a dark photo; the splash is white)
let hv = null;
for (let i = 0; i < rows.length; i++) { if (rows.slice(i).every(r => r.b < 175)) { hv = rows[i].t; break; } }
console.log('HOME_VISIBLE_MS', hv);
