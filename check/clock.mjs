// What is heard against what the element says, in Safari's engine, once WebAudio has the element: a track whose pitch
// tells the time, read by an analyser at the end of the graph.
import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path';
import * as pw from 'playwright';
const here = path.dirname(new URL(import.meta.url).pathname);
const server = http.createServer((q, s) => {
  if (!/^\/chirp\.(ogg|mp3)/.test(q.url)) return s.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>clock</title><button id=go style="width:200px;height:100px">go</button>');
  const file = fs.readFileSync(path.join(here, q.url.slice(1).split('?')[0])); const type = q.url.includes('.ogg') ? 'audio/ogg' : 'audio/mpeg';
  const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range ?? '');
  if (!m) return s.writeHead(200, { 'content-type': type, 'content-length': file.length, 'accept-ranges': 'bytes' }).end(file);
  const a = Number(m[1]); const z = m[2] ? Math.min(Number(m[2]), file.length - 1) : file.length - 1;
  s.writeHead(206, { 'content-type': type, 'content-length': z - a + 1, 'content-range': `bytes ${a}-${z}/${file.length}`, 'accept-ranges': 'bytes' }).end(file.subarray(a, z + 1));
}).listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r)); const BASE = `http://127.0.0.1:${server.address().port}`;
for (const engine of (process.env.ENGINES ?? 'webkit').split(',')) for (const format of ['ogg', 'mp3']) for (const when of ['before play', 'while playing']) {
  const b = await pw[engine].launch({ headless: !process.env.HEADED }); const p = await b.newPage(); await p.goto(BASE);
  await p.evaluate(([format, when]) => {
    const a = new Audio(`/chirp.${format}`); window.a = a; document.body.append(a); const says = (window.says = [`can ${a.canPlayType(format === 'ogg' ? 'audio/ogg; codecs="opus"' : 'audio/mpeg')}`]);
    window.hand = () => { const x = window.x; const s = x.createMediaElementSource(a); const g = x.createGain(); g.gain.value = 0.2; const an = x.createAnalyser(); an.fftSize = 8192; an.smoothingTimeConstant = 0; s.connect(an); an.connect(g); g.connect(x.destination); window.an = an; };
    document.querySelector('#go').onclick = () => { const x = (window.x = new AudioContext()); says.push(`rate ${x.sampleRate} base ${x.baseLatency} out ${x.outputLatency}`); void x.resume(); if (when === 'before play') window.hand(); a.play().then(() => says.push('played'), (e) => says.push(String(e))); };
    const d = new Float32Array(4096);
    // The place heard now: the loudest pitch, made finer between two steps, and half the window's length later.
    window.heard = () => { const an = window.an; an.getFloatFrequencyData(d); let k = 2; for (let i = 2; i < 4094; i += 1) if (d[i] > d[k]) k = i; if (!(d[k] > -90)) return null; const [l, m, r] = [d[k - 1], d[k], d[k + 1]]; const f = ((k + (l - r) / (2 * (l - 2 * m + r))) * window.x.sampleRate) / 8192; return (f - 400) / 40 + 4096 / window.x.sampleRate; };
    window.run = async (seek, n) => { const from = seek ?? a.currentTime; if (seek !== null) a.currentTime = seek; const t0 = performance.now(); const out = []; for (let i = 0; i < n; i += 1) { await new Promise((r) => setTimeout(r, 250)); const wall = from + (performance.now() - t0) / 1000; const h = window.an ? window.heard() : null; out.push(`${Math.round((a.currentTime - wall) * 1000)}/${h === null ? '-' : Math.round((h - wall) * 1000)}`); } return out.join(' '); };
  }, [format, when]);
  await p.click('#go'); await p.waitForTimeout(2000);
  console.log(`== ${engine} ${format}, handed over ${when}: ${(await p.evaluate(() => window.says)).join('; ')}`, '(element/heard, ms from the wall clock)');
  if (when === 'while playing') { console.log('  plain       :', await p.evaluate(() => window.run(null, 4))); await p.evaluate(() => window.hand()); }
  console.log('  as it plays :', await p.evaluate(() => window.run(null, 12))); console.log('  after a seek:', await p.evaluate(() => window.run(30, 16))); console.log('  seek again  :', await p.evaluate(() => window.run(40, 12))); console.log('  a step of .4:', await p.evaluate(() => window.run(window.a.currentTime + 0.4, 12)));
  console.log('  paused 2 s  :', await p.evaluate(async () => { window.a.pause(); await new Promise((r) => setTimeout(r, 2000)); await window.a.play(); return window.run(null, 12); }));
  await b.close();
}
server.close();
