// Ways to bring an element WebAudio has to another place in the track: which of them leave what is heard in time.
import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path';
import * as pw from 'playwright';
const here = path.dirname(new URL(import.meta.url).pathname);
const server = http.createServer((q, s) => {
  if (!/^\/chirp\.(ogg|mp3|mp4|webm|caf)/.test(q.url)) return s.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>clock</title><button id=go style="width:200px;height:100px">go</button>');
  const file = fs.readFileSync(path.join(here, q.url.slice(1).split('?')[0])); const type = { ogg: 'audio/ogg', mp3: 'audio/mpeg', mp4: 'audio/mp4', webm: 'audio/webm', caf: 'audio/x-caf' }[/\.(\w+)/.exec(q.url)[1]];
  const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range ?? '');
  if (!m) return s.writeHead(200, { 'content-type': type, 'content-length': file.length, 'accept-ranges': 'bytes' }).end(file);
  const a = Number(m[1]); const z = m[2] ? Math.min(Number(m[2]), file.length - 1) : file.length - 1;
  s.writeHead(206, { 'content-type': type, 'content-length': z - a + 1, 'content-range': `bytes ${a}-${z}/${file.length}`, 'accept-ranges': 'bytes' }).end(file.subarray(a, z + 1));
}).listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r)); const BASE = `http://127.0.0.1:${server.address().port}`;

for (const engine of (process.env.ENGINES ?? 'webkit').split(',')) for (const format of (process.env.FORMATS ?? 'ogg,mp3').split(',')) {
  console.log(`== ${engine} ${format} (element/heard, ms from the wall clock, every 250 ms)`);
  for (const way of (process.env.WAYS ?? 'plain-seek,seek,pause-seek-play,pause-rest-seek-play,load-seek-play,src-seek-play,fragment,load-seek-play-again,off-seek-on,fresh-element,fresh-element-again,rate,resume,resume-load,src-after-handed-playing').split(',')) {
    const b = await pw[engine].launch({ headless: true }); const p = await b.newPage(); p.setDefaultTimeout(25000); await p.goto(BASE);
    await p.evaluate(([format, way]) => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const until = (a, k) => new Promise((r) => a.addEventListener(k, r, { once: true }));
      const url = `/chirp.${format}`; let a = new Audio(url); document.body.append(a); let x; let an; const d = new Float32Array(4096);
      const hand = (el) => { const s = x.createMediaElementSource(el); s.connect(an); return s; };
      const heard = () => { an.getFloatFrequencyData(d); let k = 2; for (let i = 2; i < 4094; i += 1) if (d[i] > d[k]) k = i; if (!(d[k] > -90)) return null; const [l, m, r] = [d[k - 1], d[k], d[k + 1]]; const f = ((k + (l - r) / (2 * (l - 2 * m + r))) * x.sampleRate) / 8192; return (f - 400) / 40 + 4096 / x.sampleRate; };
      const run = async (from, n) => { const t0 = performance.now(); const out = []; for (let i = 0; i < n; i += 1) { await wait(250); const wall = from + (performance.now() - t0) / 1000; const h = heard(); out.push(`${Math.round((a.currentTime - wall) * 1000)}/${h === null ? '-' : Math.round((h - wall) * 1000)}`); } return out.join(' '); };
      // The file loaded again on the same element, at the place, and played from there.
      const loadAt = async (at, src) => { a.pause(); if (src) a.src = src; else a.load(); if (a.readyState < 1) await until(a, 'loadedmetadata'); const s = until(a, 'seeked'); a.currentTime = at; await s; await a.play(); };
      const fresh = async (at) => { const n = new Audio(url); document.body.append(n); if (n.readyState < 1) await until(n, 'loadedmetadata'); const s = until(n, 'seeked'); n.currentTime = at; await s; a.pause(); hand(n); a = n; await n.play(); };
      document.querySelector('#go').onclick = () => { window.done = (async () => {
        x = new AudioContext(); void x.resume(); an = x.createAnalyser(); an.fftSize = 8192; an.smoothingTimeConstant = 0; const g = x.createGain(); g.gain.value = 0.2; an.connect(g); g.connect(x.destination);
        let source = null; if (!way.startsWith('plain') && way !== 'src-after-handed-playing') source = hand(a); await a.play(); await wait(1500);
        if (way === 'plain-seek') { a.currentTime = 30; return run(30, 10); }
        if (way === 'seek') { a.currentTime = 30; return run(30, 14); }
        if (way === 'pause-seek-play') { a.pause(); const s = until(a, 'seeked'); a.currentTime = 30; await s; await a.play(); return run(30, 14); }
        if (way === 'pause-rest-seek-play') { a.pause(); await wait(1500); const s = until(a, 'seeked'); a.currentTime = 30; await s; await wait(500); await a.play(); return run(30, 14); }
        if (way === 'load-seek-play') { await loadAt(30); return run(30, 14); }
        if (way === 'src-seek-play') { await loadAt(30, `${url}?2`); return run(30, 14); }
        if (way === 'fragment') { a.src = `${url}?2#t=30`; await a.play(); return run(30, 14); }
        if (way === 'load-seek-play-again') { await loadAt(20); await wait(2500); await loadAt(40); const one = await run(40, 10); a.pause(); await wait(1000); await loadAt(10); return `${one} | ${await run(10, 10)}`; }
        if (way === 'off-seek-on') { source.disconnect(); const s = until(a, 'seeked'); a.currentTime = 30; await s; await wait(300); source.connect(an); return run(30.3, 14); }
        if (way === 'fresh-element') { await fresh(30); return run(30, 14); }
        if (way === 'fresh-element-again') { await fresh(20); await wait(2000); await fresh(40); return run(40, 14); }
        if (way === 'rate') { a.preservesPitch = false; a.playbackRate = 1.05; const at = a.currentTime; await wait(3000); a.playbackRate = 1; return `moved ${Math.round((a.currentTime - at) * 1000)} in 3 s; ${await run(a.currentTime, 14)}`; }
        if (way === 'resume') { a.pause(); await wait(1500); const at = a.currentTime; await a.play(); return run(at, 14); }
        if (way === 'resume-load') { a.pause(); const at = a.currentTime; await wait(1500); await loadAt(at); return run(at, 14); }
        // Playing plainly, WebAudio takes the element only now, and the file is loaded again for it.
        if (way === 'src-after-handed-playing') { hand(a); await loadAt(30); return run(30, 14); }
      })().then((v) => (window.said = v), (e) => (window.said = `failed: ${e}`)); };
    }, [format, way]);
    await p.click('#go');
    const said = await Promise.race([p.evaluate(() => window.done.then(() => window.said)), new Promise((r) => setTimeout(() => r('stuck'), 22000))]);
    console.log(`  ${way.padEnd(26)}: ${said}`); await b.close().catch(() => {});
  }
}
server.close(); process.exit(0);
