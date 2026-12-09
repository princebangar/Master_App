// Dev helper: downloads the chosen Commons photos (picks.json: key -> candidate index, or an array of indexes for key-1, key-2 ...)
// as 1000px WebP into seedData/<dir>/images and writes credits.json (author + licence + source page) next to them.
const fs = require('fs'); const path = require('path'); const sharp = require('sharp');
const [dirName, candDir] = process.argv.slice(2);
const dir = path.resolve(__dirname, 'seedData', dirName); const img = path.join(dir, 'images'); fs.mkdirSync(img, { recursive: true });
const meta = JSON.parse(fs.readFileSync(path.join(candDir, 'meta.json'), 'utf8')); const picks = JSON.parse(fs.readFileSync(path.join(candDir, 'picks.json'), 'utf8'));
const UA = { 'User-Agent': 'SuperAppSeed/1.0 (dev seed; contact: dev@example.com)' };
const creditsPath = path.join(dir, 'credits.json'); const credits = fs.existsSync(creditsPath) ? JSON.parse(fs.readFileSync(creditsPath, 'utf8')) : {};
(async () => {
  for (const [key, v] of Object.entries(picks)) {
    const list = Array.isArray(v) ? v : [v];
    for (const [n, idx] of list.entries()) {
      const name = Array.isArray(v) ? `${key}-${n + 1}` : key; const out = path.join(img, name + '.webp');
      const c = meta[key]?.[idx]; if (!c) { console.log('MISSING', key, idx); continue; }
      const file = c.title.replace(/^File:/, '');
      credits[name] = { source: 'https://commons.wikimedia.org/wiki/' + encodeURIComponent(c.title.replace(/ /g, '_')), author: c.artist, licence: c.lic };
      fs.writeFileSync(creditsPath, JSON.stringify(credits, null, 1));
      if (fs.existsSync(out)) continue;
      let buf;
      for (let t = 0; t < 4 && !buf; t++) {
        const r = await fetch(c.thumb.replace('/500px-', '/960px-'), { headers: UA, signal: AbortSignal.timeout(60000) }).catch(() => ({ ok: false }));
        if (r.ok) buf = Buffer.from(await r.arrayBuffer()); else await new Promise((s) => setTimeout(s, 15000 * (t + 1)));
      }
      if (!buf) { console.log('FAILED', name); continue; }
      await sharp(buf).rotate().resize({ width: 1000, withoutEnlargement: true }).webp({ quality: 82 }).toFile(out);
      console.log('ok', name, c.lic);
      await new Promise((s) => setTimeout(s, 2500));
    }
  }
  fs.writeFileSync(creditsPath, JSON.stringify(credits, null, 1));
})();
