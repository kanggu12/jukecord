// The panel in a window of Safari's engine, photographed by macOS itself (the engine's own pictures leave out the glass).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { webkit } from 'playwright';
const BASE = 'http://localhost:8795';
const TOKEN = fs.readFileSync(process.env.TOKEN_FILE, 'utf8').trim();
const ask = async (method, url, body) => (await fetch(`${BASE}/api/v1${url}`, { method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })).json().catch(() => null);
const browser = await webkit.launch({ headless: false });
for (const [theme, width, height] of [['dark', 400, 760], ['light', 400, 760], ['dark', 1000, 700]]) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, locale: 'ko-KR', serviceWorkers: 'block' });
  const page = await context.newPage();
  const link = await ask('POST', '/login-links');
  await page.goto(link.url.replace(new URL(link.url).origin, BASE));
  await page.waitForSelector('.queue-list .row');
  await page.waitForTimeout(1500);
  await page.evaluate(() => scrollTo(0, 430));
  await page.waitForTimeout(800);
  execFileSync('screencapture', ['-x', `${process.env.OUT}/window-${theme}-${width}.png`]);
  console.log(theme, width, await page.evaluate(() => ['.bar', '.listen'].map((name) => getComputedStyle(document.querySelector(name)).webkitBackdropFilter ?? getComputedStyle(document.querySelector(name)).backdropFilter).join(' | ')));
  await context.close();
}
await browser.close();
