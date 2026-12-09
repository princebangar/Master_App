import { createClient } from 'redis';
const r = createClient({ url: 'redis://127.0.0.1:6379' }); await r.connect();
for (const x of await r.keys('rl:*')) await r.del(x);
await r.quit();
