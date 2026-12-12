// The whole panel beside its server, through everything that moves the place: what is heard from the speakers (a
// loopback, when DEVICE names one) against where the server says the track is. The track's pitch tells the place.
import { spawn } from 'node:child_process'; import fs from 'node:fs';
import * as pw from 'playwright';
const BASE = process.env.BASE; const TOKEN = fs.readFileSync(process.env.TOKEN_FILE, 'utf8').trim(); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (method, url, body) => { const r = await fetch(`${BASE}/api/v1${url}`, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); const j = await r.json().catch(() => null); if (!r.ok) console.log('  refused', url, JSON.stringify(j)); return j; };
const G = '/guilds/local'; const parts = []; let first = 0; let rec = null;
if (process.env.DEVICE) { rec = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'avfoundation', '-i', `:${process.env.DEVICE}`, '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1'], { stdio: ['ignore', 'pipe', 'inherit'] }); rec.stdout.on('data', (d) => { if (!first) first = Date.now() - (d.length / 96000) * 1000; parts.push(d); }); for (let i = 0; i < 40 && !first; i += 1) await wait(250); console.log('recording', first > 0); }
const spans = []; const serverPlace = async () => { const t0 = Date.now(); const s = await api('GET', `${G}/player`); const p = s.player ?? s; const t = (t0 + Date.now()) / 2; return { t, at: p.positionMs + (p.status === 'playing' && p.at ? Math.max(0, t - p.at) : 0), status: p.status, raw: p }; };
const b = await pw[process.env.ENGINE ?? 'webkit'].launch(); const c = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US', serviceWorkers: 'block' });
await c.addInitScript(() => { const t0 = performance.now(); window.say = []; const note = (x) => window.say.push(`${((performance.now() - t0) / 1000).toFixed(1)} ${x}`); const load = HTMLMediaElement.prototype.load; HTMLMediaElement.prototype.load = function () { note('load()'); return load.call(this); }; for (const k of ['seeking', 'waiting', 'playing', 'pause', 'error', 'stalled']) document.addEventListener(k, (e) => note(`${k} ${e.target.currentTime?.toFixed(1)}`), true); });
// The loopback's own delay: a tone whose rise is scheduled on the page's clock.
const tone = await c.newPage(); await tone.goto(`${BASE}/readyz`); await tone.evaluate(() => { const b = document.createElement('button'); b.id = 'go'; b.textContent = 'go'; b.style.cssText = 'position:fixed;top:0;left:0;width:99px;height:99px;z-index:9999'; document.body.append(b); b.onclick = async () => { const x = new AudioContext(); await x.resume(); await new Promise((r) => setTimeout(r, 500)); const o = x.createOscillator(); const t = x.currentTime + 0.5; const g = x.createGain(); g.gain.value = 0.3; o.frequency.setValueAtTime(400, t); o.frequency.linearRampToValueAtTime(470, t + 5); o.connect(g); g.connect(x.destination); window.at = Date.now() + 500; o.start(t); o.stop(t + 5); }; });
await tone.click('#go', { force: true }); await wait(7000); spans.push({ name: 'the tone itself', from: await tone.evaluate(() => window.at), at: 0, ms: 5000 }); await tone.close();
const open = async () => { const link = await api('POST', '/login-links'); const p = await c.newPage(); p.on('pageerror', (e) => console.log('  error', e.message.slice(0, 160))); await p.goto(link.url.replace(new URL(link.url).origin, BASE)); await p.waitForSelector(".app .card", { timeout: 15000 }).catch(async (e) => { console.log("no panel:", p.url(), (await p.locator("body").innerText()).slice(0, 200)); throw e; }); await wait(800); return p; };
let p = await open(); const listen = () => p.locator('[data-act="listen"]:visible, [data-act="listen-card"]:visible').first().click();
const step = async (name, act, ms = 8000) => {
  await p.evaluate(() => { window.say.length = 0; }); await act(); const s = await serverPlace(); await wait(ms); const e = await serverPlace();
  spans.push({ name, from: s.t, at: s.at, ms }); const own = await p.evaluate(() => { const a = document.querySelector('audio'); return [a.currentTime * 1000, a.paused, document.querySelector('.listen .what span')?.textContent, new URL(a.currentSrc || 'http://none/').searchParams.get('format')]; });
  console.log(`${name}: ${own[2]} (${own[3]}${own[1] ? ', paused' : ''}), element ${Math.round(own[0] - e.at)} ms from the server; ${(await p.evaluate(() => window.say)).join('; ').slice(0, 420)}`);
};
await api('PUT', `${G}/voice/sound`, { preset: 'off' }); await api('POST', `${G}/player/resume`); await api('POST', `${G}/player/seek`, { positionMs: 40_000 });
await step('plain, joined in the middle', listen);
await step('plain, the server sought', () => api('POST', `${G}/player/seek`, { positionMs: 100_000 }));
await api('POST', `${G}/player/pause`); await wait(3000); await step('plain, paused 3 s and resumed', () => api('POST', `${G}/player/resume`));
await step('a preset on while playing', () => api('PUT', `${G}/voice/sound`, { preset: 'night' }), 20_000);
await step('preset, the server sought back', () => api('POST', `${G}/player/seek`, { positionMs: 30_000 }), 12_000);
await api('POST', `${G}/player/pause`); await wait(5000); await step('preset, paused 5 s and resumed', () => api('POST', `${G}/player/resume`));
await step('another preset', () => api('PUT', `${G}/voice/sound`, { preset: 'bass' }));
await step('the preset off again', () => api('PUT', `${G}/voice/sound`, { preset: 'off' }));
await step('the next track', () => api('POST', `${G}/player/skip`));
await listen(); await wait(3000); await step('stopped here 3 s, then listening again', listen);
await p.close(); await api('PUT', `${G}/voice/sound`, { preset: 'night' }); await api('POST', `${G}/player/seek`, { positionMs: 70_000 }); p = await open();
await step('a fresh page with a preset on', listen, 12_000);
await api('PUT', `${G}/voice/sound`, { preset: 'off' }); await b.close();
if (!rec) process.exit(0);
rec.kill('SIGINT'); await wait(500); const pcm = Buffer.concat(parts);
const place = (ms) => { const from = Math.round(((ms - first) / 1000) * 48000); const v = []; for (let i = 0; i < 4800; i += 1) { const o = (from + i) * 2; if (o < 0 || o + 2 > pcm.length) return null; v.push(pcm.readInt16LE(o)); } let top = 0; for (const x of v) top = Math.max(top, Math.abs(x)); if (top < 100) return null; let a = null; let z = null; let n = 0; for (let i = 1; i < v.length; i += 1) if (v[i - 1] < 0 && v[i] >= 0) { const t = i - 1 + v[i - 1] / (v[i - 1] - v[i]); if (a === null) a = t; else n += 1; z = t; } if (n < 10) return null; return ((n / ((z - a) / 48000) - 400) / 14) * 1000 - 50; };
let zero = 0; const middle = (l) => [...l].sort((x, y) => x - y)[l.length >> 1];
console.log('== heard, ms from the server, every 500 ms (a dash: silence)');
for (const s of spans) { const out = []; for (let at = 250; at < s.ms - 100; at += 500) { const h = place(s.from + at); out.push(h === null ? null : h - s.at - at); } const some = out.filter((x) => x !== null); if (s.name === 'the tone itself') { zero = middle(some); console.log('the loopback is', Math.round(zero), 'ms late'); continue; } console.log(`${s.name}: ${out.map((x) => (x === null ? '-' : Math.round(x - zero))).join(' ')}`); }
process.exit(0);
