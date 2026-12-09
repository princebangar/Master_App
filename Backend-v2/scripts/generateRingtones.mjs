import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Dev tool: synthesizes clean, minimal, professional alert rings (the style of ride / food apps: a short motif, clear tones, space), no dependencies.
 * 16-bit mono WAV, 44.1 kHz.   node scripts/generateRingtones.mjs   ->  Backend-v2/ringtones/*.wav
 * Each file is an 8-second loop that ends in silence, so the apps' looping player repeats it cleanly.
 */
const SR = 44100;
const TAU = Math.PI * 2;
const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(here, '../ringtones');
fs.mkdirSync(outDir, { recursive: true });

const hz = (n) => 440 * 2 ** ((n - 69) / 12);
const add = (buf, tmp, start, vol) => { const s0 = Math.floor(start * SR); for (let i = 0; i < tmp.length && s0 + i < buf.length; i++) buf[s0 + i] += tmp[i] * vol; };
const lp = (x, a) => { let y = 0; for (let i = 0; i < x.length; i++) { y += a * (x[i] - y); x[i] = y; } return x; };

// ---------- voices ----------
// Glass / marimba-like tone: pure fundamental, a quick octave, a faint inharmonic partial for the "glassy" ring.
const glass = (buf, start, note, len, vol, { decay = 2.4, shine = 1 } = {}) => {
    const f = hz(note), n = Math.floor(len * SR), tmp = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const t = i / SR;
        const a = Math.min(1, t / 0.004);
        tmp[i] = a * (Math.exp(-decay * t) * Math.sin(TAU * f * t)
            + 0.28 * shine * Math.exp(-decay * 2.2 * t) * Math.sin(TAU * f * 2 * t)
            + 0.09 * shine * Math.exp(-decay * 3.5 * t) * Math.sin(TAU * f * 2.76 * t)
            + 0.05 * shine * Math.exp(-decay * 5 * t) * Math.sin(TAU * f * 5.4 * t));
    }
    add(buf, tmp, start, vol);
};
// Soft electric-piano note: FM with a slow-fading modulator.
const keys = (buf, start, note, len, vol, { decay = 1.8, index = 1.3 } = {}) => {
    const f = hz(note), n = Math.floor(len * SR), tmp = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const t = i / SR;
        const env = Math.min(1, t / 0.005) * Math.exp(-decay * t);
        tmp[i] = env * Math.sin(TAU * f * t + index * Math.exp(-decay * 2.5 * t) * Math.sin(TAU * f * t)) + 0.08 * Math.exp(-14 * t) * Math.sin(TAU * f * 6 * t);
    }
    add(buf, tmp, start, vol);
};
// Warm pad: detuned sines with a slow swell in and out.
const pad = (buf, start, note, len, vol) => {
    const f = hz(note), n = Math.floor(len * SR), tmp = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const t = i / SR;
        const env = Math.sin(Math.PI * Math.min(1, t / len)) ** 1.6;
        tmp[i] = env * (Math.sin(TAU * f * 0.997 * t) + Math.sin(TAU * f * 1.003 * t) + 0.35 * Math.sin(TAU * f * 2.001 * t)) / 2.35;
    }
    add(buf, tmp, start, vol);
};
const sub = (buf, start, note, len, vol) => {
    const f = hz(note), n = Math.floor(len * SR), tmp = new Float32Array(n);
    for (let i = 0; i < n; i++) { const t = i / SR; tmp[i] = Math.sin(TAU * f * t) * Math.min(1, t / 0.01) * Math.exp(-2.2 * t); }
    add(buf, tmp, start, vol);
};
// Short synth pluck: saw through a low-pass whose brightness falls fast.
const pluck = (buf, start, note, len, vol) => {
    const f = hz(note), n = Math.floor(len * SR), tmp = new Float32Array(n);
    let ph = 0, ph2 = 0.3, y = 0;
    for (let i = 0; i < n; i++) {
        const t = i / SR;
        ph = (ph + f / SR) % 1; ph2 = (ph2 + (f * 1.004) / SR) % 1;
        const a = 0.03 + 0.4 * Math.exp(-14 * t);
        y += a * (((2 * ph - 1) + (2 * ph2 - 1)) / 2 - y);
        tmp[i] = y * Math.exp(-5 * t) * Math.min(1, t / 0.002);
    }
    add(buf, tmp, start, vol);
};
const tick = (buf, start, vol) => {
    const n = Math.floor(0.03 * SR), tmp = new Float32Array(n);
    for (let i = 0; i < n; i++) { const t = i / SR; tmp[i] = Math.sin(TAU * 1800 * t) * Math.exp(-160 * t); }
    add(buf, tmp, start, vol);
};

