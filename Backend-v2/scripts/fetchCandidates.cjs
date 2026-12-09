// Dev helper: finds candidate photos on Wikimedia Commons for each key in seedData/<dir>/queries.json and
// builds one contact sheet per batch so a person can pick the right picture. node scripts/fetchCandidates.cjs <dir> [keyPrefixOrKey ...]
const fs = require('fs'); const path = require('path'); const sharp = require('sharp');
const dir = path.resolve(__dirname, 'seedData', process.argv[2]); const only = process.argv.slice(3);
const out = process.env.CAND_OUT; fs.mkdirSync(out, { recursive: true });
const queries = JSON.parse(fs.readFileSync(path.join(dir, 'queries.json'), 'utf8'));
const UA = { 'User-Agent': 'SuperAppSeed/1.0 (dev seed; contact: dev@example.com)' };
const api = async (q) => {
  const u = 'https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=' + encodeURIComponent('filetype:bitmap ' + q) + '&gsrnamespace=6&gsrlimit=12&prop=imageinfo&iiprop=url|size|mime|extmetadata&iiurlwidth=500&format=json';
  const r = await (await fetch(u, { headers: UA })).json();
  return Object.values(r.query?.pages || {}).sort((a, b) => a.index - b.index).map((p) => ({ title: p.title, ...p.imageinfo?.[0] })).filter((x) => x.thumburl && /jpe?g|png|webp/.test(x.mime || '') && x.width >= 700 && x.height >= 500);
};
(async () => {
  const keys = Object.keys(queries).filter((k) => !only.length || only.some((o) => k === o || k.startsWith(o)));
  const meta = {};
  for (const k of keys) {
    const seen = new Set(); const cands = [];
    for (const q of queries[k]) for (const c of await api(q)) if (!seen.has(c.title)) { seen.add(c.title); cands.push(c); }
    const top = cands.slice(0, 8);
    const tiles = [];
    for (const [i, c] of top.entries()) {
      try { const b = Buffer.from(await (await fetch(c.thumburl, { headers: UA })).arrayBuffer()); tiles.push({ i, buf: await sharp(b).resize(240, 180, { fit: 'cover' }).jpeg().toBuffer() }); } catch { }
    }
    meta[k] = top.map((c) => ({ title: c.title, url: c.url, thumb: c.thumburl, lic: c.extmetadata?.LicenseShortName?.value, artist: (c.extmetadata?.Artist?.value || '').replace(/<[^>]+>/g, '').slice(0, 80) }));
    const comps = tiles.map((t) => ({ input: t.buf, left: (t.i % 4) * 244, top: Math.floor(t.i / 4) * 184 }));
    const labels = tiles.map((t) => ({ input: Buffer.from(`<svg width="36" height="30"><rect width="36" height="30" fill="#000"/><text x="18" y="22" font-size="22" font-family="Arial" fill="#fff" text-anchor="middle">${t.i}</text></svg>`), left: (t.i % 4) * 244, top: Math.floor(t.i / 4) * 184 }));
    await sharp({ create: { width: 976, height: 368, channels: 3, background: '#fff' } }).composite([...comps, ...labels]).jpeg({ quality: 70 }).toFile(path.join(out, k + '.jpg'));
    console.log(k, top.length);
  }
  const mp = path.join(out, 'meta.json'); const old = fs.existsSync(mp) ? JSON.parse(fs.readFileSync(mp, 'utf8')) : {};
  fs.writeFileSync(mp, JSON.stringify({ ...old, ...meta }, null, 1));
})();
