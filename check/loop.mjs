// What the speakers get: the sound a page in Safari's engine plays, recorded from the output device (a loopback), with
// and without WebAudio. The track's pitch tells the place heard; the first case, from the start, is the zero.
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path';
import * as pw from 'playwright';
const here = path.dirname(new URL(import.meta.url).pathname); const TYPES = { ogg: 'audio/ogg', mp3: 'audio/mpeg', mp4: 'audio/mp4', webm: 'audio/webm', caf: 'audio/x-caf' };
const server = http.createServer((q, s) => {
  const kind = /^\/chirp\.(\w+)/.exec(q.url)?.[1]; if (!kind) return s.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>loop</title><button id=go style="width:200px;height:100px">go</button>');
  const file = fs.readFileSync(path.join(here, `chirp.${kind}`)); const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range ?? '');
  if (!m) return s.writeHead(200, { 'content-type': TYPES[kind], 'content-length': file.length, 'accept-ranges': 'bytes' }).end(file);
  const a = Number(m[1]); const z = m[2] ? Math.min(Number(m[2]), file.length - 1) : file.length - 1;
  s.writeHead(206, { 'content-type': TYPES[kind], 'content-length': z - a + 1, 'content-range': `bytes ${a}-${z}/${file.length}`, 'accept-ranges': 'bytes' }).end(file.subarray(a, z + 1));
}).listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r)); const BASE = `http://127.0.0.1:${server.address().port}`;
const rec = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'warning', '-nostdin', '-f', 'avfoundation', '-i', `:${process.env.DEVICE}`, '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1'], { stdio: ['ignore', 'pipe', 'inherit'] });
const parts = []; let first = 0; rec.stdout.on('data', (d) => { if (!first) { first = Date.now() - (d.length / 2 / 48000) * 1000; } parts.push(d); });
for (let i = 0; i < 40 && !first; i += 1) await new Promise((r) => setTimeout(r, 250)); console.log('recording', first > 0);
const b = await pw.webkit.launch({ headless: !process.env.HEADED }); const cases = [];
const FORMATS = (process.env.FORMATS ?? 'mp3,ogg,mp4,webm,caf').split(',');
for (const [format, way] of [['mp3', 'from 0'], ...FORMATS.flatMap((f) => ['from 0', 'seek 30 while playing', 'at 40 before play', 'seek 20, then 45'].map((w) => [f, w])), ['mp3', 'webaudio, loaded at 30'], ['mp3', 'webaudio, seek 30'], ['mp4', 'webaudio, loaded at 30'], ['mp4', 'webaudio, seek 30'], ['ogg', 'webaudio, loaded at 30']]) {
  const p = await b.newPage(); p.setDefaultTimeout(15000); await p.goto(BASE);
  await p.evaluate(([format, way]) => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const until = (a, k) => new Promise((r) => a.addEventListener(k, r, { once: true }));
    const a = new Audio(`/chirp.${format}`); a.volume = 0.5; document.body.append(a); const marks = []; const mark = (from) => marks.push([Date.now(), from, Math.round(a.duration * 1000)]);
    const at = async (s) => { if (a.readyState < 1) await until(a, 'loadedmetadata'); const k = until(a, 'seeked'); a.currentTime = s; await k; };
    document.querySelector('#go').onclick = () => { window.done = (async () => {
      if (a.error) return { marks, said: `error ${a.error.code}` };
      if (way.startsWith('webaudio')) { const x = new AudioContext(); void x.resume(); const g = x.createGain(); g.gain.value = 0.5; const s = x.createMediaElementSource(a); s.connect(g); g.connect(x.destination); }
      if (way === 'from 0') { await a.play(); mark(0); await wait(3000); }
      if (way === 'seek 30 while playing' || way === 'webaudio, seek 30') { await a.play(); await wait(1000); a.currentTime = 30; mark(30); await wait(5000); }
      if (way === 'at 40 before play') { await at(40); await a.play(); mark(40); await wait(3000); }
      if (way === 'seek 20, then 45') { await a.play(); await at(20); await wait(1000); a.currentTime = 45; mark(45); await wait(3000); }
      if (way === 'webaudio, loaded at 30') { await a.play(); await wait(1000); a.pause(); a.load(); await at(30); await a.play(); mark(30); await wait(5000); }
      marks.push([Date.now(), a.currentTime]); a.pause(); return { marks, said: 'ok' };
    })().catch((e) => ({ marks, said: String(e) })); };
  }, [format, way]);
  await p.click('#go'); const got = await Promise.race([p.evaluate(() => window.done), new Promise((r) => setTimeout(() => r({ marks: [], said: 'stuck' }), 14000))]);
  cases.push({ format, way, ...got }); await p.waitForTimeout(300); await p.close();
}
const can = await (await b.newPage()).evaluate(() => ['audio/ogg; codecs="opus"', 'audio/mp4; codecs="opus"', 'audio/webm; codecs="opus"', 'audio/x-caf; codecs="opus"', 'audio/mpeg'].map((t) => `${t}: ${new Audio().canPlayType(t)}`)); console.log(can.join(' | '));
await b.close(); rec.kill('SIGINT'); await new Promise((r) => setTimeout(r, 500)); const pcm = Buffer.concat(parts);
// The place heard at a moment: the pitch over 100 ms, counted at the zero crossings.
const place = (ms) => { const from = Math.round(((ms - first) / 1000) * 48000); const v = []; for (let i = 0; i < 4800; i += 1) { const o = (from + i) * 2; if (o < 0 || o + 2 > pcm.length) return null; v.push(pcm.readInt16LE(o)); } let top = 0; for (const x of v) top = Math.max(top, Math.abs(x)); if (top < 100) return null; let a = null; let z = null; let n = 0; for (let i = 1; i < v.length; i += 1) if (v[i - 1] < 0 && v[i] >= 0) { const t = i - 1 + v[i - 1] / (v[i - 1] - v[i]); if (a === null) a = t; else n += 1; z = t; } if (n < 10) return null; const f = n / ((z - a) / 48000); return (f - 400) / 40 - 0.05; };
let zero = null;
for (const c of cases) { const [start, end] = c.marks; if (!start || !end) { console.log(`${c.format} ${c.way}: ${c.said}`); continue; } const out = []; for (let at = 300; at < end[0] - start[0]; at += 300) { const h = place(start[0] + at); out.push(h === null ? null : Math.round((h - start[1]) * 1000 - at)); } const some = out.filter((x) => x !== null); if (zero === null && some.length) zero = [...some].sort((x, y) => x - y)[some.length >> 1]; console.log(`${c.format} ${c.way}: ${c.said}, length ${start[2]}, element ${Math.round((end[1] - start[1]) * 1000 - (end[0] - start[0]))}, heard ${out.map((x) => (x === null ? '-' : x - zero)).join(' ')}`); }
console.log('bytes', pcm.length, 'zero', zero); server.close(); process.exit(0);