// ---------- space ----------
const echo = (buf, secs, fb, mix) => {
    const d = Math.floor(secs * SR), out = new Float32Array(buf.length);
    // feedback delay: each repeat is quieter
    const wet = new Float32Array(buf.length);
    for (let i = d; i < buf.length; i++) wet[i] = buf[i - d] * 1 + wet[i - d] * fb;
    for (let i = 0; i < buf.length; i++) out[i] = buf[i] + mix * wet[i];
    return out;
};
// Schroeder reverb: parallel combs into series all-passes, a smooth natural room.
const room = (buf, mix = 0.28) => {
    const comb = (x, d, g) => { const o = new Float32Array(x.length); for (let i = 0; i < x.length; i++) o[i] = x[i] + (i >= d ? g * o[i - d] : 0); return o; };
    const allpass = (x, d, g) => { const o = new Float32Array(x.length); for (let i = 0; i < x.length; i++) o[i] = -g * x[i] + (i >= d ? x[i - d] + g * o[i - d] : 0); return o; };
    const sum = new Float32Array(buf.length);
    for (const [d, g] of [[1557, 0.82], [1617, 0.81], [1491, 0.8], [1422, 0.79], [1277, 0.78], [1356, 0.8]]) {
        const c = lp(comb(buf, d, g), 0.45);
        for (let i = 0; i < sum.length; i++) sum[i] += c[i] / 6;
    }
    let w = sum;
    for (const [d, g] of [[225, 0.5], [556, 0.5], [441, 0.5]]) w = allpass(w, d, g);
    const out = new Float32Array(buf.length);
    for (let i = 0; i < out.length; i++) out[i] = buf[i] + mix * w[i] * 2.2;
    return out;
};

const finish = (buf, name) => {
    let peak = 0;
    for (const v of buf) peak = Math.max(peak, Math.abs(v));
    const gain = 0.85 / (peak || 1);
    const fade = Math.floor(0.4 * SR);
    const pcm = Buffer.alloc(44 + buf.length * 2);
    pcm.write('RIFF', 0); pcm.writeUInt32LE(36 + buf.length * 2, 4); pcm.write('WAVE', 8);
    pcm.write('fmt ', 12); pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22);
    pcm.writeUInt32LE(SR, 24); pcm.writeUInt32LE(SR * 2, 28); pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34);
    pcm.write('data', 36); pcm.writeUInt32LE(buf.length * 2, 40);
    for (let i = 0; i < buf.length; i++) {
        const edge = Math.min(1, (buf.length - i) / fade, i / 64);
        const v = Math.tanh(buf[i] * gain * 1.15) * edge;
        pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), 44 + i * 2);
    }
    fs.writeFileSync(path.join(outDir, name), pcm);
    console.log('wrote', name, (buf.length / SR).toFixed(1) + 's', (pcm.length / 1024).toFixed(0) + ' KB');
};
const mk = (secs) => new Float32Array(Math.floor(secs * SR));
const N = { C4: 60, D4: 62, E4: 64, G4: 67, A4: 69, B4: 71, C5: 72, D5: 74, E5: 76, G5: 79, A5: 81, B5: 83, C6: 84, D6: 86, E6: 88, G6: 91, A6: 93 };

// 1. ORDER CHIME: a clean rising four-note motif that resolves, then answers softly. Warm pad and a low note underneath. New orders.
{
    const b = mk(8);
    for (let r = 0; r < 2; r++) {
        const t = r * 4;
        [[0, N.G5], [0.16, N.C6], [0.32, N.E6], [0.5, N.G6]].forEach(([o, n], i) => glass(b, t + o, n, 2.4, 0.55 + i * 0.05, { decay: 2.6 }));
        glass(b, t + 1.1, N.E6, 2.2, 0.32, { decay: 3 });
        glass(b, t + 1.6, N.D6, 2.2, 0.28, { decay: 3 });
        pad(b, t, N.C4, 3.8, 0.12); pad(b, t, N.G4, 3.8, 0.1); pad(b, t, N.E5, 3.8, 0.08);
        sub(b, t, 36, 2, 0.35);
    }
    finish(room(echo(b, 0.375, 0.38, 0.35), 0.3), 'order-chime-pro.wav');
}

// 2. SOFT PIANO: a calm electric-piano figure over two warm chords. A quiet but clear new-order tone.
{
    const b = mk(8);
    const A = [[53, 57, 60, 64], [55, 59, 62, 65]]; // Fmaj7 then G7sus-ish
    [0, 4].forEach((t, k) => {
        A[k].forEach((n, i) => keys(b, t + i * 0.012, n, 3.8, 0.2, { decay: 1.3 }));
        [[0.0, 81], [0.5, 84], [1.0, 88], [1.75, 86], [2.25, 84]].forEach(([o, n], i) => keys(b, t + o, n + (k ? 2 : 0), 2.4, 0.34 - i * 0.02, { decay: 2.2, index: 1.6 }));
        pad(b, t, A[k][1] + 12, 3.9, 0.1);
        sub(b, t, A[k][0] - 12, 2.4, 0.3);
    });
    finish(room(echo(b, 0.45, 0.3, 0.25), 0.34), 'soft-piano-pro.wav');
}

// 3. RIDE PING: sonar-style rising two-ping pairs, steady and urgent without being harsh, over a low pulse and a lifting pad. Ride requests.
{
    const b = mk(8);
    for (let r = 0; r < 8; r++) {
        const t = r * 1;
        glass(b, t, N.A5, 1.2, 0.5, { decay: 4.5, shine: 0.6 });
        glass(b, t + 0.2, N.E6, 1.4, 0.55, { decay: 4, shine: 0.6 });
        if (r % 2 === 1) glass(b, t + 0.45, N.A6, 1.2, 0.35, { decay: 5, shine: 0.5 });
        sub(b, t, 33, 0.6, 0.38);
    }
    [57, 64, 69].forEach((n, i) => pad(b, 0, n, 8, 0.11 - i * 0.015));
    finish(room(echo(b, 0.25, 0.4, 0.3), 0.24), 'ride-ping-pro.wav');
}

// 4. DISPATCH PULSE: a modern steady pluck arpeggio with a soft tick and a sub, like a tech-app notification. Delivery requests.
{
    const b = mk(8);
    const bpm = 112, step = 60 / bpm / 4;
    const chords = [[57, 64, 67, 71], [53, 60, 64, 69], [48, 55, 60, 64], [55, 62, 67, 71]]; // Am9 Fmaj7 C G
    const pattern = [0, 1, 2, 3, 2, 1, 2, 3, 0, 1, 2, 3, 3, 2, 1, 2];
    for (let bar = 0; bar < 4; bar++) {
        const t0 = bar * step * 16, ch = chords[bar];
        for (let s = 0; s < 16; s++) {
            const t = t0 + s * step;
            pluck(b, t, ch[pattern[s]] + (s >= 8 ? 12 : 0) , 0.5, 0.42);
            if (s % 4 === 0) tick(b, t, 0.2);
        }
        sub(b, t0, ch[0] - 24, step * 8, 0.4); sub(b, t0 + step * 8, ch[0] - 24, step * 8, 0.3);
        glass(b, t0 + step * 12, ch[3] + 24, 1.6, 0.18, { decay: 3 });
    }
    // second pass an octave brighter would tire the ear; instead the pad lifts
    [57, 64, 71].forEach((n, i) => pad(b, 0, n, 7.6, 0.1 - i * 0.012));
    finish(room(echo(b, 60 / bpm * 0.75, 0.35, 0.28), 0.22), 'dispatch-pulse-pro.wav');
}

console.log('Done ->', outDir);
