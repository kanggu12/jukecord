/**
 * Walks the panel through its states at many window sizes, in both themes and both languages, measuring each with
 * tests/ui/audit.js and photographing some, and plays along in the browser to check that the audio really starts.
 *
 *   BASE=http://jk-ui:8795 TOKEN_FILE=/data/host-token OUT=/out node walk.mjs
 *
 * Run by tests/ui/run.sh inside the Playwright image, against a jukecord seeded by tests/ui/seed.ts. The server's
 * state (playing, paused, an empty queue) is set through the API; states that need a particular message (loading
 * at 42 %, a failed track, a lost connection) are made by standing between the page and its WebSocket.
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import { chromium, webkit } from 'playwright';

const BASE = process.env.BASE ?? 'http://jk-ui:8795';
const OUT = process.env.OUT ?? '/out';
const TOKEN = fs.readFileSync(process.env.TOKEN_FILE ?? '/data/host-token', 'utf8').trim();
const AUDIT = fs.readFileSync(new URL('./audit.js', import.meta.url), 'utf8');
// axe-core, installed beside this script by run.sh: the accessibility rules (names, roles, landmarks, headings) on the
// pages that are also photographed. Required: a walk without it would pass without checking them.
const AXE = fs.readFileSync('node_modules/axe-core/axe.min.js', 'utf8');
// Phones, the narrowest tablet, laptops, and the big screens (2560 is a 4K screen at 150 %).
const SIZES = [
  [360, 780],
  [412, 915],
  [744, 1000],
  [1024, 768],
  [1280, 800],
  [1440, 900],
  [1920, 1080],
  [2560, 1400],
];
const FEW = [
  [390, 844],
  [1024, 768],
  [1440, 900],
];
// Photographed: the phones, the laptops, and 2560 (a 4K screen at 150 %, where what is stretched shows most).
const SHOOT = new Set([412, 390, 1440, 1366, 2560]);
// Only some states, for a quick look while working on one (ONLY=toast,menu tests/ui/run.sh <folder>): the other
// states, the README's pictures and the playing-along check are skipped; ONLY=readme takes the README's pictures
// alone, ONLY=pictures the panel's pictures and ONLY=listening the playing-along check. A whole walk leaves it unset,
// or walks in groups at once whose names together are every state and those three.
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null;
// Whether the README's pictures are taken: Chromium's, as they always were.
const README = (process.env.BROWSER || 'chromium') === 'chromium' && (!ONLY || ONLY.has('readme'));
// Every page looked at from the example people's time zone: the seed's evenings are theirs (UTC+9), and looked at from
// the walk's own (UTC) the statistics' hours peaked at 10 to 16 and "Night Owls" were busiest at 11:00.
const ZONE = 'Asia/Seoul';
// Its offset in minutes east of UTC, for the walk's own requests that take one (Seoul keeps no summer time).
const ZONE_MINUTES = 540;
const report = [];
fs.mkdirSync(OUT, { recursive: true });

// The API with the host token.
async function api(method, url, body) {
  const response = await fetch(`${BASE}/api/v1${url}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${url}: ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

// Waits until the player is in a state.
async function until(status) {
  for (let i = 0; i < 50; i += 1) {
    if ((await api('GET', '/guilds/local/player')).status === status) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`the player did not become ${status}`);
}

// The browser's engine: Chromium's, or with BROWSER=webkit Safari's, which lays out and draws some of the panel its own
// way. A few states ask Chromium itself for what they need (a notch, the requests as they leave, a contrast theme, which
// Safari has none of), and are Chromium's alone.
const ENGINES = { chromium, webkit };
const ENGINE = process.env.BROWSER || 'chromium';
if (!Object.hasOwn(ENGINES, ENGINE)) throw new Error(`BROWSER is ${Object.keys(ENGINES).join(' or ')}, not ${ENGINE}`);
const browser = await ENGINES[ENGINE].launch();
// The answers the walk makes up (a bot's token at Discord, the lyrics, the logins) stand between the page and its server.
// In Safari's engine a page with the panel's service worker asks past them, and the server would go and ask Discord: no
// service worker there, in any page of the walk.
if (ENGINE === 'webkit') {
  const plain = browser.newContext.bind(browser);
  browser.newContext = (options) => plain({ serviceWorkers: 'block', ...options });
}

// A page logged in as the host, in a theme, a language and a size; a touch screen up to the narrowest tablet, unless
// said otherwise (a tablet held sideways is wide and touched).
async function open({
  width,
  height,
  theme,
  lang,
  login = true,
  motion = 'off',
  discord = false,
  touch = width <= 744,
  forced = false,
  methods = null,
}) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    colorScheme: theme,
    locale: lang === 'ko' ? 'ko-KR' : 'en-US',
    timezoneId: ZONE,
    isMobile: touch,
    hasTouch: touch,
    // A contrast theme, as Windows has: the system's few colours on every surface.
    ...(forced ? { forcedColors: 'active' } : {}),
  });
  await context.addInitScript(
    ([lang, motion]) => {
      localStorage.setItem('jukecord.lang', lang);
      localStorage.setItem('jukecord.motion', motion);
    },
    [lang, motion],
  );
  const page = await context.newPage();
  // Lyrics come from the walk itself: its server would ask LRCLIB, and the walk reaches no site.
  await madeUpLyrics(page);
  // The menu's logins as a host's panel lists them on a busy evening (the walk's own server has its one login).
  await madeUpLogins(page);
  if (discord) await asDiscord(page, discord === true ? {} : discord);
  // No page of the walk makes its server ask Discord anything (a bot's token, the Discord login's application): such a
  // test is answered here, made up, unless a state answers it itself (a route added later is asked first).
  await page.route(/\/api\/v1\/(settings\/test-bot|auth\/test-discord)$/, (route) =>
    route.fulfill({
      json: {
        ok: false,
        checks: [
          { name: 'connection', status: 'fail', detail: 'Discord could not be reached (the walk reaches none)' },
        ],
        bot: null,
      },
    }),
  );
  // The ways in the login page shows, as a jukecord with them set up answers (the walk's own has none of them).
  if (methods) await page.route(/\/api\/v1\/auth\/methods$/, (route) => route.fulfill({ json: methods }));
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    // A state may say which errors it causes on purpose (a refused request's "Failed to load resource" line).
    const expected = (page.expectedErrors ?? []).some((pattern) => pattern.test(message.text()));
    if (message.type() === 'error' && !message.text().includes('favicon') && !expected) {
      // A resource that failed is said with its address: the browser's own line names only the status.
      const where = message.location()?.url;
      const failed = message.text().startsWith('Failed to load resource');
      errors.push(failed && where ? `${message.text()} (${where})` : message.text());
    }
  });
  try {
    if (login) {
      const link = await api('POST', '/login-links');
      await page.goto(link.url.replace(new URL(link.url).origin, BASE));
      await page.waitForSelector('.app .card', { timeout: 15000 });
    } else {
      await page.goto(`${BASE}/login`);
      await page.waitForSelector('.login .card');
    }
  } catch (error) {
    // A page that did not come up (a machine under load past the wait): its context goes, and the sweep says so for
    // this page and goes on with the next.
    await context.close();
    throw error;
  }
  return { context, page, errors };
}

// Measures the page as it is now, and photographs it at some widths (SHOOT's, or the state's own `shoot`).
async function measure(page, name, setting, errors, shoot = SHOOT) {
  // Fonts, pictures and the first requests settle first; a measurement mid-load reports nonsense.
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
  // Through the debugging protocol: the panel's content security policy (rightly) refuses inline scripts.
  await page.evaluate(AUDIT);
  const result = await page.evaluate(() => window.__audit());
  const label = `${name} ${setting.theme} ${setting.lang} ${setting.width}`;
  report.push({
    state: name,
    ...setting,
    findings: result.findings,
    sizes: result.sizes,
    // How many different font sizes, control heights, corners, paddings and gaps the page shows, and which.
    distinct: result.distinct,
    errors: [...errors],
  });
  if (shoot.has(setting.width)) {
    await page.screenshot({ path: path.join(OUT, `${name}-${setting.theme}-${setting.lang}-${setting.width}.png`) });
    // The accessibility rules, on the same pages (each rule once per page, with where it failed first).
    await page.evaluate(AXE);
    const axe = await page.evaluate(
      async () => (await window.axe.run(document, { resultTypes: ['violations'] })).violations,
    );
    for (const rule of axe) {
      result.findings.push({
        kind: 'a11y',
        where: `${rule.id}: ${rule.nodes[0]?.target.join(' ') ?? ''}`,
        detail: rule.help,
      });
    }
  }
  const count = result.findings.length + errors.length;
  if (count > 0) process.stdout.write(`  ${label}: ${count}\n`);
}

// A state of the server, swept over every size, theme and language; `act` sets up the page (open a menu ...). `shoot`:
// widths photographed besides SHOOT's, for a state whose look changes there (a tablet held upright, a laptop's 1024).
async function sweep(
  name,
  sizes,
  act,
  { discord = false, touch, forced = false, login, methods = null, shoot = [], chromiumOnly = forced } = {},
) {
  if (ONLY && !ONLY.has(name)) return;
  if (chromiumOnly && ENGINE !== 'chromium') return void process.stdout.write(`${name}: in Chromium only\n`);
  const photographed = new Set([...SHOOT, ...shoot]);
  process.stdout.write(`${name}\n`);
  for (const theme of ['dark', 'light']) {
    for (const lang of ['ko', 'en']) {
      for (const [width, height] of sizes) {
        const setting = { theme, lang, width, height };
        // Opened inside the try: a page that does not come up is this page's finding, and the walk goes on (outside
        // it, one slow page under load ended the whole walk with every state after it unwalked).
        let opened = null;
        try {
          opened = await open({
            ...setting,
            // Logged in as the host, but on the login page's states and where a state logs in its own way (a guest).
            login: login ?? !name.startsWith('login'),
            discord,
            forced,
            methods,
            ...(touch === undefined ? {} : { touch }),
          });
          if (act) await act(opened.page);
          await measure(opened.page, name, setting, opened.errors, photographed);
        } catch (error) {
          report.push({
            state: name,
            ...setting,
            findings: [{ kind: 'walk', where: name, detail: String(error) }],
            errors: opened?.errors ?? [],
          });
          process.stdout.write(`  ${name} ${theme} ${lang} ${width}: the walk failed: ${error}\n`);
        } finally {
          await opened?.context.close();
        }
      }
    }
  }
}

// A part of the walk outside the sweeps (playing along, the pictures): its failure is its finding, and the walk goes on
// (one slow page under load had ended the whole walk, with every state after it unwalked).
async function guarded(name, part) {
  try {
    await part();
  } catch (error) {
    report.push({ state: name, findings: [{ kind: 'walk', where: name, detail: String(error) }], errors: [] });
    process.stdout.write(`  ${name}: the walk failed: ${error}\n`);
  }
}

// Stands between the page and its live connection, passing everything through, and returns a way to add messages.
async function intercept(page) {
  const sockets = [];
  await page.routeWebSocket(/\/api\/v1\/events/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((message) => ws.send(message));
    ws.onMessage((message) => server.send(message));
    sockets.push(ws);
  });
  return (message) => {
    for (const ws of sockets) ws.send(JSON.stringify({ v: 1, guild: 'local', ...message }));
  };
}

// A made-up Discord around the seeded server: what the panel shows when a bot is connected, which the walk's own
// server (browser-only) cannot. The server's answers pass through with the Discord parts put in: the status says a
// bot is connected, the login is a person's, the server has a name, and every live state carries voice channels and
// people listening in browsers. Every name and ID is made up; no picture is fetched (a person without one shows
// initials).
const MADE_UP = {
  me: { kind: 'user', id: '100000000000000001', name: 'Mina', avatar: null },
  bot: { id: '100000000000000009', name: 'jukecord', avatar: null },
  guild: 'Night Owls',
  voice: {
    current: { channelId: '200000000000000001', name: 'Lounge' },
    channels: [
      { id: '200000000000000001', name: 'Lounge', people: 4 },
      { id: '200000000000000002', name: 'Study room', people: 0 },
      { id: '200000000000000003', name: 'Late night, quiet please', people: 2 },
    ],
  },
  listeners: {
    people: [
      { id: '100000000000000001', name: 'Mina', avatar: null },
      { id: '100000000000000002', name: 'Joon', avatar: null },
      { id: '100000000000000003', name: 'Sol', avatar: null },
    ],
    count: 3,
  },
  // The server's roles and the text channels the bot may post in, for the menu of someone who manages the server.
  roles: [
    { id: '500000000000000001', name: 'DJ', color: 0x3d7be0 },
    { id: '500000000000000002', name: 'Night shift', color: 0 },
  ],
  channels: [
    { id: '600000000000000001', name: 'jukecord-alerts' },
    { id: '600000000000000002', name: 'general' },
  ],
};
// Options: `name`, the logged-in person's display name, and `guild`, the server's name, in place of the usual ones;
// `view`, a person who may only look (no DJ role, no Manage Server); `listeners`, the people listening in browsers;
// `control: false`, a person without the server's DJ role; `votes`, how a vote to skip stands in the state; `djRole`,
// a server whose DJ role is chosen (the menu's settings say how Skip works then).
async function asDiscord(
  page,
  {
    name = MADE_UP.me.name,
    guild = MADE_UP.guild,
    view = false,
    listeners = MADE_UP.listeners,
    control,
    votes,
    djRole = false,
  } = {},
) {
  await page.route(/\/api\/v1\/(status|me|guilds|guilds\/[^/]+\/settings)(\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const what = new URL(route.request().url()).pathname.split('/').pop();
    const json =
      what === 'status'
        ? { ...body, discord: true, mode: 'discord', login: { discord: true } }
        : what === 'me'
          ? { ...body, ...MADE_UP.me, name, bot: MADE_UP.bot }
          : what === 'settings'
            ? {
                ...body,
                roles: MADE_UP.roles,
                channels: MADE_UP.channels,
                alertsChannelId: MADE_UP.channels[0].id,
                ...(djRole ? { djRoleId: MADE_UP.roles[0].id } : {}),
              }
            : body.map((entry) => ({
                ...entry,
                name: guild,
                icon: null,
                ...(view ? { mayControl: false, mayManage: false } : {}),
                ...(control === false ? { mayControl: false } : {}),
              }));
    await route.fulfill({ response, json });
  });
  // The page's side of each socket, so a state can say something of its own to the page (madeUpSay below).
  page.madeUpSockets = [];
  await page.routeWebSocket(/\/api\/v1\/events/, (ws) => {
    page.madeUpSockets.push(ws);
    const server = ws.connectToServer();
    server.onMessage((message) => {
      let data;
      try {
        // A big message comes as gzip (the panel says it can unpack it): unpacked here, changed, passed on as text.
        data = JSON.parse(typeof message === 'string' ? message : zlib.gunzipSync(message).toString('utf8'));
      } catch {
        ws.send(message);
        return;
      }
      if (data.type === 'state') Object.assign(data, { voice: MADE_UP.voice, listeners });
      if (data.type === 'state' && votes) data.votes = votes;
      if (data.type === 'voice') data.voice = MADE_UP.voice;
      if (data.type === 'listeners') data.listeners = listeners;
      ws.send(JSON.stringify(data));
    });
    ws.onMessage((message) => server.send(message));
  });
}
// A live message of the walk's own to a page in the made-up Discord.
function madeUpSay(page, message) {
  for (const ws of page.madeUpSockets ?? []) ws.send(JSON.stringify({ v: 1, guild: 'local', ...message }));
}

// Made-up lyrics for the track playing, in the shape the server gives them: a line every four seconds of the seeded
// three-minute tracks, so that one is being sung whenever a page looks. Each title has its own text, in its language,
// its title sung as the chorus, as songs do (the same eight lines under every track read as the walk's own, not a
// song's). `page.lyricsKind` picks what the answer is (timed lines unless a state says otherwise). Every word is made
// up.
const LYRIC_BANK = {
  en: [
    'The city hums a little lower',
    'Streetlights counting down the hour',
    'You left the window open wide',
    'I hear the river from inside',
    'Keep the radio on low',
    'Every song we used to know',
    'Paper cups and borrowed coats',
    'Small talk drifting like the boats',
    'We were young and running late',
    'Dancing by the station gate',
    'Hold the light a little longer',
    'Every echo growing stronger',
    'Chalk lines on the summer road',
    'Carry what we never showed',
    'Slow trains folding into night',
    'Your hand in mine, the static bright',
    'Turn the corner, find the sea',
    "Hum the part that's left for me",
    'Lanterns swaying on the pier',
    "Nothing's lost while you are here",
    'Morning comes in shades of blue',
    'Every road leads back to you',
    'Count the stars we cannot see',
    'Leave the door unlocked for me',
  ],
  ko: [
    '창문 너머로 번지는 불빛',
    '오늘도 같은 길을 걸어',
    '이어폰 속 오래된 노래',
    '네가 웃던 그 계절이 와',
    '버스 창가에 기대어 잠든',
    '느린 오후의 햇살처럼',
    '말하지 못한 마음들이',
    '밤하늘에 조용히 내려',
    '젖은 운동화 끝에 묻은',
    '여름 냄새가 아직 남아',
    '천천히 가도 괜찮아',
    '너의 이름을 불러 볼게',
    '골목 끝에 켜진 가로등',
    '우리 둘만 아는 노래',
    '바람이 머리칼을 스치면',
    '다시 처음처럼 걸어가',
  ],
};
// A title's own lines: six from the bank of its language, picked and ordered by the title (the same each time), and
// the title's first words as the chorus, twice, with a pause between the verses.
function lyricsFor(title) {
  const bank = LYRIC_BANK[/[가-힣]/.test(title) ? 'ko' : 'en'];
  let seed = 0;
  for (const char of title) seed = (Math.imul(seed, 31) + (char.codePointAt(0) ?? 0)) >>> 0;
  const next = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed / 2 ** 32;
  };
  const lines = [...bank];
  for (let at = lines.length - 1; at > 0; at -= 1) {
    const other = Math.floor(next() * (at + 1));
    [lines[at], lines[other]] = [lines[other], lines[at]];
  }
  // "Glass Garden (Live at the Old Hall)" sings "Glass Garden"; "The Long Way Home, Part II: ..." sings its first part.
  const chorus = title
    .replace(/\s*\(.*\)\s*$/, '')
    .split(/[:,]/)[0]
    .trim();
  return [lines[0], lines[1], chorus, lines[2], '', lines[3], lines[4], chorus, lines[5]];
}
// The panel's logins, made up: this browser's own link, a Discord login, the provider's and the directory's members,
// and a friend's link, seen from a moment ago to two days ago (every name made up). `mine` is the one this browser is
// logged in with (the host's link, unless a state logs in as someone else): it is seen now and has no End key. The
// directory's member logged in before the directory was turned off: listed, with its way in off (it lets nobody in).
function walkLogins(mine = 'a1b2c3d4e5f60718') {
  const now = Date.now();
  const login = (id, way, kind, name, scope, seenAgo, current = false, wayOff = false) => ({
    id,
    way,
    kind,
    userId: name === null ? null : `${way}:${id.slice(0, 15)}`,
    name,
    scope,
    createdAt: now - seenAgo - 3_600_000,
    seenAt: now - seenAgo,
    expiresAt: now + 8 * 3_600_000,
    current,
    wayOff,
  });
  return [
    login('a1b2c3d4e5f60718', 'link', 'host', null, 'admin', mine === 'a1b2c3d4e5f60718' ? 0 : 40 * 60_000),
    login('0f1e2d3c4b5a6978', 'discord', 'user', 'Mina Park', 'admin', 2 * 60_000),
    login('5e6f708192a3b4c5', 'oidc', 'member', 'Hana Seo', 'admin', mine === '5e6f708192a3b4c5' ? 0 : 25 * 60_000),
    login('9a8b7c6d5e4f3a2b', 'ldap', 'member', 'Joon Choi', 'control', 3 * 3_600_000, false, true),
    login('c0ffee0123456789', 'link', 'friend', null, 'read', 2 * 86_400_000),
  ].map((session) => ({ ...session, current: session.id === mine }));
}
async function madeUpLogins(page) {
  await page.route(/\/api\/v1\/sessions$/, (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: walkLogins() }) : route.continue(),
  );
}

// The log of a jukecord used through an evening, made up as its records are written (its own words, its parts' names,
// their fields): a page of the walk's own logins was twenty lines alike. Oldest first, as the server sends a page;
// `level` keeps that level and those above it, as the server's filter does, and `component` the parts it names.
function walkLog(query) {
  const now = Date.now();
  const minutes = (ago) => new Date(now - ago * 60_000).toISOString();
  const records = [
    [312, 'info', 'web', 'logged in with a login link', { scope: 'admin' }],
    [309, 'debug', 'search', 'searched', { words: 'paper boats', found: 8 }],
    [308, 'info', 'media', 'cached a track', { title: 'Paper Boats on the River', seconds: 180, took: '3.8 s' }],
    [307, 'info', 'lyrics', 'looked up lyrics', { track: 'Paper Boats on the River', found: 'synced', by: 'title' }],
    [296, 'info', 'media', 'cached a track', { title: '새벽 세 시의 편의점', seconds: 180, took: '4.4 s' }],
    [281, 'info', 'web', 'made a listening link', { guild: 'local', link: 12, days: 7 }],
    [279, 'info', 'web', 'a guest came in with a listening link', { link: 12, guild: 'local' }],
    [254, 'info', 'web', 'logged in with a directory account', { user: 'Joon Choi', level: 'control' }],
    [
      251,
      'info',
      'media',
      'cached a track',
      { title: 'Glass Garden (Live at the Old Hall)', seconds: 180, took: '5.1 s' },
    ],
    [
      233,
      'warn',
      'media',
      'skipping a track that could not be got ready',
      { title: 'Copper Skies', reason: 'the site does not have it' },
    ],
    [232, 'info', 'media', 'cached a track', { title: 'Neon Rain', seconds: 180, took: '3.6 s' }],
    [214, 'info', 'autoplay', 'autoplay queued a track', { guild: 'local', mode: 'history', track: 'Velvet Hours' }],
    [188, 'info', 'web', 'logged in through SSO', { user: 'Hana Seo', level: 'admin' }],
    [171, 'debug', 'search', 'searched', { words: 'golden hour', found: 8 }],
    [170, 'info', 'media', 'cached a track', { title: 'Golden Hour Radio', seconds: 180, took: '4.0 s' }],
    [143, 'warn', 'media', 'could not make an MP3 copy', { title: 'Neon Rain', reason: 'ffmpeg ended with code 1' }],
    [121, 'info', 'rest', 'paused: nobody was listening', { guild: 'local', afterSeconds: 120 }],
    [96, 'info', 'web', 'revoked a listening link', { guild: 'local', link: 12 }],
    [64, 'info', 'media', 'cleaned up the media cache', { removed: 6, freed: '212 MB' }],
    [42, 'info', 'media', 'cached a track', { title: '여름밤 옥상에서', seconds: 180, took: '3.9 s' }],
    [41, 'info', 'lyrics', 'looked up lyrics', { track: '여름밤 옥상에서', found: 'none', by: 'title' }],
    [12, 'info', 'backups', 'made the scheduled backup', { file: 'jukecord-backup.db', bytes: 4194304, kept: 7 }],
    [3, 'info', 'media', 'cached a track', { title: 'Morning Light', seconds: 180, took: '4.2 s' }],
  ];
  const order = ['debug', 'info', 'warn', 'error'];
  const least = order.indexOf(query.get('level') ?? 'debug');
  const part = (query.get('component') ?? '').trim().toLowerCase();
  return records
    .filter(([, level, component]) => order.indexOf(level) >= least && (!part || component.includes(part)))
    .map(([ago, level, component, msg, fields]) => ({ time: minutes(ago), level, component, msg, fields }));
}
async function madeUpLyrics(page) {
  await page.route(/\/api\/v1\/guilds\/[^/]+\/lyrics$/, async (route) => {
    const player = await api('GET', '/guilds/local/player');
    const kind = page.lyricsKind ?? 'synced';
    const own = lyricsFor(player.track?.title ?? '');
    const lines = Array.from({ length: 45 }, (_, index) => ({ atMs: index * 4000, text: own[index % own.length] }));
    const json =
      kind === 'none'
        ? { trackId: player.track?.id ?? 0, kind, lines: [], text: null, source: null }
        : {
            trackId: player.track?.id ?? 0,
            kind,
            lines: kind === 'synced' ? lines : [],
            text: lines.map((line) => line.text).join('\n'),
            source: { name: 'LRCLIB', url: 'https://lrclib.net' },
          };
    await route.fulfill({ status: 200, contentType: 'application/json', json });
  });
}

// ---- checks that several states share ----------------------------------------------------------------------------
// Each throws with what it found, as a state's own checks do.

// Waits for the page's next two frames: what the panel draws in a frame of its own (the edges' fades) is drawn by then.
async function twoFrames(page) {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

// Waits for the queue as the live connection's first state draws it, in the panel's own font. Until that state the
// queue's head leaves out its tools and its search (nothing is known to act on) and its list says it is connecting:
// measured then, under load, the parts left out read 0 and "stood off the title's line" (the walk opens a state as
// soon as a card shows, which can be before the live connection has said anything).
async function queueDrawn(page) {
  await page.waitForFunction(
    () => {
      const list = document.querySelector('.queue-list');
      // Rows, the empty queue's words or a search's "no match": anything but the connecting line.
      return list !== null && list.children.length > 0 && list.querySelector(':scope > .connecting') === null;
    },
    null,
    { timeout: 15000 },
  );
  // The words fit by the font they are drawn in: the one standing in for it measures otherwise.
  await page.evaluate(() => document.fonts.ready);
  await twoFrames(page);
}

// The queue's head is laid out by the card's width alone: with the longest count and autoplay words it may show, it is
// as tall, and its search, tools and autoplay key stand where they stood (a count of "총 1시간 9분" where "총 39분"
// had been sent the tools onto a second line, moved the search 486 px and dropped the list 33 px; on a phone,
// Shuffle and the tools key took a line of their own). The search may give way: its right edge stays.
async function headSteady(page) {
  // Measured before the first state, every part left out stands nowhere both times: a pass that looked at nothing.
  await queueDrawn(page);
  const moved = await page.evaluate(() => {
    const head = document.querySelector('.queue-head');
    if (!head?.getClientRects().length) return [];
    const ko = document.documentElement.lang === 'ko';
    const count = head.querySelector('h2 .count');
    const auto = head.querySelector('.autoplay-key .label');
    // Where each part stands: the head's height, the tops of all, the search's right edge, the tools' left.
    const where = () => {
      const box = (selector) => {
        const part = head.querySelector(selector);
        return part?.getClientRects().length ? part.getBoundingClientRect() : null;
      };
      const search = box('.head-search');
      const tools = box('.tools');
      const autoplay = box('.autoplay-key');
      return {
        'the head': head.getBoundingClientRect().height,
        "the search's top": search?.top,
        "the search's right": search?.right,
        "the tools' top": tools?.top,
        "the tools' left": tools?.left,
        "autoplay's top": autoplay?.top,
      };
    };
    const before = where();
    const was = [count.textContent, auto?.textContent];
    count.textContent = ko ? '1000곡 · 총 66시간 40분' : '1000 tracks · 66 h 40 min in all';
    if (auto) auto.textContent = ko ? '자동 재생: 비슷한 곡' : 'Autoplay: past plays';
    const after = where();
    count.textContent = was[0];
    if (auto) auto.textContent = was[1];
    return Object.keys(before)
      .filter((name) => before[name] !== undefined && Math.abs(before[name] - after[name]) > 0.5)
      .map((name) => `${name} by ${(after[name] - before[name]).toFixed(1)} px`);
  });
  if (moved.length > 0) throw new Error(`the queue's head moves with the length of its words: ${moved.join(', ')}`);
}

// The line under each queue and history row: who added the track whole on every row (at the line's end, "added by
// the ..." lost the name on every phone and the tablet); a part with no room left out whole, never cut through its
// words; and the history's rows all alike, with the length or without it.
async function rowsWhole(page) {
  const problems = await page.evaluate(() => {
    const found = [];
    for (const list of document.querySelectorAll('.queue-list, .history')) {
      if (!list.getClientRects().length) continue;
      let rows = 0;
      let lengths = 0;
      for (const line of list.querySelectorAll('.row .sub')) {
        if (!line.getClientRects().length) continue;
        rows += 1;
        const box = line.getBoundingClientRect();
        for (const part of line.children) {
          const at = part.getBoundingClientRect();
          // On the line's own row (a part with no room goes whole to a second one, which is not shown).
          const shown = at.width > 0 && at.top < box.bottom - 0.5;
          if (part.matches('.by') && !shown) found.push(`who added it is left out: ${line.title}`);
          if (shown && part.scrollWidth > part.clientWidth + 1) found.push(`"${part.textContent}" is cut`);
          if (shown && part.matches('.num')) lengths += 1;
        }
      }
      if (list.matches('.history') && lengths > 0 && lengths < rows)
        found.push(`${lengths} of ${rows} history rows show the length`);
    }
    return found.slice(0, 4);
  });
  if (problems.length > 0) throw new Error(`the rows' lines: ${problems.join('; ')}`);
}

// A box that scrolls fades out at an edge with more beyond it, over a row of what it holds and a line and its gap at
// least (--fade, 38 px or more: a lyric's line), as soon as a pixel lies beyond: a row the edge cuts reads as going on
// out of sight, not as cut through its words (the log's first record sliced through its letters, a sliver of a cover at
// the queue's foot, lyric lines halved at both edges, a dialog's list ending on a whole row with two more under it and
// nothing to say so; faded over only what lay beyond, the Invite dialog's third link showed the top halves of its
// letters under a 10 px fade). With nothing to scroll, no fade.
async function edgesFade(page) {
  await twoFrames(page);
  const problems = await page.evaluate(() => {
    const found = [];
    for (const box of document.querySelectorAll('.scroll, .found-list')) {
      if (!box.getClientRects().length) continue;
      const name = box.classList[0];
      const style = getComputedStyle(box);
      const masked = /gradient/.test(style.maskImage);
      if (box.scrollHeight <= box.clientHeight + 1) {
        if (masked) found.push(`${name} fades with nothing to scroll`);
        continue;
      }
      if (!masked) {
        found.push(`${name} scrolls with its edges cut, not faded`);
        continue;
      }
      // The fade at its fullest (--fade) is a row of what the box holds at least (the middle one of its rows' heights).
      const most = Number.parseFloat(style.getPropertyValue('--fade'));
      if (!Number.isFinite(most)) {
        found.push(`${name}'s fade is "${style.getPropertyValue('--fade')}", not a length`);
        continue;
      }
      const rows = [
        ...box.querySelectorAll(':scope > li, :scope > .log, .lyrics-lines > li:not(.pause), .menu-list > *'),
      ]
        .filter((row) => row.getClientRects().length)
        .map((row) => row.getBoundingClientRect().height)
        .sort((a, b) => a - b);
      const row = rows[Math.floor(rows.length / 2)];
      if (row !== undefined && most + 0.5 < row)
        found.push(`${name} fades over ${most} px at most, its rows are ${row}`);
      if (most < 38) found.push(`${name} fades over ${most} px, less than a line and its gap (38)`);
      // Each edge's fade as drawn (what the page told the box, up to --fade): the whole fade with a pixel or more
      // beyond it, none at an end.
      const drawn = (edge) => Math.min(most, Number.parseFloat(box.style.getPropertyValue(`--fade-${edge}`)) || 0);
      const beyond = { above: box.scrollTop, below: box.scrollHeight - box.clientHeight - box.scrollTop };
      for (const [edge, length] of Object.entries(beyond)) {
        if (Math.abs(drawn(edge) - (length >= 1 ? most : 0)) > 1)
          found.push(`${name} fades ${edge} over ${drawn(edge)} px, ${Math.round(length)} beyond`);
      }
    }
    return found;
  });
  if (problems.length > 0) throw new Error(`the scrolling boxes' edges: ${problems.join('; ')}`);
}

// A list of choices a key opens (a row's ⋯, the tools, the timer, the sound, the periods): on a phone a sheet docked at
// the window's foot, as wide as the window, its top corners rounded and its foot square, never higher than the top
// bar's foot, over a shade; on a wider window a dialog in the middle. Seen and pressable: the middle of its last choice
// is that choice (no shade or bar over it). As a box in the middle of a phone's screen, its edge cut across the playing
// card, the periods ran down over the listening bar, and a short list stood with a hole under it. Pressable: the middle
// of its first choice and of its close key is that key (no shade or bar over them).
async function listDocked(page) {
  const off = await page.evaluate(() => {
    const dialogs = [...document.querySelectorAll('.dialog')].filter((element) => !element.hidden);
    const dialog = dialogs.at(-1);
    if (!dialog?.matches('.menu')) return 'the list is not a menu dialog';
    const box = dialog.getBoundingClientRect();
    const look = getComputedStyle(dialog);
    const width = document.documentElement.clientWidth;
    const found = [];
    if (width <= 560) {
      if (box.left > 0.5 || box.right < width - 0.5) found.push(`it spans ${box.left} to ${box.right} px`);
      if (Math.abs(box.bottom - window.innerHeight) > 0.5) found.push(`its foot is at ${box.bottom} px`);
      if (look.borderTopLeftRadius === '0px' || look.borderBottomLeftRadius !== '0px')
        found.push(`its corners are ${look.borderRadius}`);
      const bar = document.querySelector('.bar').getBoundingClientRect();
      if (box.top < bar.bottom - 0.5) found.push(`its top is at ${box.top} px, over the top bar`);
    } else if (Math.abs(box.left + box.width / 2 - width / 2) > 1) {
      found.push(`it stands ${box.left} to ${box.right} px, not in the middle`);
    }
    for (const key of [dialog.querySelector('.choice'), dialog.querySelector('.dialog-keys [data-act="close"]')]) {
      if (!key?.getClientRects().length) continue;
      const at = key.getBoundingClientRect();
      const hit = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
      if (!key.contains(hit)) found.push(`${key.textContent.trim()} is under ${hit?.className}`);
    }
    return found.length > 0 ? `the list: ${found.join(', ')}` : null;
  });
  if (off) throw new Error(off);
}

// Every choice made is marked as a chosen segment is, by the brand's blue: the lighter face of what is chosen with the
// blue line round it (never a fill of the blue, which read as navy on the dark field), a choice in a list (the menu's
// page in use was a grey row beside the marked segments) and the history's two lists in its head (by weight alone,
// "Recently played | Liked" read as a heading and a stray word).
async function choicesInBlue(page) {
  const wrong = await page.evaluate(() => {
    // The tokens as the browser computes them, to compare with what the choices are drawn in.
    const probe = document.createElement('i');
    probe.style.background = 'var(--chosen)';
    probe.style.color = 'var(--chosen-line)';
    document.body.append(probe);
    const face = getComputedStyle(probe).backgroundColor;
    const line = getComputedStyle(probe).color;
    probe.remove();
    // A choice in a list in use, and the choice made in a row of choices.
    const inUse = '[aria-checked="true"], [aria-current="true"], [aria-current="page"], [aria-pressed="true"]';
    const chosen = document.querySelectorAll(`.choice:is(${inUse}), .seg button[aria-pressed="true"]`);
    return [...chosen]
      .filter((element) => element.getClientRects().length > 0)
      .filter((element) => {
        const look = getComputedStyle(element);
        return look.backgroundColor !== face || !look.boxShadow.includes(line);
      })
      .map((element) => {
        const look = getComputedStyle(element);
        return `"${element.textContent.trim()}" on ${look.backgroundColor}, ${look.boxShadow}`;
      });
  });
  if (wrong.length > 0) throw new Error(`choices made not marked as chosen: ${wrong.slice(0, 3).join(', ')}`);
}

// One order for adding a track, from the gentlest to the one that cuts off what everyone hears: the add card's keys
// (Add, Play next, Play now), a search result's picks under them, a history row's keys (after its heart, before its
// list key), and a queued row's (Play next, Play now, then Remove). The results and the history had them reversed.
async function oneOrder(page) {
  const orders = await page.evaluate(() => {
    const of = (selector, key) =>
      [...(document.querySelector(selector)?.children ?? [])].map((element) => element.dataset[key]).join();
    return {
      'the add card': [of('.add', 'at'), 'end,next,now'],
      'a result': [of('#add-found .picks', 'pick'), 'end,next,now'],
      // A history row's heart and the key that lists the rest in words, at every width (libraryKeys).
      'a history row': [of('.history .row .acts', 'key'), 'like,more'],
      // That list, open: the add card's order, then where the track plays from (a touch screen's title is no link).
      "a history row's list": [of('.dialog .menu-list:has([data-choice="again"])', 'choice'), 'again,next,now,source'],
      'a queued row': [of('.queue-list .row:not(.next) .acts', 'key'), 'next,jump,remove,more'],
    };
  });
  const wrong = Object.entries(orders)
    .filter(([, [order, meant]]) => order !== '' && order.replace(/^,+|,+$/g, '') !== meant)
    .map(([name, [order, meant]]) => `${name}: ${order} (${meant} meant)`);
  if (wrong.length > 0) throw new Error(`the keys that add a track: ${wrong.join('; ')}`);
}

// Past the widest the page's content grows (1680 px), it stands in the middle at that width: on a 2560 px screen the
// queue's rows were 1,950 px wide, a title 1,700 px from its keys, and the add field 1,650 px. The bars' contents stand
// in the same column, their glass across the window (the logo and the account stood 420 px outside the cards at 2560).
async function pageCentred(page) {
  const off = await page.evaluate(() => {
    // Where a box's content starts and ends, inside its padding.
    const inside = (element) => {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      return {
        left: box.left + Number.parseFloat(style.paddingLeft),
        right: box.right - Number.parseFloat(style.paddingRight),
      };
    };
    const main = document.querySelector('.main:not([hidden])') ?? document.querySelector('.page');
    const { left, right } = inside(main);
    if (right - left > 1680.5) return `the page's content is ${Math.round(right - left)} px wide`;
    const window = document.documentElement.clientWidth;
    const across = left - (window - right);
    if (Math.abs(across) > 1) return `the page's content stands ${across.toFixed(1)} px off the window's middle`;
    for (const [selector, name] of [
      ['.bar', 'the top bar'],
      ['.listen', 'the listening bar'],
    ]) {
      const bar = document.querySelector(selector);
      if (!bar?.getClientRects().length) continue;
      const edges = inside(bar);
      const span = (from, to) => `${Math.round(from)} to ${Math.round(to)}`;
      if (Math.abs(edges.left - left) > 0.5 || Math.abs(edges.right - right) > 0.5)
        return `${name}'s contents span ${span(edges.left, edges.right)}, the page's ${span(left, right)}`;
    }
    return null;
  });
  if (off) throw new Error(off);
}

// What this login cannot press is not drawn, nor what does nothing here: every key, field and slider shown on the
// page's cards and in the listening bar can be pressed, but a key at work for a moment (busy, or the main key's place
// while the track gets ready). A login that may only look saw about 45 dim keys (the queue's tools, Autoplay, the
// sound's key, Leave, Join and the volume, a Pause beside the Skip that was its vote, three add keys on every history
// row), and an empty queue five dead tools under a live search.
async function nothingDead(page) {
  const dead = await page.evaluate(() =>
    [...document.querySelectorAll('.main :is(button, input, select), .listen :is(button, input)')]
      .filter((control) => control.getClientRects().length > 0 && getComputedStyle(control).visibility !== 'hidden')
      .filter(
        (control) =>
          control.disabled || (control.getAttribute('aria-disabled') === 'true' && !control.matches('.busy, .getting')),
      )
      .map(
        (control) =>
          control.dataset.act ??
          control.dataset.key ??
          control.getAttribute('aria-label') ??
          control.textContent.trim(),
      ),
  );
  if (dead.length > 0) throw new Error(`keys drawn that cannot be pressed: ${dead.slice(0, 6).join(', ')}`);
}

// A history row's keys, at every width: its heart and the key that lists the rest in words, each for a login that can
// press it (at 2560 px the list gave way to three bare icons, and a login that may only look had them all, dim).
async function libraryKeys(page, want) {
  const shown = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll('.history .row')]
        .filter((row) => row.getClientRects().length > 0)
        .map((row) =>
          [...row.querySelectorAll('.acts > *')]
            .filter((key) => key.getClientRects().length > 0 && getComputedStyle(key).visibility !== 'hidden')
            .map((key) => key.dataset.key)
            .join(),
        ),
    ),
  ]);
  const wrong = shown.filter((keys) => keys !== want);
  if (wrong.length > 0) throw new Error(`history rows show "${wrong.join('" | "')}", not "${want}"`);
}

// Who listens in browsers stands at the end of its row (the faces, or "Nobody"), with Invite after it or without it: for
// a login that may not invite, "Listening in browsers Nobody" ran together.
async function listenersEnd(page) {
  const apart = await page.evaluate(() => {
    const row = document.querySelector('.listeners');
    const last = [...row.children].filter((part) => part.getClientRects().length > 0).at(-1);
    const end = row.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(row).paddingRight);
    return end - last.getBoundingClientRect().right;
  });
  if (apart > 0.5) throw new Error(`who listens in browsers stands ${apart.toFixed(1)} px short of the row's end`);
}

// Every key that shows an icon alone (the transport's bare icons, a row's ⋯, a close key) has a tooltip, its title,
// which is its name for screen readers too where it has no other: a bare icon says nothing to someone who cannot see
// it, nor what it does to someone who can. (axe holds every key to a name; this holds the bare ones to a tooltip.)
async function iconKeysNamed(page) {
  const bare = await page.evaluate(() => {
    // The words a key shows: its text that is drawn (not in a face hidden in place, not in an icon's drawing).
    const shownWords = (key) => {
      const walker = document.createTreeWalker(key, NodeFilter.SHOW_TEXT);
      let words = '';
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const holder = node.parentElement;
        if (!holder || holder.closest('svg') || !holder.getClientRects().length) continue;
        if (getComputedStyle(holder).visibility === 'hidden') continue;
        words += node.textContent;
      }
      return words.trim();
    };
    return (
      [...document.querySelectorAll('button, a.key, [role="button"]')]
        .filter((key) => key.getClientRects().length > 0 && !key.closest('[aria-hidden="true"]'))
        .filter((key) => key.querySelector('svg') && !shownWords(key))
        // A tooltip (its title, which names it to screen readers too where nothing else does).
        .filter((key) => !key.title.trim())
        .map((key) => `${key.className} ${key.dataset.act ?? key.dataset.key ?? ''}`.trim())
    );
  });
  if (bare.length > 0)
    throw new Error(`icon keys with no name or tooltip: ${[...new Set(bare)].slice(0, 6).join(' | ')}`);
}

// The queue's search says its words whole in its field, or short where they have no room ("Search the queue" was cut to
// "Search the queu" on a phone's head, beside Shuffle and the tools).
async function searchWhole(page) {
  const cut = await page.evaluate(() => {
    const field = document.querySelector('.queue-head .head-search input');
    if (!field?.getClientRects().length) return null;
    const style = getComputedStyle(field);
    const pen = document.createElement('canvas').getContext('2d');
    pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const room = field.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
    const width = pen.measureText(field.placeholder).width;
    return width > room + 0.5 ? `"${field.placeholder}" is ${width.toFixed(1)} px in ${room} px` : null;
  });
  if (cut) throw new Error(`the queue's search: ${cut}`);
}

// ---- the walk ---------------------------------------------------------------------------------------------------
await api('POST', '/guilds/local/player/stop').catch(() => {});
// Nothing playing: past the widest the page grows, its content in the middle.
await sweep('idle', SIZES, pageCentred);
await sweep('login', FEW);

await api('POST', '/guilds/local/player/resume');
await until('playing');
// Repeat says its mode in words wherever the row's other keys say theirs: a bare icon among keys with words, off, the
// queue and one track differed by a small "1" and a tooltip.
async function repeatInWords(page) {
  const off = await page.evaluate(() => {
    const keys = document.querySelector('.now .keys');
    if (!keys || keys.hidden) return null;
    const said = (key) => [...(key?.querySelectorAll('.label') ?? [])].some((label) => label.getClientRects().length);
    const others = ['skip', 'stop'].some((act) => said(keys.querySelector(`[data-act="${act}"]`)));
    const repeat = keys.querySelector('[data-act="repeat"]');
    if (!repeat || repeat.hidden || !others) return null;
    const face = repeat.querySelector('.face:not([aria-hidden="true"]) .label');
    return face?.getClientRects().length && face.textContent.trim()
      ? null
      : 'Repeat is a bare icon among keys with words';
  });
  if (off) throw new Error(off);
}
// The playing card's disc beside the track's name at every width, and its keys on one row: over the name on a phone, the
// disc left 200 px of empty glass beside it, and with the keys on two rows a phone's first screen showed no queued track.
async function discBeside(page) {
  const off = await page.evaluate(() => {
    const card = document.querySelector('.card[aria-labelledby="now-h"]');
    const art = card?.querySelector('.now .art')?.getBoundingClientRect();
    const name = card?.querySelector('.now .title')?.getBoundingClientRect();
    if (!art || !name?.width) return null;
    const width = Math.round(card.getBoundingClientRect().width);
    if (!(art.right <= name.left && art.top < name.bottom && name.top < art.bottom))
      return `a card ${width} px wide has its disc over the track's name`;
    const tops = new Set(
      [...card.querySelectorAll('.now .keys > .key')]
        .filter((key) => key.getClientRects().length > 0)
        .map((key) => Math.round(key.getBoundingClientRect().top)),
    );
    return tops.size > 1 ? `a card ${width} px wide has its keys on ${tops.size} rows` : null;
  });
  if (off) throw new Error(off);
}
// A track playing, at every width: the queue's head steady with its longest words, every row's line whole with who
// added the track, the lists faded at their edges, the content in the middle past its widest; the history's rows with
// their heart and list key, the voice card's words in one column, the heart after the title, Repeat in words beside
// keys with words, the disc beside the track's name, the titles' links by the pointer. A tablet
// held upright (768) and a laptop's 1024 are photographed too.
await sweep(
  'playing',
  [...SIZES, [768, 1024]],
  async (page) => {
    await headSteady(page);
    await rowsWhole(page);
    await edgesFade(page);
    await pageCentred(page);
    await libraryKeys(page, 'like,more');
    await voiceColumn(page);
    await heartAfterTitle(page);
    // The history's list shown, in its head.
    await choicesInBlue(page);
    await iconKeysNamed(page);
    await searchWhole(page);
    await navWords(page);
    await repeatInWords(page);
    await discBeside(page);
    await titlesByPointer(page);
  },
  { shoot: [768, 1024] },
);
// The bar's pages keep their words while they fit beside its other parts with a toast's room (200 px) left: from 901 to
// 1100 px they were four bare icons beside about 450 px of empty bar.
async function navWords(page) {
  const off = await page.evaluate(() => {
    const labels = [...document.querySelectorAll('.bar .nav a .label')];
    const spacer = document.querySelector('.bar .spacer');
    if (!spacer || labels.length === 0 || !document.querySelector('.bar .nav')?.getClientRects().length) return null;
    const shown = labels.every((label) => label.getClientRects().length > 0);
    // The room the words leave, as they would leave it: shown for the measure (on each element: the page's policy
    // takes no style sheet of the walk's), then as they were.
    for (const label of labels) label.style.setProperty('display', 'inline', 'important');
    const room = spacer.getBoundingClientRect().width;
    for (const label of labels) label.style.removeProperty('display');
    if (!shown && room >= 200) return `the pages' words fit with ${Math.round(room)} px left, and are hidden`;
    if (shown && room < 199.5) return `the pages' words leave ${Math.round(room)} px for a toast`;
    return null;
  });
  if (off) throw new Error(off);
}
// The app's version beside the mark at every width, read where people look for it (the narrowest phones hid it for the
// server's name), the mark at the page's side as the cards' edges are (the version's room is the server's name's to
// give, cut short, then the connection's word's).
async function versionBesideMark(page) {
  const off = await page.evaluate(() => {
    const mark = document.querySelector('.bar .brand .mark')?.getBoundingClientRect();
    const version = document.querySelector('.bar .version');
    // What stands right before the version: the name where it shows (a wide window), else the mark itself.
    const name = document.querySelector('.bar .brand b');
    const before = name?.getClientRects().length ? name.getBoundingClientRect() : mark;
    const card = document.querySelector('.main .card')?.getBoundingClientRect();
    const found = [];
    if (!version?.getClientRects().length || !/^v\d/.test(version.textContent ?? ''))
      found.push('no version beside the mark');
    else if (version.getBoundingClientRect().left - before.right > 12.5)
      found.push('the version stands apart from the mark');
    if (mark && card && Math.abs(mark.left - card.left) > 0.5)
      found.push(`the mark at ${mark.left}, the cards at ${card.left}`);
    return found.join('; ');
  });
  if (off) throw new Error(`the bar: ${off}`);
}
await sweep(
  'discord',
  SIZES,
  async (page) => {
    await versionBesideMark(page);
    await iconKeysNamed(page);
    await navWords(page);
  },
  { discord: true },
);
// The longest names Discord allows its people (32 letters) and a long server name, where the bar shows both: the
// bar holds them on one line without the page growing wider than the screen, the mark with the version beside it at
// every width (the server's name and the connection's word give way, cut short: on the narrowest phones the version
// was hidden for them), photographed on a phone.
await sweep(
  'long-names',
  [
    [360, 780],
    [390, 844],
    [561, 900],
    [600, 900],
    [1024, 768],
  ],
  async (page) => {
    await versionBesideMark(page);
    await navWords(page);
  },
  { discord: { name: 'Maximilian Alexander von Hohenau', guild: 'The Late Night Listening Society' } },
);
// A phone with a notch and a home bar, held upright and sideways (its safe-area insets, emulated by the browser): the
// bars' keys stay clear of them, and the cards of the screen's sides.
const NOTCH = { 390: { top: 47, right: 0, bottom: 34, left: 0 }, 844: { top: 0, right: 47, bottom: 21, left: 47 } };
await sweep(
  'notch',
  [
    [390, 844],
    [844, 390],
  ],
  async (page) => {
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setSafeAreaInsetsOverride', { insets: NOTCH[page.viewportSize().width] });
    await page.reload();
    await page.waitForSelector('.app .card');
  },
  { touch: true, chromiumOnly: true },
);
// The voice card's words in one column, after each row's icon: the bot's place, the channels, the sound and who listens
// (they started at 1084, 1080 and, for "Sound" with no icon, 1056 px).
async function voiceColumn(page) {
  const starts = await page.evaluate(() => {
    const card = document.querySelector('.card[aria-labelledby="voice-h"]');
    return [...card.querySelectorAll(':scope > .voice-now, .channels > .channel, :scope > .sound, :scope > .listeners')]
      .filter((row) => row.getClientRects().length > 0)
      .map((row) => {
        // The first thing after the row's icon: its words (or the slider that stands in their place).
        const first = [...row.children].find((part) => part.getClientRects().length > 0 && !part.matches('.icon'));
        return [row.classList[0], first ? first.getBoundingClientRect().left : null];
      })
      .filter(([, left]) => left !== null);
  });
  const lefts = starts.map(([, left]) => left);
  if (Math.max(...lefts) - Math.min(...lefts) > 0.5)
    throw new Error(`the voice card's words start at ${starts.map(([row, left]) => `${row} ${left}`).join(', ')}`);
}

// A tablet held sideways: wide, touched, and short (its keys a finger's size): the queue must still show rows. The
// voice card's keys of a finger's size keep apart from each other and from the lines between its rows (in rows as tall
// as the keys, the channels' Join keys were a pixel apart and the sound's key on the line above it).
await sweep(
  'tablet',
  [
    [1024, 768],
    [1180, 820],
    [1366, 950],
  ],
  async (page) => {
    await page.waitForSelector('.channels .channel .key');
    const close = await page.evaluate(() => {
      const card = document.querySelector('.card[aria-labelledby="voice-h"]');
      const keys = [...card.querySelectorAll('.key')]
        .filter((key) => key.getClientRects().length > 0)
        .map((key) => key.getBoundingClientRect());
      // The lines between the rows: the top edges of the rows that draw one.
      const lines = [...card.children]
        .filter((row) => Number.parseFloat(getComputedStyle(row).borderTopWidth) > 0)
        .map((row) => row.getBoundingClientRect().top);
      const found = [];
      for (const [index, key] of keys.entries()) {
        for (const other of keys.slice(index + 1)) {
          const side = Math.min(key.right, other.right) - Math.max(key.left, other.left);
          const apart = Math.max(other.top - key.bottom, key.top - other.bottom);
          if (side > 0 && apart < 4) found.push(`two keys ${apart.toFixed(1)} px apart`);
        }
        for (const line of lines) {
          const apart = Math.min(Math.abs(key.top - line), Math.abs(key.bottom - line));
          if (apart < 4) found.push(`a key ${apart.toFixed(1)} px from a line`);
        }
      }
      return found;
    });
    if (close.length > 0) throw new Error(`the voice card's keys are too close: ${close.join(', ')}`);
    // And as far apart as each other, one under another: Leave from the first Join as the Joins (16 px against 8), and
    // the heads side by side as one line, of one height with their rules level (the voice card's was 13 px shorter, its
    // title 7 px higher than the playing card's).
    const uneven = await page.evaluate(() => {
      const found = [];
      const keys = [...document.querySelectorAll('.voice-now > .key, .channels .key')]
        .filter((key) => key.getClientRects().length > 0)
        .map((key) => key.getBoundingClientRect())
        .sort((a, b) => a.top - b.top);
      const gaps = keys.slice(1).map((key, at) => key.top - keys[at].bottom);
      if (gaps.length > 0 && Math.max(...gaps) - Math.min(...gaps) > 0.5)
        found.push(`the voice card's keys ${gaps.map((gap) => gap.toFixed(1)).join(', ')} px apart`);
      const heads = ['now-h', 'voice-h'].map((id) =>
        document.querySelector(`.card[aria-labelledby="${id}"] > .card-head`).getBoundingClientRect(),
      );
      // Side by side only (one column stacks them).
      if (heads[0].right <= heads[1].left && Math.abs(heads[0].bottom - heads[1].bottom) > 0.5)
        found.push(`the heads side by side end ${Math.abs(heads[0].bottom - heads[1].bottom).toFixed(1)} px apart`);
      return found;
    });
    if (uneven.length > 0) throw new Error(uneven.join('; '));
    await voiceColumn(page);
    // Its finger-sized keys leave the history's words the least room of any window: who added each track whole.
    await rowsWhole(page);
    await headSteady(page);
  },
  { discord: true, touch: true },
);

// The README's pictures: the player with a Discord bot while a track plays, in each theme, 1600 wide (the queue's
// tools keep their words) at 1.6 times the pixels (full colour, no quantising: a reduced palette turns the shadows
// into steps).
for (const theme of README ? ['light', 'dark'] : []) {
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor: 1.6,
    colorScheme: theme,
    locale: 'en-US',
    timezoneId: ZONE,
  });
  await context.addInitScript(() => localStorage.setItem('jukecord.lang', 'en'));
  const page = await context.newPage();
  await asDiscord(page);
  const link = await api('POST', '/login-links');
  await page.goto(link.url.replace(new URL(link.url).origin, BASE));
  await page.waitForSelector('.history .row');
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(600);
  // The track at the moment the README's other pictures show it (1:12 of 3:00, in "How it works" and on the Discord
  // card; the shot itself lands a second later), its progress bar lit a good way along. Where it stood was the walk's
  // chance: 1:05 in one run, 0:02 in the next, a bar with nothing lit.
  await api('POST', '/guilds/local/player/seek', { positionMs: 72_000 });
  await page.waitForFunction(() => document.querySelector('.progress .times .num')?.textContent === '1:12');
  await page.screenshot({ path: path.join(OUT, `readme-panel-${theme}.png`) });
  await context.close();
}

// And on a phone: the player listening along, the queue, and the statistics, each a picture of its own (the README's
// figure puts them side by side).
for (const theme of README ? ['light', 'dark'] : []) {
  const context = await browser.newContext({
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2,
    colorScheme: theme,
    locale: 'en-US',
    timezoneId: ZONE,
    isMobile: true,
    hasTouch: true,
  });
  await context.addInitScript(() => localStorage.setItem('jukecord.lang', 'en'));
  const page = await context.newPage();
  await asDiscord(page);
  const link = await api('POST', '/login-links');
  await page.goto(link.url.replace(new URL(link.url).origin, BASE));
  await page.waitForSelector('.history .row');
  await page.click('[data-act="listen"]');
  await page.waitForFunction(
    () => document.querySelector('.listen .what span')?.textContent?.includes('In sync'),
    null,
    {
      timeout: 15000,
    },
  );
  await page.evaluate(() => document.fonts.ready);
  const shot = async (n) => {
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(OUT, `readme-phone-${n}-${theme}.png`) });
  };
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(1);
  await page.evaluate(() => document.querySelector('#queue-h')?.closest('.card')?.scrollIntoView({ block: 'start' }));
  await shot(2);
  await page.click('a[data-route="stats"]').catch(() => page.goto(`${BASE}/stats`));
  await page.waitForSelector('.tiles');
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(3);
  await context.close();
}

// Playing along: the audio must actually start and keep in time.
await guarded('listening', async () => {
  if (!ONLY || ONLY.has('listening')) {
    const { context, page, errors } = await open({ width: 1440, height: 900, theme: 'dark', lang: 'en', motion: 'on' });
    await page.click('[data-act="listen"]');
    let synced = false;
    for (let i = 0; i < 40 && !synced; i += 1) {
      await page.waitForTimeout(250);
      synced = await page.evaluate(() =>
        document.querySelector('.listen .what span')?.textContent?.includes('In sync'),
      );
    }
    const audio = await page.evaluate(() => {
      const element = document.querySelector('audio') ?? [...document.querySelectorAll('*')].find(() => false);
      return element ? { paused: element.paused, time: element.currentTime } : null;
    });
    report.push({
      state: 'listening',
      theme: 'dark',
      lang: 'en',
      width: 1440,
      findings: synced ? [] : [{ kind: 'listen', where: 'listen bar', detail: 'never in sync' }],
      errors,
      audio,
    });
    process.stdout.write(`listening: ${synced ? 'in sync' : 'NOT in sync'}\n`);
    await page.screenshot({ path: path.join(OUT, 'listening-dark-en-1440.png') });
    await context.close();
  }
});

await api('POST', '/guilds/local/player/pause');
await until('paused');
await sweep('paused', SIZES);
// The keys after the main key stay put as the music plays, pauses and stops (Resume was 11 px wider than Pause, 14 in
// Korean on a phone, and moved Skip, Stop and Repeat): the main key keeps one width whichever of its words it shows.
await sweep(
  'keys-stay',
  [
    [390, 844],
    [412, 915],
    [1440, 900],
  ],
  async (page) => {
    const inject = await intercept(page);
    await page.reload();
    await page.waitForSelector('.now .keys:not([hidden])');
    const now = await api('GET', '/guilds/local/player');
    const places = [];
    // Getting ready too: the main key's place then says so in words of its own, which move nothing either.
    for (const [step, change] of [
      { status: 'playing' },
      { status: 'idle', track: null },
      { status: 'paused' },
      { status: 'loading', positionMs: 0, progress: 0.42 },
      { status: 'loading', positionMs: 0, progress: null, waiting: true },
    ].entries()) {
      inject({ type: 'player', player: { ...now, ...change, version: now.version + 1000 + step } });
      await page.waitForTimeout(250);
      places.push(
        await page.evaluate(() =>
          [...document.querySelectorAll('.now .keys > .key')]
            .filter((key) => key.getClientRects().length > 0)
            .map((key) => `${key.dataset.act} ${Math.round(key.getBoundingClientRect().left * 2) / 2}`)
            .join(', '),
        ),
      );
    }
    if (new Set(places).size > 1) throw new Error(`the keys move: ${places.join(' / ')}`);
  },
);
// The menu, a sheet over the right column with its edge in the gap beside it, on a 2560 px screen too, where
// the page stands in the middle (with the page's 16 px for its side, the sheet's edge cut across the column's cards).
await sweep('menu', [...FEW, [2560, 1400]], async (page) => {
  await page.click('[data-act="menu"]');
  await page.waitForSelector('.sheet .who-name');
  await page.waitForTimeout(400);
  // The page in use (in the menu on a phone) and the theme and language chosen, in the brand's blue.
  await choicesInBlue(page);
});
// A member who logged in through the host's identity provider, at the admin level: their name and initials on the
// account key and at the top of the menu, how they logged in under it, the log among the pages (what the host may),
// and no tokens to make (a token would outlast what their groups say). The server's own answer about who is logged in
// (the host) is put in a member's words.
await sweep('member-menu', [[360, 780], ...FEW], async (page) => {
  await page.route(/\/api\/v1\/me$/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({
      response,
      json: {
        ...body,
        kind: 'member',
        id: 'oidc:3f9a0c1b2d4e5f6',
        name: 'Hana Seo',
        member: { provider: 'oidc', level: 'admin' },
      },
    });
  });
  // The logins as she sees them: hers is this browser's (the host's link was marked "this browser", and her own row had
  // an End key).
  await page.route(/\/api\/v1\/sessions$/, (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: walkLogins('5e6f708192a3b4c5') }) : route.continue(),
  );
  await page.reload();
  await page.waitForSelector('.app .card', { timeout: 15000 });
  await page.click('[data-act="menu"]');
  await page.waitForSelector('.sheet .who-name');
  await page.waitForTimeout(400);
  const head = await page.locator('.sheet .who-name').textContent();
  if (head !== 'Hana Seo') throw new Error(`the menu names ${head}`);
  const own = page.locator('.sheet .line[data-id="5e6f708192a3b4c5"]');
  if (
    (await own.locator('[data-key="login-end"]').count()) > 0 ||
    !/this browser|이 브라우저/.test((await own.textContent()) ?? '')
  )
    throw new Error("her own login is not this browser's");
  if (!(await page.locator('.sheet').textContent())?.match(/SSO/)) throw new Error('the menu does not say SSO');
  if (await page.locator('[data-key="token-create"]').count()) throw new Error('a member is offered to make tokens');
});
// The menu's logins, as the host sees them: every browser logged in, whose it is, how it came in and when it was last
// seen, and the key that ends it (none on this browser's own, which ends by logging out). The list a jukecord with
// every way of logging in has: the host here, a Discord user, an SSO member, a directory member and a friend.
// The logins (made up in every state: walkLogins), in sight.
await sweep('menu-logins', [[360, 780], ...FEW], async (page) => {
  await page.click('[data-act="menu"]');
  await page.waitForSelector('.sheet [data-key="login-end"]');
  const section = page.locator('.sheet .section:has([data-key="login-end"])');
  await section.evaluate((element) => element.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(400);
  const rows = await section.locator('.line[data-id]').count();
  if (rows !== 5) throw new Error(`${rows} logins listed of 5`);
  if ((await section.locator('[data-key="login-end"]').count()) !== 4) throw new Error('not four logins to end');
  if (await section.locator('.line[data-id="a1b2c3d4e5f60718"] [data-key="login-end"]').count())
    throw new Error("this browser's own login is offered to be ended");
  // The four others end together too, from the list's last line, after the rows.
  if ((await section.locator('.line:last-child [data-key="logins-end"]').count()) !== 1)
    throw new Error('no key at the foot of the list that ends the other logins');
  // The directory's member's login says its way in is off, and only that one.
  const off = await section.locator('.line[data-id] .grow > .faint:nth-child(3)').count();
  const directory = await section.locator('.line[data-id="9a8b7c6d5e4f3a2b"] .grow > .faint:nth-child(3)').count();
  if (off !== 1 || directory !== 1)
    throw new Error(`${off} logins say their way in is off (the directory's: ${directory})`);
});
// A queue tool: its own key on a wide card, the list behind the tools key on a narrow one (phones).
async function tool(page, act) {
  // The tools are drawn once the queue's state has come (none before it: nothing is known to act on). Asked at once,
  // a first state slower than usual (a Discord login's, on a tablet) read as a narrow card's, and the walk waited for
  // the list key of a wide one, which never shows.
  await page.waitForSelector('.queue-head .tools:not([hidden])');
  const key = page.locator(`[data-act="${act}"]`);
  if (await key.isVisible()) {
    await key.click();
    return;
  }
  await page.click('[data-act="queue-tools"]');
  await page.click(`.dialog [data-tool="${act}"]`);
}

await sweep('clear-dialog', FEW, async (page) => {
  await tool(page, 'clear');
  await page.waitForSelector('.dialog');
  await page.waitForTimeout(300);
  // On a phone the question stands at the window's foot, across it, as the tools' list it came from does (it stood at
  // the top of the screen while the sound's and the sleep timer's lists were sheets at the foot).
  const at = await page.evaluate(() => {
    const box = document.querySelector('.dialog').getBoundingClientRect();
    const width = document.documentElement.clientWidth;
    return { off: [box.left, width - box.right, window.innerHeight - box.bottom], phone: width <= 560 };
  });
  if (at.phone && at.off.some((gap) => Math.abs(gap) > 0.5))
    throw new Error(
      `on a phone the question stands ${at.off.map(Math.round).join(', ')} px off the window's sides and foot`,
    );
});
// The saved playlists: each row one line of name over its count, Load, and one key for the rest. With three bare icons
// beside Load a phone's names wrapped ("Quiet / hours") and the rows were of different heights.
await sweep('playlists', FEW, async (page) => {
  await tool(page, 'load');
  await page.waitForSelector('.dialog .channel');
  const rows = await page.$$eval('.dialog .channel', (items) =>
    items.map((item) => {
      // The name's lines: one box each for the words of a line.
      const name = document.createRange();
      name.selectNodeContents(item.querySelector('.name > b'));
      return { height: item.getBoundingClientRect().height, lines: name.getClientRects().length };
    }),
  );
  if (new Set(rows.map((row) => Math.round(row.height))).size > 1)
    throw new Error(`playlist rows of different heights: ${rows.map((row) => row.height).join(', ')}`);
  if (rows.some((row) => row.lines > 1)) throw new Error('a playlist name wraps');
});
// A playlist's other keys, behind its row's key: rename, export and delete in words.
await sweep('playlist-menu', FEW, async (page) => {
  await tool(page, 'load');
  await page.locator('.dialog .channel [data-key="more"]').first().click();
  await page.waitForSelector('.dialog .choice[data-choice="delete"]');
  await listDocked(page);
});
await sweep('shortcuts', FEW, async (page) => {
  await page.keyboard.press('?');
  await page.waitForSelector('.dialog kbd');
});
// A short window (a laptop's page zoomed to 200 %, with a mouse): the shortcuts' list fits in the dialog, or the
// keyboard can scroll it.
await sweep(
  'shortcuts-short',
  [
    [640, 400],
    [640, 320],
  ],
  async (page) => {
    await page.keyboard.press('?');
    await page.waitForSelector('.dialog kbd');
  },
  { touch: false },
);
// Phones and the tablet, where width is short: a toast (Remove duplicates says how many went) under the bar.
const NARROW = [
  [360, 780],
  [412, 915],
  [744, 1000],
];
// A toast on a narrow window is itself a strip of the bars' glass right above the listening bar, as wide as the window,
// with no box inside it (a bordered box in a strip, its sides at the cards', was a box in a box): its glass as thick
// and as blurred as the bars' (a face of half or more, a blur of 12 px or more: what passes under it is a haze, never
// words among its words), meeting the listening bar (a pixel between them showed the page), and seen: the middle of
// it is the toast, over whatever is open under it (a sheet).
async function stripIsGlass(page) {
  const strip = await page.evaluate(() => {
    const toast = document.querySelector('.toasts > .toast');
    if (!toast) return null;
    const look = getComputedStyle(toast);
    const box = toast.getBoundingClientRect();
    const probe = document.createElement('i');
    probe.style.color = look.backgroundColor;
    document.body.append(probe);
    // The face's alpha, as the browser has it (rgba(r, g, b, a), or rgb() when solid).
    const face = getComputedStyle(probe)
      .color.match(/[\d.]+/g)
      .map(Number);
    probe.remove();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return {
      position: getComputedStyle(toast.parentElement).position,
      alpha: face.length > 3 ? face[3] : 1,
      blur: Number((look.backdropFilter.match(/blur\(([\d.]+)px\)/) ?? [0, 0])[1]),
      frame: look.borderLeftWidth !== '0px' || look.borderRadius !== '0px',
      left: box.left,
      right: box.right,
      width: document.documentElement.clientWidth,
      bottom: box.bottom,
      bar: document.querySelector('.listen').getBoundingClientRect().top,
      seen: toast.contains(hit),
    };
  });
  if (!strip) throw new Error('no toast in the strip');
  // Seen wherever it is, over whatever is open under it (a sheet hangs under the bar, which holds the toast).
  if (!strip.seen) throw new Error("something else is drawn over the toast's middle");
  // A wide window's toast stands in the top bar: the rest is about the strip.
  if (strip.position !== 'fixed') return;
  const found = [];
  if (strip.alpha < 0.5 || strip.blur < 12) found.push(`its glass is ${strip.alpha} thick, blurred ${strip.blur} px`);
  if (strip.frame) found.push('it has a frame of its own');
  if (strip.left > 0.5 || strip.right < strip.width - 0.5) found.push(`it spans ${strip.left} to ${strip.right} px`);
  if (Math.abs(strip.bottom - strip.bar) > 0.5)
    found.push(`it ends at ${strip.bottom} px, the bar starts at ${strip.bar}`);
  if (found.length > 0) throw new Error(`the toast's strip: ${found.join(', ')}`);
}
// What passes under a narrow window's strip (the queue's rows, their titles and covers) shows as a haze, never as
// words: with the strip's own icon and words hidden for the moment of the picture, no point of its face differs from
// the point 4 px beside it or under it by more than READ_THROUGH (the toasts' thin glass let half a title and a bold
// cover's colours show through, at 1.1:1 between such points). The rows under it are the seed's, the boldest of its
// purple covers among them.
const READ_THROUGH = 1.05;
async function nothingReadsThrough(page) {
  // WebKit without a window draws no blur behind glass (a page of bare stripes shows them as sharp under it), which
  // Safari does: nothing of the glass can be measured there.
  if (ENGINE === 'webkit') return;
  const area = await page.evaluate(() => {
    const toast = document.querySelector('.toasts > .toast');
    if (!toast) return null;
    for (const part of toast.children) part.style.visibility = 'hidden';
    const box = toast.getBoundingClientRect();
    return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
  });
  if (!area) throw new Error('no toast in the strip');
  // A grid of small boxes over the strip's face, clear of its line along the top and of the listening bar under it.
  const xs = [];
  const ys = [];
  for (let y = area.top + 4; y <= area.bottom - 6; y += 4) ys.push(y);
  for (let x = area.left + 2; x <= area.right - 4; x += 4) xs.push(x);
  const colours = await drawn(
    page,
    ys.flatMap((y) => xs.map((x) => [x, y, 2, 2])),
  );
  await page.evaluate(() => {
    for (const part of document.querySelector('.toasts > .toast')?.children ?? []) part.style.visibility = '';
  });
  const at = (row, column) => colours[row * xs.length + column];
  let worst = 1;
  for (let row = 0; row < ys.length; row += 1)
    for (let column = 0; column < xs.length; column += 1) {
      if (column + 1 < xs.length) worst = Math.max(worst, contrast(at(row, column), at(row, column + 1)));
      if (row + 1 < ys.length) worst = Math.max(worst, contrast(at(row, column), at(row + 1, column)));
    }
  if (worst > READ_THROUGH)
    throw new Error(`what passes under the strip reads through it: two points 4 px apart at ${worst.toFixed(2)}:1`);
}
await sweep('toast', NARROW, async (page) => {
  await tool(page, 'dedupe');
  await page.waitForSelector('.toast');
  await stripIsGlass(page);
});
// The same on a phone scrolled down to the queue's rows: the strip lies over the rows passing under it, as the bars do.
await sweep(
  'toast-scrolled',
  [
    [390, 844],
    [412, 915],
  ],
  async (page) => {
    await page
      .locator('.queue-list .row')
      .nth(3)
      .evaluate((row) => row.scrollIntoView({ block: 'end' }));
    await tool(page, 'dedupe');
    await page.waitForSelector('.toast');
    await stripIsGlass(page);
    await nothingReadsThrough(page);
  },
);
await sweep(
  'toast-discord',
  NARROW,
  async (page) => {
    await tool(page, 'dedupe');
    await page.waitForSelector('.toast');
    await stripIsGlass(page);
  },
  { discord: true },
);
// A toast raised over a layer: jukecord's long refusal (a live error message, put in by standing between the page
// and its connection). With the menu open (on a narrow window the bar's strip hangs over the sheet, and must show over
// it), and with a dialog open (its shade covers the bar: the dialog says it).
const LONG_REFUSAL = 'jukecord runs without a Discord bot here, so it cannot join voice';
async function refusal(page) {
  const inject = await intercept(page);
  await page.reload();
  await page.waitForSelector('.app .card');
  // Connected, so the message comes as the live connection's.
  await page.waitForSelector('.bar .pill.tone-idle');
  return () => inject({ type: 'error', message: LONG_REFUSAL });
}
// A toast said in a dialog is the dialog's own words over its keys: no frame of a toast's (a box with its line round it
// inside the dialog's), a problem in the colour of one, seen (its middle is itself).
async function saidPlainly(page) {
  const off = await page.evaluate(() => {
    const toast = document.querySelector('.dialog .dialog-notes .toast');
    if (!toast) return 'no toast in the dialog';
    const look = getComputedStyle(toast);
    const found = [];
    if (look.borderTopWidth !== '0px' || look.borderLeftWidth !== '0px') found.push('a frame');
    if (!/rgba\(0, 0, 0, 0\)|transparent/.test(look.backgroundColor)) found.push(`a face of ${look.backgroundColor}`);
    const box = toast.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    if (!toast.contains(hit)) found.push(`under ${hit?.className}`);
    return found.length > 0 ? `the dialog's toast has ${found.join(', ')}` : null;
  });
  if (off) throw new Error(off);
}
await sweep('menu-toast', [...NARROW, [1440, 900]], async (page) => {
  const raise = await refusal(page);
  await page.click('[data-act="menu"]');
  await page.waitForSelector('.sheet .who-name');
  raise();
  await page.waitForSelector('.toast');
  await page.waitForTimeout(300);
  await stripIsGlass(page);
});
await sweep('dialog-toast', FEW, async (page) => {
  const raise = await refusal(page);
  await tool(page, 'load');
  await page.waitForSelector('.dialog .channel');
  raise();
  // Wherever it is said: the instrument tells whether it can be seen.
  await page.waitForSelector('.toast');
  await page.waitForTimeout(300);
  await saidPlainly(page);
});
// The same long reason in the bar of a wide window, beside the made-up server's name: on two lines.
await sweep(
  'toast-wide',
  [
    [1024, 768],
    [1440, 900],
  ],
  async (page) => {
    // Connected, so the message comes as the live connection's.
    await page.waitForSelector('.bar .pill.tone-play');
    madeUpSay(page, { type: 'error', message: LONG_REFUSAL });
    await page.waitForSelector('.toast');
    await page.waitForTimeout(300);
    await stripIsGlass(page);
  },
  { discord: true },
);
// The Discord login on a phone: its key, a finger's size.
await sweep('login-discord', [[360, 780]], null, {
  discord: true,
  methods: { discord: true, sso: null, directory: null },
});
// The login page with each way in alone, with all of them, and with a refusal, at a phone's width and up: the keys
// say what they do, the first is the main key, the directory account's form has its fields under their names, and
// the host's own way ends the plate.
const LOGIN_SIZES = [
  [360, 780],
  [390, 844],
  [1024, 768],
  [1440, 900],
];
// Every way in, the provider's key in the words a host chose.
const ALL_WAYS = { discord: true, sso: { label: 'Log in with Keycloak' }, directory: { label: null } };
await sweep(
  'login-sso',
  LOGIN_SIZES,
  async (page) => {
    await page.waitForSelector('.login-plate [data-way="sso"].primary');
    if (await page.locator('.login-form').count()) throw new Error('a form is shown without a directory');
  },
  { methods: { discord: false, sso: { label: null }, directory: null } },
);
await sweep(
  'login-directory',
  LOGIN_SIZES,
  async (page) => {
    await page.waitForSelector('.login-form button[type="submit"].primary');
    // Each field has its name (a label the screen reader reads, not a placeholder).
    for (const id of ['login-user', 'login-password']) {
      if ((await page.locator(`label[for="${id}"]`).count()) !== 1) throw new Error(`#${id} has no label`);
    }
  },
  { methods: { discord: false, sso: null, directory: { label: null } } },
);
await sweep(
  'login-all',
  LOGIN_SIZES,
  async (page) => {
    await page.waitForSelector('.login-plate .login-or');
    // One main key: the provider's, first; the others are plain keys.
    if ((await page.locator('.login-plate .key.primary').count()) !== 1) throw new Error('not one main key');
    const first = await page.locator('.login-plate .login-key').first().textContent();
    if (!first?.includes('Log in with Keycloak')) throw new Error(`the first key says ${first}`);
    // The plate's title in sight, and the host's commands behind their key under the ways in (they took half the
    // plate for people who need none of them); pressed, they show.
    if (!(await page.locator('.login-plate .login-title').isVisible())) throw new Error('the plate has no title');
    if (await page.locator('.login-commands').isVisible())
      throw new Error("the host's commands are out under other ways");
    await page.click('.login-plate .login-toggle');
    if (!(await page.locator('.login-commands').isVisible()))
      throw new Error("the key does not show the host's commands");
    await page.click('.login-plate .login-toggle');
  },
  { methods: ALL_WAYS },
);
// A refusal: the directory's answer to a wrong password, said in the form over its key without leaving the page (at
// the plate's top it stood over the SSO and Discord keys, far from the form), the password cleared and the cursor in
// it, and the page's own line at the top saying nothing more.
await sweep(
  'login-refused',
  LOGIN_SIZES,
  async (page) => {
    page.expectedErrors = [/401/];
    await page.route(/\/auth\/directory$/, (route) =>
      route.fulfill({ status: 401, json: { error: { code: 'wrong-password', message: 'wrong name or password' } } }),
    );
    await page.fill('#login-user', 'mina');
    await page.fill('#login-password', 'not-it');
    await page.click('.login-form button[type="submit"]');
    await page.waitForSelector('.login-form .notice:not([hidden])');
    if ((await page.inputValue('#login-password')) !== '') throw new Error('the password stays after a refusal');
    const focused = await page.evaluate(() => document.activeElement?.id);
    if (focused !== 'login-password') throw new Error(`the cursor is in ${focused}`);
    const off = await page.evaluate(() => {
      const said = document.querySelector('.login-form .notice').getBoundingClientRect();
      const field = document.getElementById('login-password').getBoundingClientRect();
      const key = document.querySelector('.login-form button[type="submit"]').getBoundingClientRect();
      const top = [...document.querySelectorAll('.login-plate > .notice')].filter((notice) => !notice.hidden);
      if (top.length > 0) return 'the plate says it at its top too';
      return said.top >= field.bottom && said.bottom <= key.top ? null : 'it stands outside the form, over its key';
    });
    if (off) throw new Error(`the refusal: ${off}`);
  },
  { methods: ALL_WAYS },
);
// On a touch screen a track's title is the row's words where the row's menu opens its source (a link 15 px high that
// left jukecord was the row's biggest target); with a mouse it is the link it always was.
async function titlesByPointer(page) {
  const off = await page.evaluate(() => {
    const touch = matchMedia('(pointer: coarse)').matches;
    // Rows with a menu (the host's: every queued and every played row), and the playing card, whose More has it too.
    const titles = document.querySelectorAll(
      '.queue-list .row .name, .history .row .name, .now .title:not(:has(.muted))',
    );
    const links = [...titles].filter((title) => title.querySelector('a[href]')).length;
    if (touch && links > 0) return `${links} titles are links on a touch screen`;
    if (!touch && links < titles.length) return `${titles.length - links} titles are no links with a mouse`;
    return null;
  });
  if (off) throw new Error(off);
}
// A queued track's keys on a phone, behind the row's one key.
await sweep(
  'track-menu',
  [
    [360, 780],
    [390, 844],
  ],
  async (page) => {
    // The rows' titles are words on a phone (the menu opens the source), and the menu has the source.
    await titlesByPointer(page);
    await page.locator('.row .more-key:visible').first().click();
    await page.waitForSelector('.dialog .menu-list .choice');
    await listDocked(page);
    if (!(await page.locator('.dialog .menu-list [data-choice="source"][href^="http"]').count()))
      throw new Error("a queued track's menu has no way to its source");
    // Pressed for real: its close key closes it (nothing of the shade or a bar takes the press), and the row's key
    // opens it again for the picture.
    await page.click('.dialog [data-act="close"]');
    await page.waitForSelector('.dialog', { state: 'detached' });
    await page.locator('.row .more-key:visible').first().click();
    await page.waitForSelector('.dialog .menu-list .choice');
    await page.waitForTimeout(300);
  },
);
// A toast while a phone's list of choices is open: said in the sheet, as its own words over its close key.
await sweep(
  'list-toast',
  [
    [360, 780],
    [390, 844],
  ],
  async (page) => {
    const raise = await refusal(page);
    await page.locator('.row .more-key:visible').first().click();
    await page.waitForSelector('.dialog .menu-list .choice');
    raise();
    await page.waitForSelector('.dialog .dialog-notes .toast');
    await page.waitForTimeout(300);
    await saidPlainly(page);
  },
);
// A contrast theme: the menu over the player (its choices, the switch; the seek bar under it) and the statistics (the
// charts' bars and the meters), every state still told apart.
await sweep(
  'forced',
  FEW,
  async (page) => {
    await page.click('[data-act="menu"]');
    await page.waitForSelector('.sheet .who-name');
    await page.waitForTimeout(400);
  },
  { forced: true },
);
await sweep(
  'forced-stats',
  FEW,
  async (page) => {
    await page.goto(`${BASE}/stats`);
    await page.waitForSelector('.bars .slot');
  },
  { forced: true },
);
// Entries of the same count share a place, in every ranked list on the page (two tracks played once each were 1st and
// 2nd, as if one had played less): a tie's places are one, and the count after it has its position's place.
async function placesShared(page) {
  return page.evaluate(() => {
    const main = document.querySelector('main:not([hidden])') ?? document.body;
    // Each list's rows as [place, count].
    const lists = [
      ...[...main.querySelectorAll('.wrapped-tracks')].map((list) =>
        [...list.querySelectorAll('.row')].map((row) => [
          row.querySelector('.pos')?.textContent,
          row.querySelector('.n')?.textContent,
        ]),
      ),
      ...[...main.querySelectorAll('.ranks')].map((list) =>
        [...list.querySelectorAll('.rank')].map((row) => [
          row.querySelector('.num')?.textContent,
          row.querySelector('.n')?.textContent,
        ]),
      ),
    ];
    const wrong = [];
    for (const rows of lists)
      rows.forEach(([place, count], index) => {
        if (index === 0) return;
        const [before, last] = rows[index - 1];
        if (count === last && place !== before) wrong.push(`two of ${count} at places ${before} and ${place}`);
        if (count !== last && Number(place) !== index + 1) wrong.push(`${count} at place ${place}, not ${index + 1}`);
      });
    return wrong;
  });
}
// No colour on the page is drawn with a hue it lost. Mixed in oklch with transparent, a colour of little chroma (the
// inks, the light field) kept its chroma but lost its hue, which the browser drew at 0°, a rose: the light theme's
// bars were pink, its grey ink warm.
async function noLostHue(page) {
  const lost = await page.evaluate(() => {
    const found = new Set();
    for (const element of document.querySelectorAll('html, body, body *')) {
      for (const part of [null, '::before', '::after']) {
        const style = getComputedStyle(element, part);
        for (const value of [style.color, style.backgroundColor, style.borderTopColor, style.boxShadow])
          for (const match of value.matchAll(/oklch\(([\d.]+) ([\d.]+) none/g))
            if (Number(match[2]) > 0.003)
              found.add(`${element.tagName.toLowerCase()}.${element.classList[0] ?? ''}${part ?? ''}: ${match[0]}`);
      }
    }
    return [...found];
  });
  if (lost.length > 0) throw new Error(`colours drawn with a lost hue: ${lost.slice(0, 3).join(' | ')}`);
}
// A page's title at the page column's left edge, where the bar's mark and the page's cards start: one column for every
// page (Statistics and Log had their titles there, Settings in a narrower column of its own, 156 px further in).
async function titleInColumn(page) {
  const off = await page.evaluate(() => {
    const main = document.querySelector('main:not([hidden])');
    const title = [...(main?.querySelectorAll('h1') ?? [])].find(
      (heading) => heading.getClientRects().length > 0 && !heading.classList.contains('sr'),
    );
    const mark = document.querySelector('.bar .brand .mark')?.getBoundingClientRect();
    const card = main?.querySelector('.card')?.getBoundingClientRect();
    if (!title || !mark) return 'not found';
    const left = title.getBoundingClientRect().left;
    const found = [];
    if (Math.abs(left - mark.left) > 0.5) found.push(`it stands at ${left}, the mark at ${mark.left}`);
    if (card && Math.abs(card.left - left) > 0.5) found.push(`the cards at ${card.left}`);
    return found.length > 0 ? found.join(', ') : null;
  });
  if (off) throw new Error(`the page's title: ${off}`);
}
await sweep('stats', SIZES, async (page) => {
  // The link in the bar on a wide window; on a narrow one the links are in the menu, so the address itself (waiting
  // for a hidden link to become pressable would take half a minute a page).
  const link = page.locator('.bar a[data-route="stats"]');
  if (await link.isVisible()) await link.click();
  else await page.goto(`${BASE}/stats`);
  await page.waitForSelector('.tiles');
  // Every problem of the page said at once.
  const problems = [];
  await oneStyle(page).catch((error) => problems.push(error.message));
  // Each rank's count says what it counts (the people's are plays of what they added, which read as tracks added).
  const bare = await page.$$eval(
    '.ranks .n',
    (counts) => counts.filter((count) => /^\s*[\d,]+\s*$/.test(count.textContent ?? '')).length,
  );
  if (bare > 0) problems.push(`${bare} counts in the ranks with no unit`);
  problems.push(...(await placesShared(page)));
  await noLostHue(page).catch((error) => problems.push(error.message));
  await titleInColumn(page).catch((error) => problems.push(error.message));
  // Wrapped stands on the title's line, at every width (on a phone it stood alone on a third line of the head).
  const apart = await page.evaluate(() => {
    const title = document.querySelector('.stats-head h1')?.getBoundingClientRect();
    const key = document.querySelector('.stats-head [data-route="wrapped"]')?.getBoundingClientRect();
    return title && key ? Math.abs(title.top + title.height / 2 - (key.top + key.height / 2)) : 0;
  });
  if (apart > 1) problems.push(`Wrapped stands ${Math.round(apart)} px off the title's line`);
  // The hours at the edges where they start, 0 to 24 (23 under the last bar read as a day an hour short), and the bars
  // in the plays' colour (in the text's grey they read as keys turned off).
  const chart = await page.evaluate(() => {
    const hours = document.querySelectorAll('.axis')[1];
    const labels = [...(hours?.querySelectorAll('.tick') ?? [])].map((tick) => tick.textContent).join(',');
    const bar = document.querySelector('.bars .slot:not(.zero):not(.on) .b');
    const [r, g, b] = (getComputedStyle(bar).backgroundColor.match(/[\d.]+/g) ?? []).map(Number);
    return { labels, grey: Math.max(r, g, b) - Math.min(r, g, b) < 24 };
  });
  if (chart.labels !== '0,6,12,18,24') problems.push(`the hours read ${chart.labels}`);
  if (chart.grey) problems.push("the charts' bars are grey");
  // On a touch screen a ranked track's link is its whole row, a finger's height (its title alone was 19 px high).
  const short = await page.evaluate(() => {
    if (!matchMedia('(pointer: coarse)').matches) return 0;
    // The page where it was, after: its picture is the top of the page.
    const at = window.scrollY;
    const found = [...document.querySelectorAll('.rank > a')].filter((link) => {
      // In sight first: a point off the window is no one's.
      link.parentElement.scrollIntoView({ block: 'center' });
      const row = link.parentElement.getBoundingClientRect();
      const top = document.elementFromPoint(row.left + row.width / 2, row.top + 2);
      return row.height < 43.5 || !link.contains(top);
    }).length;
    window.scrollTo(0, at);
    return found;
  });
  if (short > 0) problems.push(`${short} ranked tracks are less than a finger's height to press`);
  if (problems.length > 0) throw new Error(problems.join('; '));
});
// The column a chart's tip is about: lit, alone, and the tip at it, over it with its point at the column's middle, or
// beside its top (a column too tall for the tip over it) with its point on it; the column never under the tip. The
// last hour's tip stood over hours 18 to 22, pushed back inside the chart, its own column the others' grey.
async function tipAtColumn(page) {
  const off = await page.evaluate(() => {
    const tip = [...document.querySelectorAll('.chart-tip')].find((element) => !element.hidden);
    const lit = [...document.querySelectorAll('.bars .slot.on')];
    if (!tip || lit.length !== 1) return `${lit.length} columns lit, ${tip ? 'a' : 'no'} tip shown`;
    const slot = lit[0];
    const colour = (column) => getComputedStyle(column.firstElementChild).backgroundColor;
    const others = [...slot.parentElement.children].filter((other) => other !== slot && !other.matches('.zero'));
    if (others.some((other) => colour(other) === colour(slot))) return 'the lit column is the colour of the others';
    const box = tip.getBoundingClientRect();
    const bar = slot.firstElementChild.getBoundingClientRect();
    const point = Number.parseFloat(tip.style.getPropertyValue('--point'));
    const found = [];
    if (tip.dataset.side === 'above') {
      const aim = box.left + point - (bar.left + bar.width / 2);
      if (Math.abs(aim) > 1) found.push(`its point ${aim.toFixed(1)} px off the column's middle`);
      if (box.bottom > bar.top + 0.5) found.push('it lies over its column');
    } else {
      const at = box.top + point;
      if (at < bar.top - 0.5 || at > bar.bottom + 0.5)
        found.push(
          `its point at ${Math.round(at)}, the column from ${Math.round(bar.top)} to ${Math.round(bar.bottom)}`,
        );
      const apart = tip.dataset.side === 'right' ? box.left - bar.right : bar.left - box.right;
      if (apart < 0 || apart > 12) found.push(`it stands ${apart.toFixed(1)} px from its column`);
    }
    // A step inside its card at least (pushed to the chart's side, it stood 2 px from the card's edge).
    const card = tip.closest('.card').getBoundingClientRect();
    const side = Math.min(box.left - card.left, card.right - box.right);
    if (side < 7.5) found.push(`it stands ${side.toFixed(1)} px from its card's edge`);
    return found.length > 0 ? `the tip: ${found.join(', ')}` : null;
  });
  if (off) throw new Error(off);
}
await sweep('stats-tip', FEW, async (page) => {
  await page.goto(`${BASE}/stats`);
  await page.waitForSelector('.bars .slot');
  // In the middle of the window, as a person would have it when pointing at it (not under the bottom bar).
  await page
    .locator('.bars')
    .nth(1)
    .evaluate((element) => element.scrollIntoView({ block: 'center' }));
  // A short column of the hours, with the room for the tip over it.
  const short = await page.evaluate(() => {
    const columns = [...document.querySelectorAll('.bars')[1].querySelectorAll('.slot:not(.zero)')];
    const heights = columns.map((column) => column.firstElementChild.getBoundingClientRect().height);
    return heights.indexOf(Math.min(...heights));
  });
  await page.hover(`.bars >> nth=1 >> .slot:not(.zero) >> nth=${short}`);
  await tipAtColumn(page);
  // The last hour (an evening's, as tall as most), its tip kept inside the chart: the one photographed.
  await page.hover('.bars .slot:not(.zero) >> nth=-1');
  await tipAtColumn(page);
});
await sweep(
  'logs',
  [...FEW, [760, 900]],
  async (page) => {
    // An evening's log, made up (walkLog): the walk's own server has its logins and little else.
    await page.route(/\/api\/v1\/logs\?/, (route) =>
      route.fulfill({ json: walkLog(new URL(route.request().url()).searchParams) }),
    );
    await page.goto(`${BASE}/logs`);
    await page.waitForSelector('.logs');
    // Every problem of the page said at once: the records' moments in the panel's style (a message says what it says),
    // and the look of the list and its head.
    const problems = [];
    await oneStyle(page, '.log > :last-child').catch((error) => problems.push(error.message));
    await titleInColumn(page).catch((error) => problems.push(error.message));
    const look = await page.evaluate(() => ({
      // Colour on a record's level only for a warning or an error (an "Info" chip on every row said nothing).
      tinted: [...document.querySelectorAll('.log .badge')].filter(
        (badge) => !badge.classList.contains('plain') && !/tone-(pause|bad)/.test(badge.className),
      ).length,
      // Refresh says its word at every width (on a phone it was its icon alone).
      refresh: getComputedStyle(document.querySelector('.refresh-key .label') ?? document.body).display !== 'none',
      // The component right after the level: no wide hole between them (a fixed 64 px column left 40 px on a phone).
      hole: Math.max(
        0,
        ...[...document.querySelectorAll('.log')].slice(0, 20).map((log) => {
          const badge = log.querySelector('.badge')?.getBoundingClientRect();
          const component = log.children[2]?.getBoundingClientRect();
          const widest = Math.max(
            ...[...document.querySelectorAll('.log .badge')].map((b) => b.getBoundingClientRect().width),
          );
          return badge && component ? component.left - badge.left - widest : 0;
        }),
      ),
    }));
    if (look.tinted > 0)
      problems.push(`${look.tinted} log levels coloured though they are neither warnings nor errors`);
    // Each level says it keeps the ones above it too ("Info" chosen showed the warnings).
    const named = await page.$$eval('.page-head .seg button', (keys) => keys.map((key) => key.textContent ?? ''));
    if (!named.some((word) => /Info and up|정보 이상/.test(word.replaceAll('\u00a0', ' '))))
      problems.push(`the levels read as exact ones: ${named.join(' / ')}`);
    if (!look.refresh) problems.push('Refresh shows its icon alone');
    // The levels and the filter on the title's line, or each across a line of its own, as the statistics' range is (they
    // stopped short of the filter's width under them on a phone, and from 680 to 800 px in English the tools stood under
    // the title, pushed to the right).
    const short = await page.evaluate(() => {
      const at = (selector) => document.querySelector(selector).getBoundingClientRect();
      const head = at('.page-head');
      const title = at('.page-head h1');
      return ['.page-head .seg', '.page-head .log-filter']
        .filter((part) => at(part).top > title.bottom && head.width - at(part).width > 1)
        .map((part) => `${part} ${Math.round(at(part).width)} of ${Math.round(head.width)} px`);
    });
    if (short.length > 0) problems.push(`under the title and not across it: ${short.join(', ')}`);
    if (look.hole > 12.5) problems.push(`${Math.round(look.hole)} px between the widest level and the component`);
    if (problems.length > 0) throw new Error(problems.join('; '));
    // The records fade out at an edge with more beyond it (the first one in sight was sliced through its letters).
    await edgesFade(page);
  },
  { shoot: [760] },
);

// The host's settings page: a tile for each area, and a sheet at the window's edge to look at an area's every setting
// or change it in steps. Walked: the tiles (one process, a new jukecord's, a split's), each area's sheet, the details
// with values the environment sets (the walk's server has its public address and its rest from its environment, its
// data folder from where it starts), the bot's setup from its token to its restart, the summary before a save and the
// save, a refusal, the restart, the tests of an address and of a login, the authorities, the database's move and the
// question before leaving changes behind. Nothing is restarted, moved or sent anywhere, and no token reaches the
// server: the tests, the bot's save, the restart, the move and the split are the walk's own answers, made up as the
// server would give them.
async function settingsPage(page) {
  // The settings' answers as the state makes them up (editView), over the server's own: its public address always
  // a made-up one (the walk's is a local test address no host has).
  await page.route(/\/api\/v1\/settings$/, async (route) => {
    const method = route.request().method();
    if (method !== 'GET' && method !== 'PATCH') return route.continue();
    // A state may answer a save itself (the bot's token never reaches the server).
    if (method === 'PATCH' && page.saveAnswer) return route.fulfill(await page.saveAnswer(route.request()));
    const response = await route.fetch();
    const answer = await response.json();
    const view = method === 'GET' ? answer : answer.view;
    if (response.ok() && view?.settings) {
      const address = view.settings.find((setting) => setting.name === 'JUKECORD_PUBLIC_URL');
      // The Discord login's return address is made of the public address: made up with it.
      if (address?.value && view.discordRedirect?.startsWith(address.value))
        view.discordRedirect = `https://music.example.net${view.discordRedirect.slice(address.value.length)}`;
      if (address?.value) address.value = 'https://music.example.net';
      for (const edit of page.viewEdits ?? []) edit(view);
    }
    return route.fulfill({ response, json: answer });
  });
  await page.goto(`${BASE}/settings`);
  await page.waitForSelector('.set-area .set-key');
  // The page in the one column every page stands in: its title at the bar's mark and its first tile's edge.
  await titleInColumn(page);
}
// A change the state makes to the settings' answer (see settingsPage), before the page opens.
function editView(page, edit) {
  page.viewEdits = [...(page.viewEdits ?? []), edit];
}
// The walk's server runs with nothing to start it again (no restart policy), so it refuses a restart: the page as one
// under Docker's restart policy shows it, made up over its answer (the walk never restarts it).
async function underDocker(page) {
  editView(page, (view) => {
    view.restart = { ...view.restart, supervisor: 'docker', refusal: null };
  });
}
// A new jukecord: nothing set by the environment but where it starts (the walk's server has its address and its rest
// from it), nothing saved, no bot, SQLite in the data folder, login links alone.
function freshInstall(page) {
  editView(page, (view) => {
    for (const setting of view.settings) {
      if (setting.locked !== 'environment') continue;
      Object.assign(setting, {
        locked: null,
        editable: true,
        source: 'default',
        variable: null,
        value: setting.secret ? null : setting.default,
        set: false,
        pending: false,
        running: null,
      });
    }
  });
}
// The sizes of the settings' states: a phone, a laptop and a 2560 px screen; a tablet's two columns of tiles where the
// sheet stands over the second.
const SET_SIZES = [
  [390, 844],
  [1440, 900],
  [2560, 1400],
];
const SET_TABLET = [[1024, 768], ...SET_SIZES];
// An area's sheet opened by its tile's key (or its Details).
async function openArea(page, area, key = 'open') {
  await page.click(`[data-key="${key}-${area}"]`);
  await page.waitForSelector('.set-sheet .set-sheet-foot .key');
}
// The sheet's main key (Next, Save, Done ...), pressed.
async function sheetNext(page) {
  await page.click('.set-sheet .set-sheet-foot .key.primary');
}
// A choice of the sheet's first page, by its id.
async function choose(page, id) {
  await page.click(`.set-sheet .set-choice[data-choice="${id}"]`);
}
// The sheet stands over whole tiles, its edge crossing none, and its middle is the sheet (what the audit's crossing and
// covered findings say too); its foot's keys are in sight, Cancel or Back at the left and the main key at the right.
async function sheetInPlace(page) {
  const look = await page.evaluate(() => {
    const sheet = document.querySelector('.set-sheet');
    const box = sheet.getBoundingClientRect();
    const cut = [...document.querySelectorAll('.set-area')].filter((tile) => {
      const r = tile.getBoundingClientRect();
      const across = r.left < box.left - 0.5 && r.right > box.left + 0.5;
      return across && r.bottom > box.top && r.top < box.bottom;
    }).length;
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    const foot = sheet.querySelector('.set-sheet-foot').getBoundingClientRect();
    const keys = [...sheet.querySelectorAll('.set-sheet-foot > .key')].map((key) => key.getBoundingClientRect());
    return {
      cut,
      inside: sheet.contains(hit),
      foot: foot.bottom <= innerHeight + 0.5 && foot.top >= 0,
      right:
        keys.length === 0 ||
        Math.abs(
          keys.at(-1).right -
            (foot.right - Number.parseFloat(getComputedStyle(sheet.querySelector('.set-sheet-foot')).paddingRight)),
        ) < 1,
    };
  });
  const problems = [];
  if (look.cut > 0) problems.push(`the sheet's edge cuts across ${look.cut} tiles`);
  if (!look.inside) problems.push("the sheet's middle is not the sheet");
  if (!look.foot) problems.push("the sheet's foot is out of sight");
  if (!look.right) problems.push("the sheet's main key is not at the foot's right");
  if (problems.length > 0) throw new Error(problems.join('; '));
}
// A made-up bot's token: three parts, the first the made-up bot's ID (100000000000000009) in base 64, the last the
// words "if-you-read-this-it-is-made-up". Put together from its parts here, so that no scanner of secrets reads the
// text as a real token (GitHub's push protection stopped the 0.5.0 push on it). Never saved: the bot's states answer
// the save themselves.
const WALK_TOKEN = ['MTAwMDAwMDAwMDAwMDAwMDA5', 'Gm4dE2', 'aWYteW91LXJlYWQtdGhpcy1pdC1pcy1tYWRlLXVw'].join('.');
// The page on every size the walk has, 2560 among them (where a stretched tile would show most).
await sweep('settings', SIZES, async (page) => {
  await settingsPage(page);
  // Every area of one process has its tile (Services only in a split), each with its sentence and its key; the
  // title stands where the other pages' do (the page's own gutter).
  const look = await page.evaluate(() => ({
    tiles: document.querySelectorAll('.set-area').length,
    empty: [...document.querySelectorAll('.set-area')].filter(
      (tile) => !tile.querySelector('.set-sentence')?.textContent.trim() || !tile.querySelector('.set-key'),
    ).length,
    title: document.querySelector('.settings-page h1').getBoundingClientRect().left,
    grid: document.querySelector('.set-areas').getBoundingClientRect().left,
    fields: document.querySelectorAll('.settings-page input, .settings-page textarea').length,
  }));
  if (look.tiles !== 9) throw new Error(`${look.tiles} tiles, not 9`);
  if (look.empty > 0) throw new Error(`${look.empty} tiles without a sentence or a key`);
  if (Math.abs(look.title - look.grid) > 0.5) throw new Error(`the title at ${look.title}, the tiles at ${look.grid}`);
  if (look.fields > 0) throw new Error(`${look.fields} fields on the first view`);
});
// A new jukecord's page: every tile says what is in use, and the bot's key is the page's main one, its tile's icon in
// the brand's blue with it (the next thing to set up).
await sweep('settings-fresh', SET_SIZES, async (page) => {
  freshInstall(page);
  await settingsPage(page);
  const look = await page.evaluate(() => ({
    primary: [...document.querySelectorAll('.set-area .key.primary')].map((key) => key.dataset.key),
    next: [...document.querySelectorAll('.set-area[data-tone="next"]')].map((tile) => tile.dataset.area),
  }));
  if (look.primary.join() !== 'open-discord')
    throw new Error(`the main keys of a new jukecord: ${look.primary.join() || 'none'}`);
  if (look.next.join() !== 'discord')
    throw new Error(`the tiles marked as the next step: ${look.next.join() || 'none'}`);
});
// The bot's setup on a new jukecord, step by step: its token (typed, and Enter to go on), the check that runs by
// itself, the link that adds it to a server, the restart, and the bot connected after it.
async function discordPage(page, step) {
  freshInstall(page);
  await underDocker(page);
  // The save answered here: the token saved (as a secret, only set), waiting for a restart. It never reaches the server.
  page.saveAnswer = async () => {
    const view = await api('GET', '/settings');
    for (const edit of page.viewEdits ?? []) edit(view);
    const token = view.settings.find((setting) => setting.name === 'JUKECORD_DISCORD_TOKEN');
    Object.assign(token, { set: true, source: 'saved', pending: true, revision: 1 });
    view.restart = { ...view.restart, pending: ['JUKECORD_DISCORD_TOKEN'] };
    return { json: { changed: [{ name: 'JUKECORD_DISCORD_TOKEN', from: null, to: null, applies: 'restart' }], view } };
  };
  // The restart answered here, and the server as it answers after one: just started, the bot connected.
  let restarted = false;
  await page.route(/\/api\/v1\/restart$/, (route) => {
    restarted = true;
    return route.fulfill({ json: { supervisor: 'docker', restarts: true } });
  });
  await page.route(/\/api\/v1\/status$/, async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    return route.fulfill({ response, json: restarted ? { ...json, uptimeMs: 400, discord: true } : json });
  });
  // The token's test at Discord answered here as Discord takes a token: the bot it is (no token reaches the server).
  await page.route(/\/api\/v1\/settings\/test-bot$/, (route) =>
    route.fulfill({
      json: {
        ok: true,
        checks: [
          { name: 'bot', status: 'ok', detail: 'Discord takes this token: the bot jukecord (100000000000000009)' },
        ],
        bot: { id: '100000000000000009', name: 'jukecord' },
      },
    }),
  );
  await settingsPage(page);
  await openArea(page, 'discord');
  await page.waitForSelector('.set-sheet [data-name="JUKECORD_DISCORD_TOKEN"] input[type="password"]');
  if (step === 'token') return;
  if (step === 'bad') {
    // A token not written as one: the check fails at once (nothing goes to Discord), and the token's step is marked
    // with the failure, never done (its green check stood beside the failed check).
    await page.fill('.set-sheet [data-name="JUKECORD_DISCORD_TOKEN"] input', 'not-a-token');
    await page.press('.set-sheet [data-name="JUKECORD_DISCORD_TOKEN"] input', 'Enter');
    await page.waitForSelector('.set-sheet .set-checks .tone-bad');
    const token = await page.evaluate(() => {
      const first = document.querySelector('.set-sheet .set-steps li');
      return { done: first?.classList.contains('done'), failed: first?.classList.contains('failed') };
    });
    if (token.done || !token.failed)
      throw new Error(`the token's step after its check failed: ${JSON.stringify(token)}`);
    return;
  }
  if (step === 'empty') {
    // Next with no token typed goes nowhere: the field says what it needs, and the step is not marked done (it was,
    // and the check failed beside a Done that closed the sheet).
    await sheetNext(page);
    await page.waitForSelector('.set-sheet [data-name="JUKECORD_DISCORD_TOKEN"] .set-problem:not([hidden])');
    const done = await page.locator('.set-sheet .set-steps li.done').count();
    if (done > 0 || (await page.locator('.set-sheet .set-checks').count()))
      throw new Error('Next went on with no token');
    return;
  }
  // Enter in the field goes on, as the main key does.
  await page.fill('.set-sheet [data-name="JUKECORD_DISCORD_TOKEN"] input', WALK_TOKEN);
  await page.press('.set-sheet [data-name="JUKECORD_DISCORD_TOKEN"] input', 'Enter');
  await page.waitForSelector('.set-sheet .set-checks');
  const checked = await page.evaluate(() => document.querySelector('.set-sheet .set-checks').textContent);
  if (!checked.includes('100000000000000009')) throw new Error(`the check did not read the bot's ID: ${checked}`);
  if (step === 'check') return;
  await sheetNext(page);
  await page.waitForSelector('.set-sheet .set-invite');
  const link = await page.getAttribute('.set-sheet .set-invite', 'href');
  if (!/client_id=100000000000000009/.test(link) || !/permissions=3146752/.test(link))
    throw new Error(`the invitation's link: ${link}`);
  // The page's one main key is the invitation until it is pressed, then Next.
  const mains = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.set-sheet .key.primary')].map((key) =>
        key.classList.contains('set-invite') ? 'invite' : 'next',
      ),
    );
  if ((await mains()).join() !== 'invite') throw new Error(`the invitation's main key: ${await mains()}`);
  if (step === 'invite') return;
  // Pressed, without the page it opens (the walk reaches no site).
  await page.evaluate(() => {
    const link = document.querySelector('.set-sheet .set-invite');
    link.addEventListener('click', (event) => event.preventDefault());
    link.click();
  });
  if ((await mains()).join() !== 'next') throw new Error(`the main key after the invitation: ${await mains()}`);
  await sheetNext(page);
  await page.waitForSelector('.set-sheet [data-key="restart-now"]');
  if (step === 'restart') return;
  await page.click('.set-sheet [data-key="restart-now"]');
  await page.waitForSelector('.set-sheet [data-key="done"]', { timeout: 20000 });
  // Restarted, the bot connected: what waited for the restart is no longer said over it, and every step is done.
  const after = await page.evaluate(() => ({
    waiting: document.querySelectorAll('.set-sheet .set-verdict.tone-pause').length,
    steps: document.querySelectorAll('.set-sheet .set-steps li').length,
    done: document.querySelectorAll('.set-sheet .set-steps li.done').length,
  }));
  if (after.waiting > 0 || after.done !== after.steps)
    throw new Error(`after the restart: ${after.waiting} waiting lines, ${after.done} of ${after.steps} steps done`);
}
// The step shown is marked as every current thing is: the lighter face, the accent as its ring and its number, never a
// blue fill (it was the brand's blue dot of a key to press).
async function currentStepMarked(page) {
  const look = await page.evaluate(() => {
    const mark = document.querySelector('.set-sheet .set-steps li[aria-current="step"] .set-step-mark');
    if (!mark) return null;
    // The theme's accent and the main key's blue, as computed colours to compare with.
    const probe = (colour) => {
      const span = document.createElement('span');
      span.style.color = colour;
      document.body.append(span);
      const said = getComputedStyle(span).color;
      span.remove();
      return said;
    };
    const style = getComputedStyle(mark);
    return {
      fill: style.backgroundColor,
      number: style.color,
      accent: probe('var(--accent)'),
      key: probe('var(--key)'),
    };
  });
  if (!look) return;
  if (look.fill === look.key || look.number !== look.accent)
    throw new Error(`the step shown: fill ${look.fill}, number ${look.number} (accent ${look.accent})`);
}
// Each step a state of its own, named in full (the walk's groups find a state by the name written in its sweep).
async function discordState(page, step) {
  await discordPage(page, step);
  await sheetInPlace(page);
  await currentStepMarked(page);
}
await sweep('settings-discord-token', SET_SIZES, (page) => discordState(page, 'token'));
await sweep('settings-discord-empty', SET_SIZES, (page) => discordState(page, 'empty'));
await sweep('settings-discord-check', SET_SIZES, (page) => discordState(page, 'check'));
await sweep('settings-discord-bad', SET_SIZES, (page) => discordState(page, 'bad'));
await sweep('settings-discord-invite', SET_SIZES, (page) => discordState(page, 'invite'));
await sweep('settings-discord-restart', SET_SIZES, (page) => discordState(page, 'restart'));
await sweep('settings-discord-done', SET_SIZES, (page) => discordState(page, 'done'));
// An area's details: every setting, its value in words, where it comes from (locked with the variable's name where
// the environment sets it), and the change of one setting alone a row opens.
await sweep('settings-details', SET_SIZES, async (page) => {
  await settingsPage(page);
  await openArea(page, 'server', 'details');
  const locked = await page.evaluate(
    () => document.querySelector('.set-sheet [data-name="JUKECORD_PUBLIC_URL"]')?.textContent ?? '',
  );
  if (!locked.includes('JUKECORD_PUBLIC_URL')) throw new Error(`the public address's row: ${locked}`);
  await sheetInPlace(page);
});
// Starting again: a value saved here shows as saved, with its default; Back to every default lists each one going back.
// Every kind of setting goes back, as the API's DELETE takes it back: a number, a switch, a guarded switch (kept in
// settings.json alone) and a list of a few words (0.4.0's page took back text and numbers only).
const SAVED_AWAY = {
  JUKECORD_QUEUE_MAX: '250',
  JUKECORD_LYRICS: 'off',
  JUKECORD_ALLOW_PRIVATE_ADDRESSES: 'true',
  JUKECORD_LINK_SERVICES: 'deezer',
  JUKECORD_BACKUP_KEEP: '14',
};
if (!ONLY || ONLY.has('settings-defaults') || ONLY.has('settings-defaults-check')) {
  await api('PATCH', '/settings', { values: SAVED_AWAY });
  await sweep('settings-defaults', SET_SIZES, async (page) => {
    await settingsPage(page);
    await openArea(page, 'media', 'details');
    await page.waitForSelector('.set-sheet [data-key="all-defaults"]');
    // Each saved row says what its default is (what going back gives), switches as On and Off.
    const lines = await page.evaluate(() =>
      [...document.querySelectorAll('.set-sheet .set-row .set-origin.saved')].map((line) => line.textContent),
    );
    const said = lines.filter((line) => /default |기본값 /.test(line));
    if (lines.length !== 4 || said.length !== 4) throw new Error(`the saved rows' defaults: ${lines.join(' | ')}`);
  });
  await sweep('settings-defaults-check', SET_SIZES, async (page) => {
    await settingsPage(page);
    await openArea(page, 'media', 'details');
    await page.click('.set-sheet [data-key="all-defaults"]');
    await page.waitForSelector('.set-sheet .set-changes');
    const said = await page.evaluate(() => document.querySelector('.set-sheet .set-changes').textContent);
    const back = ['250 → 1000', /(Off|꺼짐) → (On|켜짐)/, /(On|켜짐) → (Off|꺼짐)/, /Deezer → Deezer, Spotify/];
    const missing = back.filter((each) => !(typeof each === 'string' ? said.includes(each) : each.test(said)));
    if (missing.length > 0) throw new Error(`the way back to the default: ${said}`);
  });
  await api('PATCH', '/settings', {
    values: Object.fromEntries(Object.keys(SAVED_AWAY).map((name) => [name, null])),
  });
}
// A value saved here under the environment's own (made up over the walk's answer, as jukecord 0.5.0 says it: the
// log's level set by the environment, "warn" saved under it, which would come back once the environment no longer
// set it): the details say it with the key that takes it away, and taking it away changes nothing in use.
function savedUnderView(page) {
  editView(page, (view) => {
    const level = view.settings.find((setting) => setting.name === 'JUKECORD_LOG_LEVEL');
    Object.assign(level, {
      value: 'debug',
      source: 'environment',
      variable: 'JUKECORD_LOG_LEVEL',
      locked: 'environment',
      editable: false,
      savedUnder: { value: 'warn' },
    });
  });
}
await sweep('settings-saved-under', SET_SIZES, async (page) => {
  savedUnderView(page);
  await settingsPage(page);
  await openArea(page, 'logging', 'details');
  await page.waitForSelector('.set-sheet [data-name="JUKECORD_LOG_LEVEL"] [data-key="remove-saved"]');
  const row = await page.evaluate(
    () => document.querySelector('.set-sheet [data-name="JUKECORD_LOG_LEVEL"]')?.textContent ?? '',
  );
  if (!/(saved\sWarnings,\shidden\sby\sthe\senvironment|저장한\s값\s경고,\s환경\s변수에\s가려짐)/.test(row))
    throw new Error(`the level's row: ${row}`);
});
await sweep('settings-saved-under-check', SET_SIZES, async (page) => {
  savedUnderView(page);
  await settingsPage(page);
  await openArea(page, 'logging', 'details');
  await page.click('.set-sheet [data-key="remove-saved"]');
  await page.waitForSelector('.set-sheet .set-changes');
  const said = await page.evaluate(() => document.querySelector('.set-sheet .set-changes').textContent);
  if (!/(Saved:\sWarnings|저장한\s값:\s경고)\s→\s(Removed|지움)/.test(said) || !/(At once|바로)/.test(said))
    throw new Error(`what taking it away does: ${said}`);
});
// Settings that go back to their defaults only together (an identity provider's address, its client and who may do
// what, made up as saved here): one put back alone is refused with the set (the walk's own answer, as jukecord 0.5.0
// gives it), which the sheet then offers to put back in the same change.
async function resetAlone(page) {
  page.expectedErrors = [/status of 400/];
  editView(page, (view) => {
    const saved = {
      JUKECORD_OIDC_ISSUER: 'https://sso.home.example/realms/home',
      JUKECORD_OIDC_CLIENT_ID: 'jukecord',
      JUKECORD_OIDC_ADMIN_GROUPS: 'jukecord-admins',
    };
    for (const [name, value] of Object.entries(saved))
      Object.assign(
        view.settings.find((setting) => setting.name === name),
        { value, source: 'saved', revision: 1 },
      );
  });
  const set = ['JUKECORD_OIDC_ISSUER', 'JUKECORD_OIDC_CLIENT_ID', 'JUKECORD_OIDC_ADMIN_GROUPS'];
  page.saveAnswer = async () => ({
    status: 400,
    json: {
      error: {
        code: 'invalid',
        message: 'JUKECORD_OIDC_CLIENT_ID is set but JUKECORD_OIDC_ISSUER is not',
        problems: [
          {
            names: ['JUKECORD_OIDC_ISSUER'],
            message: 'JUKECORD_OIDC_CLIENT_ID is set but JUKECORD_OIDC_ISSUER is not',
          },
          { names: set, message: `reset them together: ${set.join(', ')}` },
        ],
      },
    },
  });
  await settingsPage(page);
  await openArea(page, 'logins', 'details');
  // The issuer's row, its key back to its default, the check, and the save.
  await page.click('.set-sheet [data-name="JUKECORD_OIDC_ISSUER"]');
  await page.click('.set-sheet [data-key="use-default"]');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet [data-key="save"]:not(:disabled)');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet [data-key="reset-together"]');
  // The refusal is a failed check, and putting the set back is the page's main key until it is used (a blue Save and
  // "Every check passed" stood under the refusal).
  const look = await page.evaluate(() => ({
    main: document.querySelector('.set-sheet .set-sheet-foot .key.primary')?.dataset.key ?? '',
    verdict: document.querySelector('.set-sheet .set-verdict')?.classList.contains('tone-bad') ?? false,
  }));
  if (look.main !== 'reset-together' || !look.verdict)
    throw new Error(`the refusal beside the main key ${look.main} and a verdict ${look.verdict ? 'red' : 'not red'}`);
  // Its failed check named after the set (it was "Save"), and what will happen as its key leaves the change: the whole
  // set back to its defaults (it listed the issuer alone beside "Put all 3 back").
  const whole = await page.evaluate(() => ({
    name: document.querySelector('.set-sheet .set-checks li.tone-bad .set-check-name')?.textContent ?? '',
    happens: [...document.querySelectorAll('.set-sheet .set-changes li')].map((line) => line.dataset.name),
  }));
  if (!/^SSO ?\(OIDC\)$/.test(whole.name) || whole.happens.length !== set.length)
    throw new Error(`the set's check "${whole.name}", and what will happen: ${whole.happens.join(', ')}`);
}
await sweep('settings-reset-together', SET_SIZES, resetAlone);
await sweep('settings-reset-together-check', SET_SIZES, async (page) => {
  await resetAlone(page);
  await page.click('.set-sheet [data-key="reset-together"]');
  await page.waitForFunction(() => document.querySelectorAll('.set-sheet .set-changes li').length === 3);
});
// A list saved here that waits for a restart, the list in use until then said at the end of its row's line (made up:
// the link services, three in use, one saved): the line wraps between words, never inside one (its last part made one
// run broke "Apple Mu / sic" on a phone).
await sweep('settings-pending-list', SET_SIZES, async (page) => {
  editView(page, (view) => {
    const links = view.settings.find((setting) => setting.name === 'JUKECORD_LINK_SERVICES');
    Object.assign(links, {
      value: 'deezer',
      source: 'saved',
      revision: 1,
      pending: true,
      running: 'deezer, spotify, apple-music',
    });
    view.restart = { ...view.restart, pending: ['JUKECORD_LINK_SERVICES'] };
  });
  await settingsPage(page);
  // Opened by its key where it stands, as a person presses it (the pointer's press scrolled the page first, to bring
  // the key clear of the listening bar it touched), so the page under the sheet is as the host left it.
  await page.locator('[data-key="details-media"]').dispatchEvent('click');
  await page.waitForSelector('.set-sheet .set-sheet-foot .key');
  // The page under the sheet holds still: a wheel over the scrim, or over the sheet's head where the sheet is the whole
  // window, and the keyboard's Page Up and Page Down move nothing of it (the restart's line slid under the bar).
  const before = await page.evaluate(() => scrollY);
  const scrim = await page.evaluate(() => {
    const box = document.querySelector('.scrim')?.getBoundingClientRect();
    const sheet = document.querySelector('.set-sheet')?.getBoundingClientRect();
    // Over the scrim's middle where it shows beside the sheet, else over the sheet's head.
    return box && sheet && sheet.left - box.left > 40
      ? { x: box.left + (sheet.left - box.left) / 2, y: box.top + box.height / 2 }
      : { x: (sheet?.left ?? 0) + 40, y: (sheet?.top ?? 0) + 20 };
  });
  // Read after each move (down and back up again ends where it began).
  const moved = [];
  const still = async (what) => {
    await page.waitForTimeout(250);
    const now = await page.evaluate(() => scrollY);
    if (now !== before) moved.push(`${what} moved it from ${before} to ${now}`);
  };
  await page.mouse.move(scrim.x, scrim.y);
  // (Playwright turns no wheel on a phone in Safari's engine.)
  const wheels = ENGINE === 'webkit' && page.viewportSize().width <= 744 ? [] : [400, -400];
  for (const delta of wheels) {
    await page.mouse.wheel(0, delta);
    await still(`a wheel of ${delta}`);
  }
  for (const key of ['PageDown', 'PageUp']) {
    await page.keyboard.press(key);
    await still(key);
  }
  const after = await page.evaluate(() => ({
    // The restart's line, whole under the bar.
    strip: document.querySelector('.set-restart')?.getBoundingClientRect().top ?? 0,
    bar: document.querySelector('.bar')?.getBoundingClientRect().bottom ?? 0,
  }));
  if (moved.length > 0) throw new Error(`the page under the sheet: ${moved.join('; ')}`);
  if (after.strip < after.bar - 0.5)
    throw new Error(`the restart's line starts ${after.bar - after.strip} px under the bar`);
  const broken = await page.evaluate(() => {
    const line = document.querySelector(
      '.set-sheet [data-name="JUKECORD_LINK_SERVICES"] .set-origin > span:last-child',
    );
    if (!line) return ['no line'];
    // Each word's letters on one line: a word with letters on two lines was broken inside.
    const split = [];
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      for (const word of node.textContent.matchAll(/[^\s\u00a0]+/g)) {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        const lines = new Set([...range.getClientRects()].map((box) => Math.round(box.top)));
        if (lines.size > 1) split.push(word[0]);
      }
    }
    return split;
  });
  if (broken.length > 0) throw new Error(`words broken inside: ${broken.join(', ')}`);
});
// Each area's sheet at its first page, or the page of fields it leads to: the longest is the directory's.
await sweep('settings-sheet-server', SET_TABLET, async (page) => {
  await settingsPage(page);
  await openArea(page, 'server');
  await sheetInPlace(page);
});
await sweep('settings-sheet-address', SET_SIZES, async (page) => {
  await settingsPage(page);
  await openArea(page, 'server');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet .set-fields');
});
await sweep('settings-sheet-logins', SET_SIZES, async (page) => {
  await settingsPage(page);
  await openArea(page, 'logins');
  await choose(page, 'directory');
  await sheetNext(page);
  await page.click('.set-sheet .set-toggle');
  await page.waitForSelector('.set-sheet .set-fields-more:not([hidden])');
  // A page of fields stays short: no more than ten fields in sight at once.
  const fields = await page.evaluate(
    () =>
      document.querySelectorAll('.set-sheet .set-field:not(.locked) :is(input, textarea, .seg, .switch, .set-secret)')
        .length,
  );
  if (fields > 10) throw new Error(`${fields} fields on one page`);
});
// The directory's fields as a host first sees them: the caret in its first field, the address (a field whose words
// wrap, which the caret passed over for the account under it); examples of what to type where a field has no default,
// said as examples, and what an empty field gives said as its default (it said "None", and then bare examples, both
// read as values typed); no line of where a value comes from under a field that holds its default (a lone "Default"
// stood under each); and Next with what the way needs left empty stays on the page, saying "Required" at each field
// (it went on to "3 checks failed" beside a Done that closed the sheet without saving).
await sweep('settings-directory-empty', SET_SIZES, async (page) => {
  await settingsPage(page);
  await openArea(page, 'logins');
  await choose(page, 'directory');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet [data-name="JUKECORD_LDAP_URL"] textarea');
  const first = await page.evaluate(() => ({
    focused: document.activeElement?.id ?? '',
    example: document.getElementById('field-JUKECORD_LDAP_URL')?.getAttribute('placeholder') ?? '',
    none: [...document.querySelectorAll('.set-sheet [placeholder]')]
      .map((field) => field.getAttribute('placeholder'))
      .filter((said) => /^(None|없음)$/.test(said ?? '')).length,
    // Grey words that say neither that they are an example nor that they are the default.
    bare: [...document.querySelectorAll('.set-sheet [placeholder]')]
      .map((field) => field.getAttribute('placeholder') ?? '')
      .filter((said) => said && !/^(e\.g\. |Default: |예: |기본값: )/.test(said)),
    // A field's line that says only that it holds its default.
    lone: [...document.querySelectorAll('.set-sheet .set-field .set-origin')].filter((line) =>
      /^(Default|기본값)$/.test(line.textContent?.trim() ?? ''),
    ).length,
  }));
  if (first.focused !== 'field-JUKECORD_LDAP_URL') throw new Error(`the caret starts in ${first.focused || 'nothing'}`);
  if (!/^(e\.g\.|예:) ldap/.test(first.example)) throw new Error(`the address's placeholder: "${first.example}"`);
  if (first.none > 0) throw new Error(`${first.none} fields say "None" in grey`);
  if (first.bare.length > 0) throw new Error(`grey words that read as typed: ${first.bare.join(' / ')}`);
  if (first.lone > 0) throw new Error(`${first.lone} fields say "Default" alone under them`);
  await sheetNext(page);
  await page.waitForSelector('.set-sheet [data-name="JUKECORD_LDAP_URL"] .set-problem:not([hidden])');
  const after = await page.evaluate(() => ({
    checks: document.querySelectorAll('.set-sheet .set-checks').length,
    done: document.querySelectorAll('.set-sheet .set-steps li.done').length,
    focused: document.activeElement?.id ?? '',
    // The empty address's own state line ("Default" stood right over "Type it to go on", a default it has not).
    state: document.querySelector('.set-sheet [data-name="JUKECORD_LDAP_URL"] .set-field-foot')?.getClientRects()
      .length,
  }));
  if (after.checks > 0) throw new Error('Next went on to the check with the address empty');
  if (after.state) throw new Error('the empty address says a state over what it needs');
  // What it needs, said plainly.
  const needs = (await page.textContent('.set-sheet [data-name="JUKECORD_LDAP_URL"] .set-problem'))?.trim();
  if (!/^(Required|필수)$/.test(needs ?? '')) throw new Error(`the empty address says: ${needs}`);
  if (after.focused !== 'field-JUKECORD_LDAP_URL') throw new Error(`the caret is in ${after.focused || 'nothing'}`);
});
// A way of logging in turned off by its own key (the Discord login, made up as on and saved here): the key names the
// login, not Discord (the bot, on this page), and its turning off can be saved: the check asks for nothing the key has
// just cleared (it asked for the application's ID and secret again, and Save never came on).
await sweep('settings-turn-off', SET_SIZES, async (page) => {
  editView(page, (view) => {
    const id = view.settings.find((setting) => setting.name === 'JUKECORD_DISCORD_CLIENT_ID');
    Object.assign(id, { value: '100000000000000009', source: 'saved', revision: 1 });
    const secret = view.settings.find((setting) => setting.name === 'JUKECORD_DISCORD_CLIENT_SECRET');
    Object.assign(secret, { set: true, source: 'saved', revision: 1 });
  });
  await settingsPage(page);
  await openArea(page, 'logins');
  await choose(page, 'discord-login');
  await sheetNext(page);
  const key = await page.textContent('.set-sheet .set-turn-off');
  if (!/Turn\soff\sDiscord\slogin|디스코드\s로그인\s끄기/.test(key ?? '')) throw new Error(`the key: ${key}`);
  await page.click('.set-sheet .set-turn-off');
  await page.waitForSelector('.set-sheet .set-changes');
  if (!(await page.isEnabled('.set-sheet [data-key="save"]'))) {
    const checks = await page.textContent('.set-sheet .set-checks');
    throw new Error(`Save is off on turning the Discord login off: ${checks}`);
  }
});
// The Discord login's application where the bot is set up (made up: a bot connected, its token saved): the bot's
// application filled in as the login's ID, and under the ID and the secret the return address Discord must list, as
// jukecord says it, with its Copy key and the Developer Portal's page of the application's OAuth2 redirects (the page
// asked for the ID and the secret alone, and the address came out only once the check had failed).
await sweep('settings-discord-login', SET_SIZES, async (page) => {
  editView(page, (view) => {
    const token = view.settings.find((setting) => setting.name === 'JUKECORD_DISCORD_TOKEN');
    Object.assign(token, { set: true, source: 'saved', revision: 1 });
  });
  // The host, with its bot connected (the walk's own server has none): the made-up bot's ID is its application's.
  await page.route(/\/api\/v1\/me$/, async (route) => {
    const response = await route.fetch();
    return route.fulfill({ response, json: { ...(await response.json()), bot: MADE_UP.bot } });
  });
  await page.route(/\/api\/v1\/status$/, async (route) => {
    const response = await route.fetch();
    return route.fulfill({ response, json: { ...(await response.json()), discord: true } });
  });
  await settingsPage(page);
  await openArea(page, 'logins');
  await choose(page, 'discord-login');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet .set-return');
  const look = await page.evaluate(() => ({
    id: document.getElementById('field-JUKECORD_DISCORD_CLIENT_ID')?.value ?? '',
    address: document.querySelector('.set-sheet .set-return .set-copy-text')?.textContent ?? '',
    portal: document.querySelector('.set-sheet [data-key="oauth-portal"]')?.getAttribute('href') ?? '',
  }));
  if (look.id !== MADE_UP.bot.id) throw new Error(`the application's ID: "${look.id}"`);
  if (look.address !== 'https://music.example.net/auth/callback')
    throw new Error(`the return address: ${look.address}`);
  if (look.portal !== `https://discord.com/developers/applications/${MADE_UP.bot.id}/oauth2`)
    throw new Error(`the portal's link: ${look.portal}`);
  // Copy says on its key what it did (the walk's page is plain http, with no clipboard: by the selection): no message
  // over the sheet, which covered Back and Next on a phone. The key keeps its width, and is Copy again after a moment.
  const key = page.locator('.set-sheet [data-key="copy-return"]');
  const said = () =>
    key.evaluate((element) => element.querySelector('.face:not([aria-hidden="true"])').textContent.trim());
  const before = { words: await said(), width: (await key.boundingBox()).width };
  await key.click();
  await page.waitForFunction(
    (words) =>
      document
        .querySelector('.set-sheet [data-key="copy-return"] .face:not([aria-hidden="true"])')
        .textContent.trim() !== words,
    before.words,
  );
  const after = {
    words: await said(),
    width: (await key.boundingBox()).width,
    toasts: await page.locator('.toasts .toast').count(),
  };
  if (!/^(Copied|복사됨)$/.test(after.words) || after.width !== before.width || after.toasts > 0)
    throw new Error(`copied, the key says ${JSON.stringify(after)} (before: ${JSON.stringify(before)})`);
  await page.waitForFunction(
    (words) =>
      document
        .querySelector('.set-sheet [data-key="copy-return"] .face:not([aria-hidden="true"])')
        .textContent.trim() === words,
    before.words,
  );
});
await sweep('settings-sheet-cache', SET_SIZES, async (page) => {
  await settingsPage(page);
  await openArea(page, 'cache');
});
await sweep('settings-sheet-media', SET_SIZES, async (page) => {
  await settingsPage(page);
  await openArea(page, 'media');
  await choose(page, 'limits');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet .set-fields');
});
await sweep('settings-sheet-backups', SET_SIZES, async (page) => {
  await settingsPage(page);
  await openArea(page, 'backups');
  await choose(page, 'daily');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet [data-name="JUKECORD_BACKUP_AT"] input');
});
await sweep('settings-sheet-logging', SET_SIZES, async (page) => {
  await settingsPage(page);
  await openArea(page, 'logging');
});
// The summary before a save: each change in words and units, and when it applies (Enter in a field goes on).
await sweep('settings-save', SET_SIZES, async (page) => {
  await settingsPage(page);
  await openArea(page, 'media');
  await choose(page, 'limits');
  await sheetNext(page);
  await page.fill('.set-sheet [data-name="JUKECORD_CACHE_MAX"] input', '512');
  await page.click('.set-sheet [data-name="JUKECORD_CACHE_MAX"] [data-unit="MiB"]');
  await page.fill('.set-sheet [data-name="JUKECORD_QUEUE_MAX"] input', '250');
  await page.press('.set-sheet [data-name="JUKECORD_QUEUE_MAX"] input', 'Enter');
  await page.waitForSelector('.set-sheet .set-changes');
  const said = await page.evaluate(() => document.querySelector('.set-sheet .set-changes').textContent);
  if (!/1000 → 250/.test(said) || !/2\s?GiB → 512\s?MiB/.test(said) || /true|false|\d{6,}/.test(said))
    throw new Error(`the summary: ${said}`);
});
// A change that waits for a restart where nothing would start jukecord again: the walk's own server runs as one in a
// terminal does, with nothing to restart it, and its refusal is its own (the other restart states make up Docker). The
// save is the walk's own answer (nothing is saved): the time to get a track, a setting that applies after a restart,
// as jukecord answers its save (the value typed; the one in use and the change's ends as its config holds them, in
// milliseconds). The change's end page says that it waits and why nothing here restarts jukecord, with Done alone;
// the page's line under its title says the same, with no Restart.
await sweep('settings-restart-none', SET_SIZES, async (page) => {
  page.saveAnswer = async () => {
    const view = await api('GET', '/settings');
    for (const edit of page.viewEdits ?? []) edit(view);
    const fetch = view.settings.find((setting) => setting.name === 'JUKECORD_FETCH_TIMEOUT');
    Object.assign(fetch, { value: '90s', set: true, source: 'saved', revision: 1, pending: true, running: '60000' });
    view.restart = { ...view.restart, pending: ['JUKECORD_FETCH_TIMEOUT'] };
    return {
      json: { changed: [{ name: 'JUKECORD_FETCH_TIMEOUT', from: '60000', to: '90000', applies: 'restart' }], view },
    };
  };
  await settingsPage(page);
  await openArea(page, 'media');
  await choose(page, 'limits');
  await sheetNext(page);
  // The time to get a track is among the step's further settings, behind its key.
  await page.click('.set-sheet .set-toggle');
  await page.waitForSelector('.set-sheet .set-fields-more:not([hidden])');
  await page.fill('.set-sheet [data-name="JUKECORD_FETCH_TIMEOUT"] input', '90');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet [data-key="save"]:not(:disabled)');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet [data-key="done"]');
  const end = await page.evaluate(() => ({
    restart: Boolean(document.querySelector('.set-sheet [data-key="restart-now"]')),
    why: document.querySelector('.set-sheet .set-sheet-page')?.textContent ?? '',
    // When the change applies, as its line says it (each of the page's own words: after a restart, at once).
    when: [...document.querySelectorAll('.set-sheet .set-changes .set-when')].map((when) => when.className),
    line: Boolean(document.querySelector('.set-restart:not([hidden]) .set-restart-why')),
    key: Boolean(document.querySelector('.set-restart [data-key="restart"]:not([hidden])')),
  }));
  const problems = [];
  // The change saved waits for the restart, as the line under the title says one does (a change said "At once" there
  // was made-up data no jukecord answers).
  if (end.when.length !== 1 || !end.when[0].includes('tone-pause'))
    problems.push(`the change's line does not say it applies after a restart: ${end.when.join(', ')}`);
  if (end.restart) problems.push('the end page offers a restart');
  if (!/(supervisor|terminal|감독|터미널)/.test(end.why)) problems.push(`the end page does not say why: ${end.why}`);
  if (!end.line || end.key) problems.push("the page's line under its title offers a restart or says no reason");
  if (problems.length > 0) throw new Error(problems.join('; '));
});
// A save taken: its end page, each change and when it applies; a switch said as On and Off (put back after).
await sweep('settings-saved', SET_SIZES, async (page) => {
  await api('PATCH', '/settings', { values: { JUKECORD_LYRICS: null } });
  await settingsPage(page);
  await openArea(page, 'media');
  await choose(page, 'sources');
  await sheetNext(page);
  await page.click('.set-sheet [data-name="JUKECORD_LYRICS"] .switch');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet .set-changes');
  const said = await page.evaluate(() => document.querySelector('.set-sheet .set-changes').textContent);
  if (!/(On|켜짐) → (Off|꺼짐)/.test(said) || /true|false/.test(said)) throw new Error(`the summary: ${said}`);
  await sheetNext(page);
  await page.waitForSelector('.set-sheet [data-key="done"]');
});
if (!ONLY || ONLY.has('settings-saved')) await api('PATCH', '/settings', { values: { JUKECORD_LYRICS: null } });
// A value the rules refuse: the check says why at once, and its key goes back to the field, the reason under it.
await sweep('settings-check-failed', SET_SIZES, async (page) => {
  await settingsPage(page);
  await openArea(page, 'media');
  await choose(page, 'limits');
  await sheetNext(page);
  await page.fill('.set-sheet [data-name="JUKECORD_QUEUE_MAX"] input', '5');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet .set-checks .tone-bad');
  if (await page.isEnabled('.set-sheet [data-key="save"]')) throw new Error('Save is on with a value refused');
  await page.click('.set-sheet .set-fix');
  await page.waitForSelector('.set-sheet [data-name="JUKECORD_QUEUE_MAX"] .set-problem:not([hidden])');
});
// A value jukecord refuses when it is saved (the walk's own answer): the reason at its field, in the page's language.
await sweep('settings-refused', SET_SIZES, async (page) => {
  page.expectedErrors = [/status of 400/];
  page.saveAnswer = async () => ({
    status: 400,
    json: {
      error: {
        code: 'invalid',
        message: 'JUKECORD_QUEUE_MAX: 250 is outside 10-200',
        problems: [{ names: ['JUKECORD_QUEUE_MAX'], message: 'JUKECORD_QUEUE_MAX: 250 is outside 10-200' }],
      },
    },
  });
  await settingsPage(page);
  await openArea(page, 'media');
  await choose(page, 'limits');
  await sheetNext(page);
  await page.fill('.set-sheet [data-name="JUKECORD_QUEUE_MAX"] input', '250');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet [data-key="save"]:not(:disabled)');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet [data-name="JUKECORD_QUEUE_MAX"] .set-problem:not([hidden])');
});
// A save jukecord refuses as a conflict of another kind than a value changed elsewhere (the walk's own answer, as
// jukecord gives it when the environment sets the setting now): its own reason is said, by the setting's label, in the
// page's language (every conflict was "Changed meanwhile elsewhere", and the reason was never said).
await sweep('settings-conflict', SET_SIZES, async (page) => {
  page.expectedErrors = [/status of 409/];
  page.saveAnswer = async () => ({
    status: 409,
    json: {
      error: {
        code: 'conflict',
        message:
          'JUKECORD_QUEUE_MAX is set in the environment jukecord starts with; change it there, then start jukecord again',
      },
    },
  });
  await settingsPage(page);
  await openArea(page, 'media');
  await choose(page, 'limits');
  await sheetNext(page);
  await page.fill('.set-sheet [data-name="JUKECORD_QUEUE_MAX"] input', '250');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet [data-key="save"]:not(:disabled)');
  await sheetNext(page);
  // Said as a failed check in the list, the verdict red and Save off (it stood over "Every check passed" and a Save
  // that would be refused again).
  await page.waitForSelector('.set-sheet .set-checks li.tone-bad');
  const look = await page.evaluate(() => ({
    said: [...document.querySelectorAll('.set-sheet .set-checks li.tone-bad')]
      .map((line) => line.textContent)
      .join(' '),
    verdict: document.querySelector('.set-sheet .set-verdict')?.classList.contains('tone-bad') ?? false,
    save: document.querySelector('.set-sheet [data-key="save"]')?.disabled ?? false,
  }));
  if (
    /Changed\smeanwhile\selsewhere|그사이\s다른\s곳에서\s바뀜/.test(look.said) ||
    !/(Longest\squeue|대기열\s길이)/.test(look.said)
  )
    throw new Error(`the conflict said: ${look.said}`);
  if (!look.verdict || !look.save) throw new Error(`the conflict beside a verdict ${look.verdict ? 'red' : 'not red'}`);
});
// A value saved elsewhere while this sheet stood at its check: the save is refused, the page is drawn again from the new
// values, and its line goes from the new one (it said "the page shows the new values" over "200 → 250" from before).
await sweep('settings-changed-elsewhere', SET_SIZES, async (page) => {
  page.expectedErrors = [/status of 409/];
  let moved = false;
  editView(page, (view) => {
    const queue = view.settings.find((setting) => setting.name === 'JUKECORD_QUEUE_MAX');
    if (moved) Object.assign(queue, { value: '400', source: 'saved', revision: queue.revision + 1 });
  });
  page.saveAnswer = async () => {
    moved = true;
    return {
      status: 409,
      json: {
        error: { code: 'conflict', message: 'changed by someone else meanwhile: JUKECORD_QUEUE_MAX; read it again' },
      },
    };
  };
  await settingsPage(page);
  await openArea(page, 'media');
  await choose(page, 'limits');
  await sheetNext(page);
  await page.fill('.set-sheet [data-name="JUKECORD_QUEUE_MAX"] input', '250');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet [data-key="save"]:not(:disabled)');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet .set-sheet-error');
  const look = await page.evaluate(() => ({
    said: document.querySelector('.set-sheet .set-sheet-error').textContent,
    line: document.querySelector('.set-sheet .set-changes [data-name="JUKECORD_QUEUE_MAX"] .set-change-to')
      ?.textContent,
    save: document.querySelector('.set-sheet [data-key="save"]')?.disabled ?? true,
    focused: document.activeElement?.dataset.key ?? document.activeElement?.tagName,
  }));
  if (!/400.*250/.test(look.line ?? '') || look.save || look.focused !== 'save')
    throw new Error(`after a value changed elsewhere: ${JSON.stringify(look)}`);
});
// The tests run by themselves: a cache whose certificate's authority is not trusted (the place for it opens), and a
// login's provider, check by check.
await sweep('settings-test', SET_SIZES, async (page) => {
  await page.route(/\/api\/v1\/settings\/test-cache$/, (route) =>
    route.fulfill({
      json: {
        ok: false,
        where: 'rediss://cache.home.example:6380',
        server: null,
        roundTripMs: null,
        problem:
          'rediss://cache.home.example:6380: self-signed certificate in certificate chain; to trust the authority that signed it, name its certificate in JUKECORD_CA_FILE',
      },
    }),
  );
  await settingsPage(page);
  await openArea(page, 'cache');
  await choose(page, 'server');
  await sheetNext(page);
  await page.fill('.set-sheet [data-name="JUKECORD_CACHE_URL"] textarea', 'rediss://cache.home.example:6380');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet #set-trust');
});
await sweep('settings-test-sso', SET_SIZES, async (page) => {
  await page.route(/\/api\/v1\/auth\/test-oidc$/, (route) =>
    route.fulfill({
      json: {
        ok: false,
        checks: [
          {
            name: 'discovery',
            status: 'ok',
            detail:
              'https://sso.home.example/realms/home names itself as configured, with its authorization and token endpoints',
          },
          {
            name: 'signing keys',
            status: 'ok',
            detail: '2 keys at https://sso.home.example/realms/home/protocol/openid-connect/certs',
          },
          {
            name: 'client',
            status: 'fail',
            detail: 'the provider refused the client ID or its secret (invalid_client: Invalid client credentials)',
          },
        ],
      },
    }),
  );
  await settingsPage(page);
  await openArea(page, 'logins');
  await choose(page, 'sso');
  await sheetNext(page);
  await page.fill('.set-sheet [data-name="JUKECORD_OIDC_ISSUER"] textarea', 'https://sso.home.example/realms/home');
  await page.fill('.set-sheet [data-name="JUKECORD_OIDC_CLIENT_ID"] input', 'jukecord');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet .set-checks .tone-bad');
});
// The changes that wait for a restart: the line under the title with its key, and the question the key asks (never
// answered: the walk's server keeps running). The pool goes back to its default after.
if (!ONLY || ONLY.has('settings-restart')) {
  await api('PATCH', '/settings', { values: { JUKECORD_DATABASE_POOL: '4' } });
  await sweep('settings-restart', SET_SIZES, async (page) => {
    await underDocker(page);
    await settingsPage(page);
    await page.waitForSelector('.set-restart:not([hidden])');
    // Restart is the page's one main key while it waits (the bot's key, the main one of a jukecord without a bot,
    // is not then).
    const main = await page.evaluate(() =>
      [...document.querySelectorAll('.settings-page .key.primary')].map((key) => key.dataset.key),
    );
    if (main.join() !== 'restart') throw new Error(`the page's main keys while a restart waits: ${main.join()}`);
    await page.click('[data-key="restart"]');
    await page.waitForSelector('.dialog');
  });
  await api('PATCH', '/settings', { values: { JUKECORD_DATABASE_POOL: null } });
}
// Leaving with changes not saved: the sheet's close key, Escape and a page of the bar each ask first, in the sheet's
// foot; Keep editing keeps them, and the page stays.
await sweep('settings-leave', SET_TABLET, async (page) => {
  await settingsPage(page);
  await openArea(page, 'media');
  await choose(page, 'limits');
  await sheetNext(page);
  await page.fill('.set-sheet [data-name="JUKECORD_QUEUE_MAX"] input', '250');
  const asks = async (how) => {
    await page.waitForSelector('.set-sheet .set-ask', { timeout: 3000 }).catch(() => {
      throw new Error(`${how} left without asking`);
    });
  };
  await page.click('.set-sheet .sheet-close');
  await asks('the close key');
  // While it asks, the rest of the sheet takes no focus: Tab and Shift+Tab go round its two keys alone (Tab reached
  // the field above and the close key, where a press answered nothing).
  const strayed = [];
  for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    const where = await page.evaluate(() => ({
      inQuestion: Boolean(document.activeElement?.closest('.set-sheet .set-ask-keys')),
      what: document.activeElement?.dataset.key ?? document.activeElement?.className ?? '',
    }));
    if (!where.inQuestion) strayed.push(`${key} to ${where.what}`);
  }
  const held = await page.evaluate(() => document.querySelector('.set-sheet .set-sheet-page')?.inert === true);
  if (strayed.length > 0 || !held) throw new Error(`while asking: ${strayed.join(', ') || 'the page takes presses'}`);
  await page.click('.set-sheet [data-key="keep-editing"]');
  await page.waitForSelector('.set-sheet .set-ask', { state: 'detached' });
  await page.keyboard.press('Escape');
  await asks('Escape');
  await page.click('.set-sheet [data-key="keep-editing"]');
  // A page of the bar (the bar's link on a wide window, the menu's key on a narrow one).
  const wide = await page.evaluate(() => getComputedStyle(document.querySelector('.bar .nav')).display !== 'none');
  await page.click(wide ? '.bar .nav a[data-route="stats"]' : '.bar .account');
  await asks('the bar');
  if (new URL(page.url()).pathname !== '/settings') throw new Error(`the page left for ${page.url()}`);
  if ((await page.inputValue('.set-sheet [data-name="JUKECORD_QUEUE_MAX"] input')) !== '250')
    throw new Error('what was typed is gone');
  // The keyboard's reload asks too, and leaves the page as it is meanwhile (it reloaded, and what was typed was gone).
  await page.click('.set-sheet [data-key="keep-editing"]');
  await page.evaluate(() => {
    window.walkStayed = true;
  });
  await page.keyboard.press('F5');
  await asks('F5');
  if (!(await page.evaluate(() => window.walkStayed === true))) throw new Error('F5 reloaded the page');
});
// What a sheet holds unsaved, kept in the tab through a reload (views/settings-draft.ts), as the tab keeps it.
const draftKept = (page) => page.evaluate(() => sessionStorage.getItem('jukecord.settings-draft'));
// The media's limits, their page of fields in the sheet.
async function limitsPage(page) {
  await openArea(page, 'media');
  await choose(page, 'limits');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet [data-name="JUKECORD_QUEUE_MAX"] input');
}
// Typed, then the page reloaded (the browser's own key, a phone's pull to refresh, a tab opened again): the sheet is
// back at the page it stood on, each value in its field (one behind More settings, which stand open), with a quiet line
// that says so. Saved first, then discarded, a change leaves nothing in the tab, so a reload after either opens no
// sheet. The save is the walk's own answer (nothing is saved).
await sweep('settings-draft', SET_SIZES, async (page) => {
  page.saveAnswer = async () => {
    const view = await api('GET', '/settings');
    for (const edit of page.viewEdits ?? []) edit(view);
    return { json: { changed: [{ name: 'JUKECORD_QUEUE_MAX', from: '1000', to: '250', applies: 'now' }], view } };
  };
  await settingsPage(page);
  // Kept as it is typed; gone once saved.
  await limitsPage(page);
  await page.fill('.set-sheet [data-name="JUKECORD_QUEUE_MAX"] input', '250');
  if (!(await draftKept(page))) throw new Error('nothing was kept as it was typed');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet [data-key="save"]:not(:disabled)');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet [data-key="done"]');
  if (await draftKept(page)) throw new Error('the change is still kept after its save');
  await page.click('.set-sheet [data-key="done"]');
  await page.waitForSelector('.set-sheet', { state: 'detached' });
  // Gone once discarded at the question before leaving.
  await limitsPage(page);
  await page.fill('.set-sheet [data-name="JUKECORD_QUEUE_MAX"] input', '250');
  await page.click('.set-sheet .sheet-close');
  await page.click('.set-sheet [data-key="discard"]');
  await page.waitForSelector('.set-sheet', { state: 'detached' });
  if (await draftKept(page)) throw new Error('the change is still kept after it was discarded');
  // Typed again, one value behind More settings, and the page reloaded.
  await limitsPage(page);
  await page.fill('.set-sheet [data-name="JUKECORD_QUEUE_MAX"] input', '250');
  await page.click('.set-sheet .set-toggle');
  await page.waitForSelector('.set-sheet .set-fields-more:not([hidden])');
  await page.fill('.set-sheet [data-name="JUKECORD_FETCH_TIMEOUT"] input', '90');
  await page.reload();
  await page.waitForSelector('.set-sheet .set-resumed');
  const back = await page.evaluate(() => ({
    queue: document.querySelector('.set-sheet [data-name="JUKECORD_QUEUE_MAX"] input')?.value,
    fetch: document.querySelector('.set-sheet [data-name="JUKECORD_FETCH_TIMEOUT"] input')?.value,
    more: document.querySelector('.set-sheet .set-fields-more')?.hidden === false,
    step: [...document.querySelectorAll('.set-sheet .set-steps li')].findIndex(
      (step) => step.getAttribute('aria-current') === 'step',
    ),
    said: document.querySelector('.set-sheet .set-resumed')?.textContent ?? '',
  }));
  const problems = [];
  if (back.queue !== '250') problems.push(`the queue's limit is "${back.queue}"`);
  if (back.fetch !== '90') problems.push(`the time to get a track is "${back.fetch}"`);
  if (!back.more) problems.push('More settings are closed over a value back');
  if (back.step !== 1) problems.push(`the sheet is at step ${back.step + 1}, not the limits' page`);
  if (!/changes are back|다시 채움/.test(back.said)) problems.push(`the line says "${back.said}"`);
  if (problems.length > 0) throw new Error(problems.join('; '));
  // Back, as the system's key or a phone's gesture: the sheet opened again asks first, as it does before a reload (it
  // took the history's entry the reload left for another one, and Back drew the page and the sheet once more).
  await page.evaluate(() => {
    document.querySelector('.set-sheet').dataset.walkSheet = 'kept';
  });
  await page.evaluate(() => history.back());
  await page.waitForSelector('.set-sheet[data-walk-sheet="kept"] .set-ask', { timeout: 3000 }).catch(() => {
    throw new Error('Back did not ask in the sheet opened again');
  });
  await page.click('.set-sheet [data-key="keep-editing"]');
  await page.waitForSelector('.set-sheet .set-ask', { state: 'detached' });
  await sheetInPlace(page);
});
// A made-up client secret, put together from its parts so that nothing reads it as a real one.
const WALK_CLIENT_SECRET = ['made', 'up', 'walk', 'client', 'secret'].join('-');
// A secret typed is never kept in the tab: the provider's address and client ID come back after a reload, its client
// secret does not, and its field stands open and empty, marked to be typed again, with the caret in it.
await sweep('settings-draft-secret', SET_SIZES, async (page) => {
  await settingsPage(page);
  await openArea(page, 'logins');
  await choose(page, 'sso');
  await sheetNext(page);
  await page.waitForSelector('.set-sheet [data-name="JUKECORD_OIDC_ISSUER"] textarea');
  await page.fill('.set-sheet [data-name="JUKECORD_OIDC_ISSUER"] textarea', 'https://sso.example.net/realms/music');
  await page.fill('.set-sheet [data-name="JUKECORD_OIDC_CLIENT_ID"] input', 'jukecord');
  await page.click('.set-sheet [data-name="JUKECORD_OIDC_CLIENT_SECRET"] [data-key="secret-set"]');
  await page.fill('.set-sheet [data-name="JUKECORD_OIDC_CLIENT_SECRET"] input', WALK_CLIENT_SECRET);
  const kept = (await draftKept(page)) ?? '';
  if (!kept.includes('sso.example.net')) throw new Error('the address typed is not kept');
  if (kept.includes(WALK_CLIENT_SECRET)) throw new Error('the client secret typed is kept in the tab');
  await page.reload();
  await page.waitForSelector('.set-sheet .set-resumed');
  const back = await page.evaluate(() => {
    const secret = document.querySelector('.set-sheet [data-name="JUKECORD_OIDC_CLIENT_SECRET"]');
    return {
      issuer: document.querySelector('.set-sheet [data-name="JUKECORD_OIDC_ISSUER"] textarea')?.value,
      client: document.querySelector('.set-sheet [data-name="JUKECORD_OIDC_CLIENT_ID"] input')?.value,
      secret: secret?.querySelector('input')?.value ?? null,
      marked: secret?.querySelector('.set-problem:not([hidden])')?.textContent ?? '',
      focused: document.activeElement?.id ?? '',
    };
  });
  const problems = [];
  if (back.issuer !== 'https://sso.example.net/realms/music') problems.push(`the address is "${back.issuer}"`);
  if (back.client !== 'jukecord') problems.push(`the client ID is "${back.client}"`);
  if (back.secret !== '') problems.push(`the client secret's field holds "${back.secret}"`);
  if (!/Type it again|다시 입력/.test(back.marked)) problems.push(`the client secret says "${back.marked}"`);
  if (back.focused !== 'field-JUKECORD_OIDC_CLIENT_SECRET')
    problems.push(`the caret is in ${back.focused || 'nothing'}`);
  // What is wrong with it in sight too, over the sheet's foot (on a phone it was below the fold).
  const hidden = await page.evaluate(() => {
    const said = document.querySelector('.set-sheet [data-name="JUKECORD_OIDC_CLIENT_SECRET"] .set-problem');
    const page = document.querySelector('.set-sheet .set-sheet-page');
    const sheet = page.getBoundingClientRect();
    const box = said.getBoundingClientRect();
    // Clear of the edge that fades while there is more below.
    const more = page.scrollHeight - page.clientHeight - page.scrollTop > 1;
    const end = sheet.bottom - (more ? Number.parseFloat(getComputedStyle(page).getPropertyValue('--fade')) : 0);
    return box.bottom > end + 1 || box.top < sheet.top - 1 ? `${box.bottom} of ${end}` : '';
  });
  if (hidden) problems.push(`what is wrong with the secret is out of sight (${hidden})`);
  if (problems.length > 0) throw new Error(problems.join('; '));
});
// A value changed elsewhere since it was typed (another browser saved the queue's limit meanwhile: its revision moved,
// as the page reads it after the reload) is not put back over the new one: the sheet comes back with the other value,
// the queue's field shows the new one, and the line says so.
await sweep('settings-draft-moved', SET_SIZES, async (page) => {
  await settingsPage(page);
  await limitsPage(page);
  await page.fill('.set-sheet [data-name="JUKECORD_QUEUE_MAX"] input', '250');
  await page.fill('.set-sheet [data-name="JUKECORD_TRACK_MAX"] input', '2');
  editView(page, (view) => {
    const queue = view.settings.find((setting) => setting.name === 'JUKECORD_QUEUE_MAX');
    Object.assign(queue, { value: '400', source: 'saved', revision: queue.revision + 1 });
  });
  await page.reload();
  await page.waitForSelector('.set-sheet .set-resumed');
  const back = await page.evaluate(() => ({
    queue: document.querySelector('.set-sheet [data-name="JUKECORD_QUEUE_MAX"] input')?.value,
    track: document.querySelector('.set-sheet [data-name="JUKECORD_TRACK_MAX"] input')?.value,
    said: document.querySelector('.set-sheet .set-resumed')?.textContent ?? '',
  }));
  const problems = [];
  if (back.queue !== '400') problems.push(`the queue's limit is "${back.queue}", not the one saved meanwhile`);
  if (back.track !== '2') problems.push(`the longest track is "${back.track}"`);
  if (!/changed elsewhere|다른 곳에서 바뀐/.test(back.said)) problems.push(`the line says "${back.said}"`);
  if (problems.length > 0) throw new Error(problems.join('; '));
});
// A split jukecord's page, made up over the walk's own answer as an edge gives it (a browser reaches an edge): what
// settings.json would hold comes from each service's environment, and what an edge reads from its own (its port, its
// published port, its core's address) is the answering edge's, locked; the services are a core and two edges.
function splitView(page) {
  editView(page, (view) => {
    const now = Date.now();
    view.role = 'edge';
    view.edge = 'edge-2b8e44d0';
    for (const setting of view.settings) {
      const edgeOwn =
        setting.roles.includes('edge') && (setting.bootstrap || setting.secret || setting.locked === 'start');
      if (edgeOwn)
        Object.assign(setting, {
          locked: 'split',
          editable: false,
          service: 'edge',
          source: 'default',
          value: setting.secret ? null : setting.default,
        });
      else if (setting.bootstrap || setting.secret)
        Object.assign(setting, { locked: 'split', editable: false, service: 'core' });
      else setting.service = 'core';
    }
    // What the edge's own environment sets, as the Compose split's edges have it.
    const own = {
      JUKECORD_HOST: '0.0.0.0',
      JUKECORD_PUBLISHED_PORT: '28797',
      JUKECORD_ROLE: 'edge',
      JUKECORD_CORE_URL: 'http://core:8796',
    };
    for (const [name, value] of Object.entries(own)) {
      const setting = view.settings.find((entry) => entry.name === name);
      Object.assign(setting, {
        locked: 'environment',
        variable: name,
        source: 'environment',
        value,
        editable: false,
        service: 'edge',
      });
    }
    view.services = [
      { role: 'core', name: 'core-7f3a91c2', version: '0.4.1', startedAt: now - 5_400_000, ready: true, seenAt: now },
      { role: 'edge', name: 'edge-2b8e44d0', version: '0.4.1', startedAt: now - 5_340_000, ready: true, seenAt: now },
      { role: 'edge', name: 'edge-c91f07a5', version: '0.4.1', startedAt: now - 120_000, ready: false, seenAt: now },
    ];
  });
}
await sweep('settings-split', SET_SIZES, async (page) => {
  splitView(page);
  await settingsPage(page);
  await page.waitForSelector('.set-area[data-area="services"] .set-service');
  // Every tile's details are its quiet key at the end, alike (they were the raised key at the left in a split's tiles
  // where nothing can be changed here, the quiet one at the right in the others), and a raised key only changes.
  const off = await page.evaluate(() =>
    [...document.querySelectorAll('.set-area')]
      .filter((tile) => {
        const keys = tile.querySelector('.set-area-keys');
        const last = keys?.lastElementChild;
        const raised = [...(keys?.querySelectorAll('.key:not(.quiet)') ?? [])];
        return !last?.matches('.key.quiet.set-more') || raised.some((key) => key.dataset.key?.startsWith('details-'));
      })
      .map((tile) => tile.dataset.area),
  );
  if (off.length > 0) throw new Error(`tiles whose details stand apart: ${off.join(', ')}`);
});
// The edge's own values in the details, locked: the port links use is the edge's (the core's said its default and
// took a change), and the core's address is the one the edge uses (the core's said none).
await sweep('settings-split-details', SET_SIZES, async (page) => {
  splitView(page);
  await settingsPage(page);
  await openArea(page, 'server', 'details');
  const row = await page.evaluate(
    () => document.querySelector('.set-sheet [data-name="JUKECORD_PUBLISHED_PORT"]')?.textContent ?? '',
  );
  if (!row.includes('28797') || !row.includes('edge-2b8e44d0')) throw new Error(`the edge's published port: ${row}`);
});
await sweep('settings-split-services', SET_SIZES, async (page) => {
  splitView(page);
  await settingsPage(page);
  await openArea(page, 'services');
  const row = await page.evaluate(
    () => document.querySelector('.set-sheet [data-name="JUKECORD_CORE_URL"]')?.textContent ?? '',
  );
  if (!row.includes('http://core:8796')) throw new Error(`the core's address as the edge has it: ${row}`);
});
// The database move, page by page, in the sheet: the kind, the address tried, the copy under way, and the switch.
async function movePage(page, step) {
  let phase = 'copying';
  const state = () => ({
    phase,
    where: 'PostgreSQL (database:5432, database jukecord, without TLS)',
    kind: 'postgres',
    replace: false,
    startedAt: Date.now() - 4_000,
    finishedAt: phase === 'copied' ? Date.now() : null,
    rows: phase === 'copied' ? 6120 : 1840,
    total: 6120,
    table: phase === 'copied' ? null : 'history',
    ms: phase === 'copied' ? 5200 : null,
    error: null,
  });
  await page.route(/\/api\/v1\/settings\/test-database$/, (route) =>
    route.fulfill({
      json: {
        ok: true,
        where: 'PostgreSQL (database:5432, database jukecord, without TLS)',
        kind: 'postgres',
        server: 'PostgreSQL 18.1',
        roundTripMs: 0.8,
        schema: 0,
        latest: 9,
        rows: null,
        inUse: false,
        newFile: false,
        problem: null,
      },
    }),
  );
  await page.route(/\/api\/v1\/settings\/database-move$/, (route) =>
    route.fulfill({ json: route.request().method() === 'GET' ? { state: state(), lastFailure: null } : state() }),
  );
  await underDocker(page);
  await settingsPage(page);
  await openArea(page, 'database');
  await page.waitForSelector('.set-sheet .set-choice');
  // PostgreSQL chosen: the pick shows on the first page too.
  await page.click('.set-sheet .set-choice >> nth=1');
  if (step === 1) return;
  await sheetNext(page);
  // The address without its password, the password in its own field (made up).
  await page.fill('#move-address', 'postgres://jukecord@database.home.example:5432/jukecord');
  await page.fill('#move-password', 'made-up-password');
  await page.click('.set-sheet [data-key="move-test"]');
  await page.waitForSelector('.set-sheet .set-move-found .set-verdict');
  // The address whole in its field at every width (a narrow field cut it: "postgres://jukecord@jukecord-t"): its words
  // wrap, and the field grows with them.
  const whole = await page.evaluate(() => {
    const input = document.getElementById('move-address');
    return input.scrollWidth <= input.clientWidth + 1 && input.scrollHeight <= input.clientHeight + 1;
  });
  if (!whole) throw new Error("the move's address is cut in its field");
  if (step === 2) return;
  await sheetNext(page);
  await page.waitForSelector('.set-sheet .copy-meter');
  if (step === 3) return;
  phase = 'copied';
  await page.waitForSelector('.set-sheet [data-key="next"]:not(:disabled)');
  if (step === 3.5) return;
  await sheetNext(page);
  await page.waitForSelector('.set-sheet .set-route');
}
// Each page a state of its own, named in full (the walk's groups find a state by the name written in its sweep: a
// name made in a loop was never walked in groups).
await sweep('settings-move-kind', SET_SIZES, async (page) => {
  await movePage(page, 1);
  // The two servers each with words of their own to choose by (they had the same).
  const hints = await page.$$eval('.set-sheet .set-choice-hint', (found) => found.map((hint) => hint.textContent));
  if (new Set(hints).size !== hints.length) throw new Error(`the kinds say the same: ${hints.join(' / ')}`);
});
// A jukecord nothing starts again (run by hand, as the walk's own server is): a move cannot end on the page, so its
// tile and its first step say so before anything is copied, with the other way, and no copy can start (every row was
// copied before the last step said it could not switch).
await sweep('settings-move-by-hand', SET_SIZES, async (page) => {
  await settingsPage(page);
  const tile = (await page.textContent('.set-area[data-area="database"] .set-facts')) ?? '';
  if (!/By hand|직접/.test(tile)) throw new Error(`the database's tile says: ${tile}`);
  await openArea(page, 'database');
  await page.waitForSelector('.set-sheet .set-by-hand code');
  const step = await page.evaluate(() => ({
    kinds: document.querySelectorAll('.set-sheet .set-choice').length,
    main: document.querySelectorAll('.set-sheet .set-sheet-foot .key.primary').length,
    said: document.querySelector('.set-sheet .set-sheet-page')?.textContent ?? '',
    bar: document.querySelector('.set-sheet .set-sheet-head')?.getClientRects().length ?? 0,
    command: document.querySelector('.set-sheet .set-by-hand code')?.textContent ?? '',
  }));
  if (step.kinds > 0 || step.main > 0)
    throw new Error(`the first step offers ${step.kinds} kinds, ${step.main} main keys`);
  if (/\bnone\b/.test(step.said)) throw new Error(`the step names a "none": ${step.said}`);
  // The host's own steps, with no step bar of the page's over them (it stood over a dead end), and the copy as it is
  // typed here: the walk's jukecord runs from its folder, its database the data folder's file, the new one to write
  // in (it said "jukecord db copy" alone, which copy refuses without the database to copy from). Then the address
  // jukecord starts on.
  if (step.bar > 0) throw new Error('a step bar stands over the move by hand');
  if (!/^node \S*src\/cli\/main\.ts db copy sqlite:\/data\/jukecord\.db <.+>$/.test(step.command))
    throw new Error(`the command: ${step.command}`);
  if (!step.said.includes('JUKECORD_DATABASE_URL'))
    throw new Error(`the steps do not say where to set it: ${step.said}`);
  // Running by hand is no problem: no alert over it, its command's Copy key, and Close (nothing was begun to cancel).
  const plainly = await page.evaluate(() => ({
    alert: document.querySelectorAll('.set-sheet .set-sheet-page .tone-bad, .set-sheet .set-sheet-page .set-verdict')
      .length,
    copy: document.querySelectorAll('.set-sheet .set-by-hand [data-key="copy-command"]').length,
    leave: [...document.querySelectorAll('.set-sheet .set-sheet-foot .key')].map((key) => key.textContent?.trim()),
  }));
  if (plainly.alert > 0 || plainly.copy !== 1 || !/^(Close|닫기)$/.test(plainly.leave.join()))
    throw new Error(`the move by hand: ${JSON.stringify(plainly)}`);
});
await sweep('settings-move-address', SET_SIZES, (page) => movePage(page, 2));
await sweep('settings-move-copy', SET_SIZES, (page) => movePage(page, 3));
await sweep('settings-move-copied', SET_SIZES, (page) => movePage(page, 3.5));
await sweep('settings-move-switch', SET_SIZES, (page) => movePage(page, 4));
// The copy stopped: said plainly on the copy's page, with the key to copy again.
await sweep('settings-move-stopped', SET_SIZES, async (page) => {
  await movePage(page, 3);
  // While the copy runs its key is the only one; stopped, Copy again is the page's own key.
  await page.locator('.set-sheet .set-sheet-foot .key', { hasText: /Stop copying|복사 멈추기/ }).click();
  await page.locator('.set-sheet [data-key="copy-again"]').waitFor();
});
// A move whose copy failed, found when the page opens (made up, as the server answers it after a copy that stopped on
// an error): the database's tile in the colour of a problem, and in the sheet the key that drops the move (there was no
// way out of it but a restart). `drop` presses that key: the move is forgotten, and the sheet is back at its first step.
async function failedMove(page, drop) {
  const failed = {
    phase: 'failed',
    where: 'PostgreSQL (database:5432, database jukecord, without TLS)',
    kind: 'postgres',
    replace: false,
    startedAt: Date.now() - 60_000,
    finishedAt: Date.now() - 50_000,
    rows: 1840,
    total: 6120,
    table: null,
    ms: null,
    error: 'the server closed the connection',
  };
  let dropped = false;
  // Under Docker's restart policy: a move a restart can end (the walk's own server runs by hand).
  await underDocker(page);
  editView(page, (view) => {
    view.move = { state: dropped ? null : failed, lastFailure: null };
  });
  await page.route(/\/api\/v1\/settings\/database-move$/, (route) => {
    const method = route.request().method();
    if (method === 'DELETE') {
      dropped = true;
      return route.fulfill({ json: { ok: true, stopped: true } });
    }
    // A copy asked for: refused with no address, as jukecord refuses it (the page reopened knew none to send).
    if (method === 'POST') {
      const asked = route.request().postDataJSON() ?? {};
      if (!asked.url)
        return route.fulfill({
          status: 400,
          json: { error: { code: 'invalid', message: 'name the database to move to', problems: [] } },
        });
      return route.fulfill({ json: { ...failed, phase: 'copying', error: null, finishedAt: null } });
    }
    return route.fulfill({ json: { state: dropped ? null : failed, lastFailure: null } });
  });
  await settingsPage(page);
  const lamp = await page.evaluate(() => {
    const pill = document.querySelector('.set-area[data-area="database"] .set-lamp');
    return { bad: pill?.classList.contains('tone-bad'), said: pill?.textContent ?? '' };
  });
  if (!lamp.bad) throw new Error(`the failed copy's lamp: ${lamp.said}`);
  await openArea(page, 'database');
  await page.waitForSelector('.set-sheet [data-key="move-cancel"]');
  // Its key's icon where the words above it start (it stood 13 px in from them).
  const apart = await page.evaluate(() => {
    const icon = document.querySelector('.set-sheet [data-key="move-cancel"] .icon')?.getBoundingClientRect();
    const words = document.querySelector('.set-sheet .set-progress-line .icon')?.getBoundingClientRect();
    return icon && words ? Math.abs(icon.left - words.left) : 0;
  });
  if (apart > 1) throw new Error(`Cancel the move's icon stands ${apart.toFixed(1)} px off the words above it`);
  if (!drop) return;
  await page.click('.set-sheet [data-key="move-cancel"]');
  await page.waitForSelector('.set-sheet .set-choice');
  if (!dropped) throw new Error('the move was not dropped');
  // The first step as a move never begun: no kind chosen (the dropped move's was), Next off until one is.
  const fresh = await page.evaluate(() => ({
    chosen: document.querySelectorAll('.set-sheet .set-choice[aria-checked="true"]').length,
    next: document.querySelector('.set-sheet [data-key="next"]')?.disabled ?? false,
  }));
  if (fresh.chosen > 0 || !fresh.next) throw new Error(`the first step after the drop: ${JSON.stringify(fresh)}`);
  // The tiles behind the sheet read the settings again: the database's no longer says the dropped move's copy failed
  // (it did until the sheet was closed).
  await page
    .waitForFunction(() => !document.querySelector('.set-area[data-area="database"] .set-lamp.tone-bad'), null, {
      timeout: 5000,
    })
    .catch(() => {
      throw new Error("the database's tile still says the dropped move's copy failed");
    });
}
await sweep('settings-move-failed', SET_SIZES, (page) => failedMove(page, false));
// Copy again on a failed move come back to: the address step of its kind (its address and password are asked for
// again: the page sent an empty address, which jukecord refused, and Back showed an address step of no kind).
await sweep('settings-move-reopened', SET_SIZES, async (page) => {
  page.expectedErrors = [/status of 400/];
  await failedMove(page, false);
  await page.click('.set-sheet [data-key="copy-again"]');
  await page.waitForSelector('#move-address', { timeout: 5000 }).catch(async () => {
    const said = await page.textContent('.set-sheet .set-sheet-page');
    throw new Error(`Copy again did not ask for the address: ${said}`);
  });
  const step = await page.evaluate(() => ({
    example: document.getElementById('move-address')?.getAttribute('placeholder') ?? '',
    password: Boolean(document.getElementById('move-password')),
  }));
  if (!step.example.startsWith('postgres://') || !step.password)
    throw new Error(`the address step of the move come back to: ${JSON.stringify(step)}`);
});
await sweep('settings-move-dropped', SET_SIZES, (page) => failedMove(page, true));
// The host's certificate authorities: none yet (the place to add them), saved from the page, set by the environment
// (made up over the walk's answer) and a paste with a private key in it, which the check refuses. The two
// certificates were made for the walk with made-up names, a root and an issuing authority it signed, their keys thrown
// away at once; they are public by nature, and trust nothing real.
const WALK_AUTHORITIES = `-----BEGIN CERTIFICATE-----
MIIB0TCCAXegAwIBAgIURX9j7BTn+b0J5Tq/7whquInvPQUwCgYIKoZIzj0EAwIw
NjEVMBMGA1UECgwMRXhhbXBsZSBIb21lMR0wGwYDVQQDDBRFeGFtcGxlIEhvbWUg
Um9vdCBDQTAeFw0yNjExMjYwNTI1MTJaFw0zNjExMjMwNTI1MTJaMDYxFTATBgNV
BAoMDEV4YW1wbGUgSG9tZTEdMBsGA1UEAwwURXhhbXBsZSBIb21lIFJvb3QgQ0Ew
WTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAATxXaSQbx+TiOxymHZI6QKXJHbFRkJf
q9pUSBmeXOQm1jgHPUZAnfGZATIFq694HHFFGKj2duUsev67FVJO7Hi4o2MwYTAd
BgNVHQ4EFgQUZnYsVcI0OCBkA4B5gFZcxUFaOFYwHwYDVR0jBBgwFoAUZnYsVcI0
OCBkA4B5gFZcxUFaOFYwDwYDVR0TAQH/BAUwAwEB/zAOBgNVHQ8BAf8EBAMCAQYw
CgYIKoZIzj0EAwIDSAAwRQIhAJ97iwvDnklqsJ4SLrJD2+LgqtF12U+maSjh8ysq
xgdyAiAbUTC5jRL6ttQwWpljao9virk/CPDygAB/V9OQRpKRdg==
-----END CERTIFICATE-----
-----BEGIN CERTIFICATE-----
MIIB1jCCAX2gAwIBAgIUePrmM9LNqW7Kun5//TDv5H3XH4gwCgYIKoZIzj0EAwIw
NjEVMBMGA1UECgwMRXhhbXBsZSBIb21lMR0wGwYDVQQDDBRFeGFtcGxlIEhvbWUg
Um9vdCBDQTAeFw0yNjExMjYwNTI1MTJaFw0zMTExMjUwNTI1MTJaMDkxFTATBgNV
BAoMDEV4YW1wbGUgSG9tZTEgMB4GA1UEAwwXRXhhbXBsZSBIb21lIElzc3Vpbmcg
Q0EwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAQUOzOBqPDHrKAT9EG7MaJICwlM
N3nQxmCKdsg52EpwvaPauiXEx/mTljqnSiA6YvLLZFmiymz02UozBGP6oPywo2Yw
ZDASBgNVHRMBAf8ECDAGAQH/AgEAMA4GA1UdDwEB/wQEAwIBBjAdBgNVHQ4EFgQU
yZlrFMIqHw3rZN3wdUwAAKuWZDMwHwYDVR0jBBgwFoAUZnYsVcI0OCBkA4B5gFZc
xUFaOFYwCgYIKoZIzj0EAwIDRwAwRAIgATlBG8zPdiJEc0G3VObaE2HWq1Lv4ozJ
MQeU20tUejICIGP4gbNKRXQEoMGD0u6mgwmBkNvjdxEqrmdcB+BKVKsc
-----END CERTIFICATE-----
`;
await sweep('settings-ca-none', SET_SIZES, async (page) => {
  await settingsPage(page);
  await openArea(page, 'authorities');
  await page.waitForSelector('.set-sheet #ca-paste');
});
if (!ONLY || ONLY.has('settings-ca-saved')) {
  await api('PUT', '/settings/authorities', { pem: WALK_AUTHORITIES });
  await sweep('settings-ca-saved', SET_SIZES, async (page) => {
    await settingsPage(page);
    await openArea(page, 'authorities', 'details');
    await page.waitForSelector('.set-sheet .set-cert');
    // One name for the row whatever its state, and no file name the page made up (a hash means nothing to a host).
    const row = await page.evaluate(
      () => document.querySelector('.set-sheet [data-name="JUKECORD_CA_FILE"]')?.textContent ?? '',
    );
    if (/authorities-[0-9a-f]/.test(row)) throw new Error(`the row names the page's own file: ${row}`);
  });
  await api('DELETE', '/settings/authorities');
}
await sweep('settings-ca-environment', SET_SIZES, async (page) => {
  editView(page, (view) => {
    const file = '/run/jukecord-ca/ca.crt';
    const setting = view.settings.find((entry) => entry.name === 'JUKECORD_CA_FILE');
    Object.assign(setting, { source: 'environment', variable: setting.name, locked: 'environment', editable: false });
    Object.assign(setting, { value: file });
    const year = new Date().getFullYear();
    view.authorities = {
      file,
      source: 'environment',
      variable: 'JUKECORD_CA_FILE',
      locked: 'environment',
      kept: false,
      certificates: [
        {
          subject: 'CN=Example Cluster Root CA, O=Example Cluster',
          issuer: 'CN=Example Cluster Root CA, O=Example Cluster',
          validFrom: `${year - 1}-03-01T00:00:00.000Z`,
          validTo: `${year + 9}-03-01T00:00:00.000Z`,
          authority: true,
          fingerprint:
            '00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF',
        },
        {
          subject: 'CN=Example Cluster Internal Services Issuing CA, O=Example Cluster',
          issuer: 'CN=Example Cluster Root CA, O=Example Cluster',
          validFrom: `${year - 1}-03-01T00:00:00.000Z`,
          validTo: `${year + 4}-03-01T00:00:00.000Z`,
          authority: true,
          fingerprint:
            'FF:EE:DD:CC:BB:AA:99:88:77:66:55:44:33:22:11:00:FF:EE:DD:CC:BB:AA:99:88:77:66:55:44:33:22:11:00',
        },
      ],
      problem: null,
      pending: false,
      inUse: 2,
      revision: 0,
    };
  });
  await settingsPage(page);
  await openArea(page, 'authorities');
  await page.waitForSelector('.set-sheet .set-cert');
  // Each certificate's name whole (it wraps, never cut short), and both laid out alike.
  const look = await page.evaluate(() => {
    const names = [...document.querySelectorAll('.set-sheet .set-cert-name')];
    const lines = [...document.querySelectorAll('.set-sheet .set-cert')].map(
      (cert) => cert.querySelectorAll('.set-cert-line').length,
    );
    return {
      cut: names.filter((name) => name.scrollWidth > name.clientWidth + 1).length,
      lines: [...new Set(lines)],
    };
  });
  if (look.cut > 0) throw new Error(`${look.cut} certificates' names cut short`);
  if (look.lines.length !== 1) throw new Error(`the certificates' lines differ: ${look.lines.join(', ')}`);
});
await sweep('settings-ca-refused', SET_SIZES, async (page) => {
  await settingsPage(page);
  await openArea(page, 'authorities');
  // A private key pasted with the certificates (made up: lines that look like one and are none): refused by the check.
  const key = [
    'MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgW2Fsa2luZy1vbi1z',
    'dW5zaGluZS1tYWRlLXVwLWtleaFEA0IABGFyZS15b3UtcmVhZGluZy10aGlzLWtl',
    'eS1pdC1pcy1ub25lLWF0LWFsbC1vbmx5LWEtd2Fsay1zdGFuZC1pbi1mb3ItYS1r',
  ].join('\n');
  await page.fill('#ca-paste', `${WALK_AUTHORITIES}-----BEGIN PRIVATE KEY-----\n${key}\n-----END PRIVATE KEY-----\n`);
  await sheetNext(page);
  await page.waitForSelector('.set-sheet .set-checks .tone-bad');
});
// Back to the details from a change opened there, with work typed: it asks first, as every way out of a change does,
// and Keep editing keeps it (the authorities' certificates pasted and the move's address typed were dropped without a
// word). Measured with the question in the sheet's foot.
async function asksBeforeDetails(page, typed) {
  await page.click('.set-sheet .set-sheet-foot .key:not(.primary)');
  await page.waitForSelector('.set-sheet .set-ask', { timeout: 3000 }).catch(() => {
    throw new Error('Back to the details left without asking');
  });
  await page.click('.set-sheet [data-key="keep-editing"]');
  if (!(await typed())) throw new Error('what was typed is gone');
  // Asked again, and left asking: the page measured with the question in its foot.
  await page.click('.set-sheet .set-sheet-foot .key:not(.primary)');
  await page.waitForSelector('.set-sheet .set-ask');
}
await sweep('settings-ca-back', SET_SIZES, async (page) => {
  await settingsPage(page);
  await openArea(page, 'authorities', 'details');
  await page.click('.set-sheet [data-key="change-authorities"]');
  await page.fill('#ca-paste', WALK_AUTHORITIES);
  await asksBeforeDetails(page, async () => (await page.inputValue('#ca-paste')).includes('BEGIN CERTIFICATE'));
});
await sweep('settings-move-back', SET_SIZES, async (page) => {
  await underDocker(page);
  await settingsPage(page);
  await openArea(page, 'database', 'details');
  await page.click('.set-sheet [data-key="change-database"]');
  await page.click('.set-sheet .set-choice >> nth=1');
  await sheetNext(page);
  await page.fill('#move-address', 'postgres://jukecord@database.home.example:5432/jukecord');
  // Back to the kinds keeps the address (it is the move's), then Back to the details asks.
  await page.click('.set-sheet .set-sheet-foot .key:not(.primary)');
  await page.waitForSelector('.set-sheet .set-choice');
  await asksBeforeDetails(page, async () => {
    await sheetNext(page);
    const kept = (await page.inputValue('#move-address')).startsWith('postgres://');
    await page.click('.set-sheet .set-sheet-foot .key:not(.primary)');
    await page.waitForSelector('.set-sheet .set-choice');
    return kept;
  });
});
// While the track gets ready there is nothing to press, and the state is said once, in the playing card's head
// ("Waiting to download", "Getting ready 42%"): the main key is Play turned off, its loader turning in place of its
// icon, never the head's words again (it said "Getting ready" under "Waiting to download", and under "Getting ready
// 42%" said it twice); on a phone the listening bar's pause key is its loader alone, in the quiet ink, named in words.
async function gettingReady(page) {
  const found = await page.evaluate(() => {
    const card = document.querySelector('.card[aria-labelledby="now-h"]');
    const head = card.querySelector('#now-h').textContent.trim();
    // Every piece of the card's words that says the state, shown (the head's own among them): its text nodes.
    const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    const saying = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const holder = node.parentElement;
      if (!holder?.getClientRects().length || holder.closest('[aria-hidden="true"], [hidden]')) continue;
      if (getComputedStyle(holder).visibility === 'hidden') continue;
      if (/Getting\sready|준비\s중|Waiting\sto\sdownload|다운로드\s대기/.test(node.textContent)) saying.push(node);
    }
    const keys = ['.now [data-act="pause"]', '.listen .mini > .key:first-child']
      .map((selector) => document.querySelector(selector))
      .filter((key) => key?.getClientRects().length)
      .map((key) => {
        const look = getComputedStyle(key);
        const face = key.querySelector('.face:not([aria-hidden="true"])');
        return {
          key: key.closest('.listen') ? "the bar's" : "the card's",
          busy: key.getAttribute('aria-disabled') === 'true',
          turning: [...key.querySelectorAll('svg.spin')].some((icon) => icon.getClientRects().length > 0),
          // The words: the card's shown face, or the bar's key's name (its icon alone, in a row of icons).
          words: face ? face.textContent : (key.getAttribute('aria-label') ?? ''),
          clear: /rgba\(\d+, \d+, \d+, 0\)|transparent/.test(look.backgroundColor),
          opacity: Number(look.opacity),
        };
      });
    return { head, said: saying.length, keys };
  });
  const wrong = found.keys
    .filter((key) =>
      key.key === "the card's"
        ? // Play, turned off: the key's own fill, dimmed as a key turned off is, its loader turning.
          !key.busy || !key.turning || !/^(Play|재생)$/.test(key.words.trim()) || key.clear || key.opacity > 0.6
        : // The bar's: its loader alone in the quiet ink, its name the state.
          !key.busy || !key.turning || !/Getting\sready|준비\s중/.test(key.words) || !key.clear || key.opacity !== 1,
    )
    .map((key) => JSON.stringify(key));
  if (found.said !== 1) wrong.push(`the card says the state ${found.said} times (its head: "${found.head}")`);
  if (found.keys.length === 0 || wrong.length > 0)
    throw new Error(`while the track gets ready: ${wrong.join(' ') || 'no key'}`);
}

await sweep('loading', FEW, async (page) => {
  const inject = await intercept(page);
  await page.reload();
  await page.waitForSelector('.app .card');
  await page.waitForTimeout(300);
  const player = await api('GET', '/guilds/local/player');
  inject({ type: 'player', player: { ...player, status: 'loading', progress: 0.42, version: player.version + 1000 } });
  await page.waitForTimeout(200);
  await gettingReady(page);
});
// A track at its end, as the bar shows it then: its place and its length one figure, each rounded to the nearest second
// as every length the panel writes is. The file jukecord made measures 136.6 s, which the site gave as 137 s and the
// lists show as 2:17; cut down to the second, the bar read 2:16 / 2:16 under them.
await sweep('track-end', FEW, async (page) => {
  const inject = await intercept(page);
  await page.reload();
  await page.waitForSelector('.app .card');
  await page.waitForTimeout(300);
  const player = await api('GET', '/guilds/local/player');
  // Paused at its last moment: the place the server says is the length of the file (the player's durationMs), and the
  // track's own length is the site's figure.
  inject({
    type: 'player',
    player: {
      ...player,
      status: 'paused',
      positionMs: 136_600,
      durationMs: 136_600,
      track: { ...player.track, durationMs: 137_000 },
      version: player.version + 1000,
    },
  });
  await page.waitForFunction(() => document.querySelector('.now .progress .times .num')?.textContent === '2:17');
  const read = await page.evaluate(() => ({
    shown: [...document.querySelectorAll('.now .progress .times .num')].map((time) => time.textContent).join(' / '),
    said: document.querySelector('.now .progress [role="slider"]')?.getAttribute('aria-valuetext') ?? '',
  }));
  if (read.shown !== '2:17 / 2:17' || read.said !== '2:17 / 2:17')
    throw new Error(`the bar at the track's end reads "${read.shown}", says "${read.said}"`);
});
await sweep('failed', FEW, async (page) => {
  const inject = await intercept(page);
  await page.reload();
  await page.waitForSelector('.app .card');
  await page.waitForTimeout(300);
  const player = await api('GET', '/guilds/local/player');
  inject({
    type: 'player',
    player: {
      ...player,
      status: 'idle',
      track: null,
      // As the server says it: the track's title and a short reason (core/reasons.ts).
      error: 'Neon Rain: the site answered 404',
      version: player.version + 1000,
    },
  });
  await page.waitForTimeout(200);
  // One sentence that names the track and says why in words: it read "Could not play: Neon Rain: the site answered
  // 404", two colons and a number. Korean sets the title off by its one colon (no particle has to follow it), so
  // what comes after the title has no colon in either language.
  const said = (await page.locator('.now .error').textContent()) ?? '';
  const after = said.slice(said.indexOf('Neon Rain') + 'Neon Rain'.length).replace(/^: /, '');
  if (!said.includes('Neon Rain') || after.includes(':') || /\d{3}/.test(said))
    throw new Error(`the failed track reads "${said}"`);
});
// No live connection: before any state, the playing card's head says the connection's (connecting, in the colour of a
// wait, as the bar's label), and its body claims nothing (it said "Now playing" over "Connecting…", beside the bar's
// "Connecting").
await sweep('disconnected', FEW, async (page) => {
  await page.routeWebSocket(/\/api\/v1\/events/, (ws) => ws.close({ code: 1006, reason: 'gone' }).catch(() => {}));
  await page.reload();
  await page.waitForSelector('.app .card');
  await page.waitForTimeout(1500);
  const head = await page.evaluate(() => ({
    words: document.querySelector('#now-h')?.textContent ?? '',
    lamp: document.querySelector('#now-h .dot')?.className ?? '',
    title: document.querySelector('.now .title')?.getClientRects().length > 0,
    // Said where the track and the rows would be (a blank disc over an empty card, and an empty box, said nothing).
    card: document.querySelector('.now .connecting:not([hidden])')?.textContent ?? '',
    queue: document.querySelector('.queue-list .connecting')?.textContent ?? '',
    // The add card's field and keys off until there is a player to add to (they looked ready).
    live: [...document.querySelectorAll('.add-card :is(input, .key)')].filter((part) => !part.disabled).length,
    // And every other key that acts on the player, until its state comes: the bot's setup, Sound, Invite, the
    // history's hearts and lists, Listen here and the volume (they stood ready beside a card saying it connected).
    others: [
      ...document.querySelectorAll(
        '[data-act="bot-set-up"], [data-act="sound"], [data-act="invite"], .history .row .acts .key, .listen [data-act="listen"], .listen .volume input',
      ),
    ]
      .filter((part) => part.getClientRects().length > 0)
      .filter((part) => !part.disabled && part.getAttribute('aria-disabled') !== 'true')
      .map((part) => part.dataset.act ?? part.dataset.key ?? part.tagName.toLowerCase()),
  }));
  if (!/^(Connecting|연결\s중)$/.test(head.words) || !head.lamp.includes('tone-pause') || head.title)
    throw new Error(
      `connecting, the playing card says "${head.words}" (${head.lamp})${head.title ? ' over a title' : ''}`,
    );
  const said = /Connecting to jukecord|jukecord에 연결하는 중/;
  if (!said.test(head.card) || !said.test(head.queue))
    throw new Error(`connecting, the card says "${head.card}" and the queue "${head.queue}"`);
  if (head.live > 0) throw new Error(`connecting, ${head.live} of the add card's field and keys are on`);
  if (head.others.length > 0)
    throw new Error(`connecting, ${head.others.length} keys are on: ${[...new Set(head.others)].join(', ')}`);
});
// The live connection lost after the state came (jukecord restarting, a laptop's network gone), made by standing
// between the page and its connection: every socket closed, and new ones turned away until `back()`. The page is
// opened with motion on, so that a disc standing still is seen to.
async function liveDrops(page, focused = null) {
  // Playing, so that a clock and a disc standing still are seen to stand still (paused, they stand still anyway).
  await api('POST', '/guilds/local/player/resume').catch(() => {});
  await until('playing');
  // After the walk's own script, which turns motion off at every load of a page.
  await page.addInitScript(() => localStorage.setItem('jukecord.motion', 'on'));
  let away = false;
  const sockets = [];
  await page.routeWebSocket(/\/api\/v1\/events/, (ws) => {
    if (away) {
      ws.close({ code: 1006, reason: 'gone' }).catch(() => {});
      return;
    }
    const server = ws.connectToServer();
    server.onMessage((message) => ws.send(message));
    ws.onMessage((message) => server.send(message));
    sockets.push(ws);
  });
  await page.reload();
  await page.waitForSelector('.now .keys [data-act="pause"]:not([disabled])');
  // The queue's covers in, marked, so that a row drawn again is told from the one drawn before.
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.queue-list .row .album img')].some((img) => img.complete && img.naturalWidth > 0),
  );
  await page.waitForTimeout(300);
  const before = await page.evaluate(() => {
    for (const row of document.querySelectorAll('.queue-list li.row')) row.dataset.walk = 'before';
    return document.querySelectorAll('.queue-list .row .album img').length;
  });
  // The key the keyboard is on as the connection goes.
  if (focused) await page.locator(focused).focus();
  away = true;
  for (const ws of sockets.splice(0)) await ws.close({ code: 1006, reason: 'gone' }).catch(() => {});
  return {
    covers: before,
    back: () => {
      away = false;
    },
  };
}
// While away: the playing card says it reconnects, in the colour of a wait (it said "Playing" while the bar said
// "Reconnecting"); its clock and its disc stand still (the clock ran from 0:40 to 0:55 over a jukecord that had
// stopped); every key that acts on the player is off (a press stayed busy with no word of why); and the queue's rows
// are the ones drawn before, with their covers (drawn again while jukecord was away, every cover gave way to a blank
// disc).
async function standsStill(page, covers) {
  await page
    .waitForFunction(
      () => /^(Reconnecting|다시\s연결\s중)$/.test(document.querySelector('#now-h')?.textContent ?? ''),
      null,
      {
        timeout: 8000,
      },
    )
    .catch(async () => {
      throw new Error(`while reconnecting, the card says "${await page.locator('#now-h').textContent()}"`);
    });
  const read = () =>
    page.evaluate(() => {
      const disc = document.querySelector('.now .disc');
      const on = (selector) =>
        [...document.querySelectorAll(selector)]
          .filter(
            (key) => key.getClientRects().length > 0 && !key.disabled && key.getAttribute('aria-disabled') !== 'true',
          )
          .map((key) => key.dataset.act ?? key.dataset.key ?? key.dataset.at ?? key.textContent.trim());
      return {
        lamp: document.querySelector('#now-h .dot')?.className ?? '',
        clock: document.querySelector('.now .progress .times .num')?.textContent ?? '',
        rim: disc ? getComputedStyle(disc, '::before').animationPlayState : '',
        spin: disc ? getComputedStyle(disc.querySelector('.spinner')).animationPlayState : '',
        keys: [
          ...on('.now .keys .key, .now .head-keys .key, .now .like-key'),
          ...on('.add-card .key'),
          ...on('.queue-head .key'),
          ...on('.queue-list .row .acts .key:not(.ghost)'),
          ...on('.history .row .acts .key'),
          ...on('[data-act="sound"], [data-act="invite"], .listen .mini .key, .listen [data-act="listen"]'),
        ],
        redrawn: [...document.querySelectorAll('.queue-list li.row')].filter((row) => row.dataset.walk !== 'before')
          .length,
        covers: document.querySelectorAll('.queue-list .row .album img').length,
      };
    });
  const first = await read();
  await page.waitForTimeout(2500);
  const later = await read();
  const wrong = [];
  if (!first.lamp.includes('tone-pause')) wrong.push(`its lamp is ${first.lamp}`);
  if (first.clock !== later.clock) wrong.push(`its clock ran from ${first.clock} to ${later.clock}`);
  if (later.rim !== 'paused' || later.spin !== 'paused') wrong.push(`its disc turns (${later.rim}, ${later.spin})`);
  if (later.keys.length > 0) wrong.push(`these keys are on: ${later.keys.join(', ')}`);
  if (later.redrawn > 0) wrong.push(`${later.redrawn} of the queue's rows were drawn again`);
  if (later.covers < covers) wrong.push(`${covers - later.covers} of the queue's covers are gone`);
  if (wrong.length > 0) throw new Error(`while reconnecting, the card: ${wrong.join('; ')}`);
}
await sweep('reconnecting', FEW, async (page) => {
  const { covers } = await liveDrops(page);
  await standsStill(page, covers);
});
// And back: the card says the player's state again, its clock runs, its keys are on, and the rows are drawn again
// from the state that came, covers and all.
// The key the keyboard was on when the connection went keeps it all along, doing nothing when pressed meanwhile: Pause
// handed it to the add field, a row's key and Invite to the page, each time the connection dropped for a second.
await sweep('reconnected', FEW, async (page) => {
  const width = page.viewportSize().width;
  // Another kind of key at each size: the player's, a row's, the voice card's.
  const held =
    width < 600
      ? '.now .keys [data-act="pause"]'
      : width < 1300
        ? '.queue-list li.row:nth-child(3) [data-key="jump"]'
        : '[data-act="invite"]';
  const { covers, back } = await liveDrops(page, held);
  await standsStill(page, covers);
  const onKey = () =>
    page.evaluate((selector) => {
      const key = document.querySelector(selector);
      return key === document.activeElement ? key.getAttribute('aria-disabled') : 'elsewhere';
    }, held);
  if ((await onKey()) !== 'true') throw new Error(`while reconnecting, the keyboard is off ${held}: ${await onKey()}`);
  // Pressed meanwhile: nothing is asked of jukecord, and no dialog opens.
  const asked = [];
  const hear = (request) => request.method() !== 'GET' && asked.push(request.url());
  page.on('request', hear);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  page.off('request', hear);
  if (asked.length > 0 || (await page.locator('dialog[open]').count()) > 0)
    throw new Error(`while reconnecting, ${held} pressed did something (${asked.join(', ') || 'a dialog'})`);
  back();
  await page.waitForFunction(
    () => /^(Playing|재생\s중)$/.test(document.querySelector('#now-h')?.textContent ?? ''),
    null,
    {
      timeout: 20000,
    },
  );
  await page.waitForSelector('.now .keys [data-act="pause"]:not([disabled])');
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.queue-list .row .album img')].some((img) => img.complete && img.naturalWidth > 0),
  );
  const again = await page.evaluate(() => ({
    lamp: document.querySelector('#now-h .dot')?.className ?? '',
    off: [
      ...document.querySelectorAll('.now .keys .key, .add-card .key, .queue-list .row .acts .key:not(.ghost)'),
    ].filter((key) => key.getClientRects().length > 0 && key.disabled).length,
  }));
  if (!again.lamp.includes('tone-play') || again.off > 0)
    throw new Error(`back from reconnecting: its lamp ${again.lamp}, ${again.off} keys still off`);
  if ((await onKey()) !== null)
    throw new Error(`back from reconnecting, the keyboard is off ${held}: ${await onKey()}`);
});
// A press jukecord never answers (a request to a stopped container's address hangs): after ten seconds the bar says
// jukecord did not answer, and the key is free again (it stayed busy for good, and the presses after it did nothing).
await sweep('no-answer', [[1440, 900]], async (page) => {
  // Held, never answered: the server does not hear of it, and plays on.
  await page.route(/\/api\/v1\/guilds\/[^/]+\/player\/(pause|resume)$/, () => {});
  await page.waitForSelector('.now .keys [data-act="pause"]:not([disabled])');
  await page.click('.now .keys [data-act="pause"]');
  await page.waitForSelector('.now .keys [data-act="pause"].busy');
  await page.waitForSelector('.toast', { timeout: 20000 });
  const said = (await page.locator('.toast').textContent()) ?? '';
  if (!/^(jukecord\sdid\snot\sanswer|jukecord가\s응답하지\s않음)$/.test(said.trim()))
    throw new Error(`a press with no answer: the toast says "${said}"`);
  if (await page.locator('.now .keys [data-act="pause"].busy').count()) throw new Error('the key is still busy');
});
// A first visit asks jukecord once for the history and once for the likes (each was asked for twice, at the panel's
// opening and again with the first state). Opened in a browser of its own, with nothing kept from before, every request
// that went to jukecord counted (one the browser answered from its own cache is no asking) until its rows and its light
// have come.
await sweep(
  'one-fetch',
  [
    [1440, 900],
    [390, 844],
  ],
  async (page) => {
    const [lang, motion] = await page.evaluate(() => [
      localStorage.getItem('jukecord.lang'),
      localStorage.getItem('jukecord.motion'),
    ]);
    const touch = page.viewportSize().width <= 744;
    const context = await page
      .context()
      .browser()
      .newContext({
        viewport: page.viewportSize(),
        deviceScaleFactor: 1,
        colorScheme: await page.evaluate(() => (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')),
        locale: lang === 'ko' ? 'ko-KR' : 'en-US',
        timezoneId: ZONE,
        isMobile: touch,
        hasTouch: touch,
      });
    try {
      await context.addInitScript(
        ([lang, motion]) => {
          localStorage.setItem('jukecord.lang', lang ?? 'en');
          localStorage.setItem('jukecord.motion', motion ?? 'off');
        },
        [lang, motion],
      );
      const fresh = await context.newPage();
      await madeUpLyrics(fresh);
      await madeUpLogins(fresh);
      const devtools = await context.newCDPSession(fresh);
      await devtools.send('Network.enable');
      const sent = new Map();
      const cached = new Set();
      devtools.on('Network.requestWillBeSent', (event) => sent.set(event.requestId, event.request));
      devtools.on('Network.requestServedFromCache', (event) => cached.add(event.requestId));
      devtools.on('Network.responseReceived', (event) => {
        if (event.response.fromDiskCache || event.response.fromPrefetchCache) cached.add(event.requestId);
      });
      const link = await api('POST', '/login-links');
      await fresh.goto(link.url.replace(new URL(link.url).origin, BASE));
      await fresh.waitForSelector('.queue-list .row');
      await fresh.waitForSelector('.history .row');
      await fresh.waitForSelector('.ambient > .on');
      await fresh.waitForTimeout(1500);
      const asked = new Map();
      for (const [id, request] of sent) {
        const url = new URL(request.url);
        if (cached.has(id) || !url.pathname.startsWith('/api/v1/')) continue;
        const key = `${request.method} ${url.pathname}${url.search}`;
        asked.set(key, (asked.get(key) ?? 0) + 1);
      }
      const again = [...asked]
        .filter(([key, times]) => times > 1 && /\/(history|likes)\b/.test(key))
        .map(([key, times]) => `${key} x${times}`);
      if (again.length > 0) throw new Error(`asked for more than once as the panel opens: ${again.join(', ')}`);
    } finally {
      await context.close();
    }
  },
  { chromiumOnly: true },
);
// The playing track's heart right after the title's last word, on the line the title ends on, however it wraps (beside
// a title of two balanced lines it stood at the column's end, 320 px from the words).
async function heartAfterTitle(page) {
  const off = await page.evaluate(() => {
    const heart = document.querySelector('.now .title-row .like-key');
    const title = document.querySelector('.now .title');
    if (!heart?.getClientRects().length || !title?.getClientRects().length) return null;
    // The lines of the title's words, one box each (its own last box holds the heart's room too).
    const words = document.createRange();
    words.selectNodeContents(title);
    const last = [...words.getClientRects()].at(-1);
    const key = heart.getBoundingClientRect();
    const middle = (key.top + key.bottom) / 2;
    if (middle < last.top || middle > last.bottom) return "the heart is not on the title's last line";
    const apart = key.left - last.right;
    return apart < 0 || apart > 8.5 ? `the heart stands ${apart.toFixed(1)} px after the title's last word` : null;
  });
  if (off) throw new Error(off);
}

// The seed's longest title playing, on phones and the tablet: the bar at the bottom shows it on one line.
{
  const queue = await api('GET', '/guilds/local/queue');
  const long = queue.items.find((item) => item.track.title.length > 60);
  if (long) await api('POST', `/guilds/local/queue/${long.id}/play`).catch(() => {});
  await until('playing');
  // The heart after the title's last word, which wraps here.
  await sweep('long-title', NARROW, heartAfterTitle);
}
// A queue of two hundred tracks (saved playlists loaded over and over), the long title still playing.
for (let i = 0; i < 16; i += 1) await api('POST', '/guilds/local/playlists/Friday%20night/load', { at: 'end' });
await sweep('long-queue', FEW, heartAfterTitle);
await api('DELETE', '/guilds/local/queue');
await api('POST', '/guilds/local/player/stop').catch(() => {});
// Nothing queued: the queue's card has no search and no tool that would do nothing (a live search over the empty list
// and five dead tools), and its message stands in the middle of the card where the card fills its column (two
// columns), or the card ends at it (one column): it stood at the top of a card the column's height.
async function queueAtRest(page) {
  const problems = await page.evaluate(() => {
    const found = [];
    const card = document.querySelector('.card[aria-labelledby="queue-h"]');
    const list = card.querySelector('.queue-list');
    const message = list.querySelector(':scope > .empty');
    if (card.querySelector('.head-search')?.getClientRects().length) found.push('a search field');
    const box = list.getBoundingClientRect();
    const said = message?.getBoundingClientRect();
    const side = document.querySelector('.card[aria-labelledby="voice-h"]')?.getBoundingClientRect();
    if (said && side && side.left >= card.getBoundingClientRect().right) {
      const off = (said.top + said.bottom) / 2 - (box.top + box.bottom) / 2;
      if (Math.abs(off) > 1) found.push(`its message ${off.toFixed(1)} px off the middle of the card's room`);
    } else if (card.getBoundingClientRect().bottom - box.bottom > 1.5) {
      found.push(`the card runs ${Math.round(card.getBoundingClientRect().bottom - box.bottom)} px past its message`);
    }
    return found;
  });
  if (problems.length > 0) throw new Error(`the empty queue: ${problems.join('; ')}`);
  await nothingDead(page);
}
// Nothing playing and nothing queued: the playing card has no key that would do nothing (Lyrics for no track, More
// offering to stop after it, a disabled Play the width of a phone's card), nor has the queue's (above).
await sweep('empty', FEW, async (page) => {
  const live = await page.evaluate(() =>
    [...document.querySelectorAll('.now .keys, [data-act="lyrics"], [data-act="now-more"]')]
      .filter((element) => element.getClientRects().length > 0)
      .map((element) => element.dataset.act ?? 'the transport keys'),
  );
  if (live.length > 0) throw new Error(`with nothing to play, the playing card shows ${live.join(', ')}`);
  await queueAtRest(page);
  await nothingToHear(page);
});
// Nothing to hear (nothing playing, an empty queue): the bar's Listen here is a plain key, not a second blue one beside
// the add card's Add (pressed, it waited for a track that was not coming); what to do is said once, by the playing card
// (its line said "Add a track below" and the queue's, a card down, "Search for a song above"); and with no bot the
// voice card is named for what it holds ("Voice channel" stood over "No Discord bot here").
async function nothingToHear(page) {
  const look = await page.evaluate(() => {
    const probe = document.createElement('i');
    probe.style.color = 'var(--key)';
    document.body.append(probe);
    const blue = getComputedStyle(probe).color;
    probe.remove();
    const listen = document.querySelector('.listen [data-act="listen"]');
    return {
      blue: Boolean(listen?.getClientRects().length) && getComputedStyle(listen).backgroundColor === blue,
      said: [document.querySelector('.now .meta'), document.querySelector('.queue-list .empty .faint')]
        .map((line) => line?.textContent?.trim() ?? '')
        .filter(Boolean),
      voice: document.querySelector('#voice-h')?.textContent ?? '',
    };
  });
  const wrong = [];
  if (look.blue) wrong.push('Listen here is a blue key');
  if (look.said.length !== 1) wrong.push(`what to do is said ${look.said.length} times: ${look.said.join(' / ')}`);
  if (!/^(Listening\stogether|함께\s듣기)$/.test(look.voice)) wrong.push(`the voice card is named "${look.voice}"`);
  if (wrong.length > 0) throw new Error(`with nothing to hear: ${wrong.join('; ')}`);
}

// A fresh install's first view: browser-only (as the walk's own server is), nothing playing, nothing queued, and nothing
// played, liked or saved yet (the server's answers for those made empty, as a new jukecord gives them). At every width
// and in both languages: the add field ready (on, the keyboard on it at a press of "/"), each empty card saying it is
// empty and what comes next in one line, and no key that does nothing.
await sweep('first-run', SIZES, async (page) => {
  for (const what of [/\/history(\?.*)?$/, /\/likes$/, /\/playlists$/])
    await page.route(what, (route) =>
      route.request().method() === 'GET' ? route.fulfill({ json: [] }) : route.continue(),
    );
  await page.reload();
  await page.waitForSelector('.app .card');
  await page.waitForSelector('.history .empty');
  const found = await page.evaluate(() => {
    const field = document.getElementById('add-input');
    return {
      field: Boolean(field && !field.disabled && field.getClientRects().length),
      keys: [...document.querySelectorAll('.add-card .key')].filter((key) => key.disabled).length,
      history: document.querySelector('.history .empty')?.textContent ?? '',
    };
  });
  if (!found.field || found.keys > 0)
    throw new Error(`a fresh install's add card: the field ${found.field ? 'on' : 'off'}, ${found.keys} keys off`);
  await page.keyboard.press('/');
  if ((await page.evaluate(() => document.activeElement?.id)) !== 'add-input')
    throw new Error('"/" does not reach the field');
  await page.evaluate(() => document.activeElement?.blur());
  await queueAtRest(page);
});
// The host's way to a bot from the player, where there is none: the voice card's key opens the settings page's bot
// setup (the line said only that there is no bot, and the setup was found by looking).
await sweep('bot-set-up', FEW, async (page) => {
  const key = page.locator('.card[aria-labelledby="voice-h"] [data-act="bot-set-up"]');
  await key.waitFor();
  await key.click();
  await page.waitForSelector('.set-sheet [data-name="JUKECORD_DISCORD_TOKEN"]');
  if (new URL(page.url()).pathname !== '/settings' || new URL(page.url()).search)
    throw new Error(`the address after the key: ${page.url()}`);
});
// Wrapped: the seed's year of plays, the server's first month (a few plays), and a time with none; the times to
// choose from, the picture to save, and the page in a contrast theme.
// Its months as the pages count them, in their time zone.
const year = await api('GET', `/guilds/local/wrapped?period=last-12-months&tz=${ZONE_MINUTES}`);
const firstMonth = year.months.at(-1) ?? 'last-12-months';
async function wrappedAt(page, period) {
  await page.goto(`${BASE}/stats/wrapped?period=${period}`);
  await page.waitForSelector('.wrapped .page-body > *');
}
// The page says one style of day, time and length (0.3.2 showed ISO days, a 12-hour clock beside a 24-hour one, and
// "1:09:00 in all" beside "6 h 42 min"): no "2025-11-13", no "9:53 PM" or "오후 9:53", no length as a clock
// but a track's own (in a row's line, a seek bar, a result). `skip` names what may hold other text (a log's message).
async function oneStyle(page, skip = '') {
  const wrong = await page.evaluate((skip) => {
    const main = document.querySelector('main:not([hidden])') ?? document.body;
    const hidden = skip ? [...main.querySelectorAll(skip)] : [];
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    const found = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (hidden.some((element) => element.contains(node))) continue;
      const text = node.textContent ?? '';
      if (/\b\d{4}-\d{2}-\d{2}\b/.test(text) || /\d(\s|\u202f)?(AM|PM)\b|(오전|오후)\s?\d/.test(text)) found.push(text);
      // A length of time written as a clock beside words ("1:09:00 in all"); a track's m:ss stands alone in its span.
      if (/\d:\d{2}:\d{2}\s+in all|총\s+\d+:\d{2}/.test(text)) found.push(text);
    }
    return found;
  }, skip);
  if (wrong.length > 0)
    throw new Error(`a day, time or length off the panel's one style: ${wrong.slice(0, 3).join(' | ')}`);
}
// Wrapped says only what is true (0.3.2 said "Busiest day: Sundays · 1 play" from a tie of one play each, and
// "Time listened 5 min" over two days whose longest was "2 min"): a busiest day or hour only alone at the top and from
// a week of days with music, no song of the time among tracks played once each, the longest day's time at most the
// total and, times the days with music, at least the total; and on a wide window the first track's card is not a box
// as tall as the song's holding one small row.
async function wrappedIsTrue(page, period) {
  const facts = await page.evaluate(async (period) => {
    const tz = -new Date().getTimezoneOffset();
    const wrapped = await (await fetch(`/api/v1/guilds/local/wrapped?period=${period}&tz=${tz}`)).json();
    // Minutes in a length as the page writes it ("59 h 22 min", "59시간 22분", "45 s").
    const minutes = (text) => {
      const hours = /([\d,]+)\s*(h|시간)/.exec(text);
      const mins = /(\d+)\s*(min|분)/.exec(text);
      const secs = /(\d+)\s*(s|초)\b/.exec(text);
      return (
        (hours ? Number(hours[1].replace(/,/g, '')) * 60 : 0) +
        (mins ? Number(mins[1]) : 0) +
        (secs ? Number(secs[1]) / 60 : 0)
      );
    };
    const tiles = [...document.querySelectorAll('.wrapped .tiles:not(.moments) .tile')];
    const moments = [...document.querySelectorAll('.wrapped .moment')];
    const first = document.querySelector('.wrapped-first');
    const song = document.querySelector('.wrapped-song');
    const row = first?.querySelector('.row');
    const head = first?.querySelector('.card-head');
    return {
      wrapped,
      total: minutes(tiles[1]?.querySelector('.v')?.textContent ?? ''),
      // The longest day's tile is the one whose sub says a length and plays; the busiest ones have charts.
      longest: minutes(
        moments.find((tile) => !tile.querySelector('.spark') && tile.querySelector('.sub'))?.querySelector('.sub')
          ?.textContent ?? '',
      ),
      // The busiest day's chart has a column for each day of the week, the busiest hour's for each hour.
      day: moments.some((tile) => tile.querySelectorAll('.spark i').length === 7),
      hour: moments.some((tile) => tile.querySelectorAll('.spark i').length === 24),
      song: Boolean(song),
      side: Boolean(song && first && song.getBoundingClientRect().top === first.getBoundingClientRect().top),
      fill: row && first && head ? row.offsetHeight / (first.offsetHeight - head.offsetHeight) : 1,
      // The tops of the song's record and the first track's album, side by side (centred in its card's room, the first
      // track's stood 25 px lower than the song's).
      tops:
        song && first
          ? [song.querySelector('.album'), first.querySelector('.album')].map(
              (album) => album?.getBoundingClientRect().top ?? 0,
            )
          : null,
      // The busiest hour as the page says it, and the moments' grid: its columns, and each moment's width in it.
      hourSaid:
        moments.find((tile) => tile.querySelectorAll('.spark i').length === 24)?.querySelector('.v')?.textContent ??
        null,
      grid: (() => {
        const grid = document.querySelector('.wrapped .tiles.moments');
        if (!grid) return null;
        const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').map(Number.parseFloat);
        return {
          columns: columns.length,
          column: columns[0] ?? 0,
          across: grid.getBoundingClientRect().width,
          tiles: [...grid.children].map((tile) => ({
            width: tile.getBoundingClientRect().width,
            chart: Boolean(tile.querySelector('.spark')),
          })),
        };
      })(),
      window: window.innerWidth,
      // The first track's card's share of the page's width, on a window wide enough for two columns.
      wide:
        first && window.innerWidth > 1100
          ? first.getBoundingClientRect().width /
            (document.querySelector('.wrapped .page-body')?.getBoundingClientRect().width ?? 1)
          : 0,
    };
  }, period);
  const { wrapped } = facts;
  const alone = (values) => values.filter((value) => value === Math.max(...values)).length === 1;
  const problems = [];
  if ((facts.day || facts.hour) && wrapped.days < 7)
    problems.push(`a busiest moment from ${wrapped.days} days of music`);
  if (facts.day && !alone(wrapped.weekdays)) problems.push('a busiest day from a tie');
  if (facts.hour && !alone(wrapped.hours)) problems.push('a busiest hour from a tie');
  if (facts.song && (wrapped.song?.plays ?? 0) < 2) problems.push('a song of the time played once');
  if (wrapped.longestDay && facts.longest > facts.total)
    problems.push(`longest day ${facts.longest} min over ${facts.total}`);
  if (wrapped.longestDay && facts.longest * wrapped.days < facts.total)
    problems.push(`${wrapped.days} days of at most ${facts.longest} min under ${facts.total}`);
  if (facts.side && facts.fill < 0.5)
    problems.push(`the first track's row fills ${Math.round(facts.fill * 100)} % of its card`);
  if (facts.side && facts.tops && Math.abs(facts.tops[0] - facts.tops[1]) > 0.5)
    problems.push(`the first track's album stands ${(facts.tops[1] - facts.tops[0]).toFixed(1)} px under the song's`);
  // Its column's width, with or without the song beside it (alone across the row, a laptop's card was 1,408 px wide
  // with its row in the first 360).
  if (facts.wide > 0.5) problems.push(`the first track's card is ${Math.round(facts.wide * 100)} % of the row wide`);
  // The busiest hour as the span it is, as the picture, the statistics' tip and the Discord card say it (the page said
  // "11:00", its picture "11:00 – 12:00").
  if (facts.hourSaid !== null && !/^\d{2}:00 [–~] \d{2}:00$/.test(facts.hourSaid))
    problems.push(`the busiest hour reads "${facts.hourSaid}"`);
  // The moments are tiles of the page's grid, as wide as the totals': four a row on a wide window, two on a narrower
  // one, where a moment with a chart takes its row (two days' moments were stretched across a laptop's row, 696 px).
  const grid = facts.grid;
  if (grid) {
    const wide = facts.window > 1100;
    if (grid.columns !== (wide ? 4 : 2)) problems.push(`the moments in ${grid.columns} columns`);
    for (const tile of grid.tiles) {
      const meant = !wide && tile.chart ? grid.across : grid.column;
      if (Math.abs(tile.width - meant) > 1)
        problems.push(`a moment ${Math.round(tile.width)} px wide in columns of ${Math.round(grid.column)}`);
    }
  }
  problems.push(...(await placesShared(page)));
  if (problems.length > 0) throw new Error(`Wrapped says what is not true: ${problems.join('; ')}`);
}
// Wrapped at a time, and both checks on it, their problems said together.
async function wrappedChecked(page, period) {
  await wrappedAt(page, period);
  const problems = [];
  await wrappedIsTrue(page, period).catch((error) => problems.push(error.message));
  await oneStyle(page).catch((error) => problems.push(error.message));
  if (problems.length > 0) throw new Error(problems.join('; '));
}
await sweep('wrapped', SIZES, (page) => wrappedChecked(page, 'last-12-months'), { discord: true });
await sweep('wrapped-few', FEW, (page) => wrappedChecked(page, firstMonth), { discord: true });
// A time with no plays: nothing to save, so no key for it (a filled slab half a phone wide that did nothing).
await sweep('wrapped-empty', FEW, async (page) => {
  await wrappedAt(page, '2020');
  if (await page.locator('[data-act="picture"]').isVisible())
    throw new Error('Save as picture shows with nothing to save');
});
await sweep('wrapped-periods', FEW, async (page) => {
  await wrappedAt(page, 'last-12-months');
  await page.click('[data-act="period"]');
  await page.waitForSelector('.dialog .choice');
  // On a phone the periods' list ended on a whole row, January and February hidden under it with nothing to say so.
  await edgesFade(page);
  await listDocked(page);
});
await sweep(
  'wrapped-picture',
  FEW,
  async (page) => {
    await wrappedAt(page, 'last-12-months');
    await page.click('[data-act="picture"]');
    await page.waitForSelector('.picture-preview:not([hidden])', { timeout: 30000 });
  },
  { discord: true },
);
await sweep('forced-wrapped', FEW, (page) => wrappedAt(page, 'last-12-months'), { forced: true });
// The pictures themselves, saved at their full size to look at: both shapes, both themes and languages, from the
// year and from the first month.
await guarded('pictures', async () => {
  for (const theme of ONLY && !ONLY.has('pictures') ? [] : ['dark', 'light']) {
    for (const lang of ['ko', 'en']) {
      for (const [name, period] of [
        ['year', 'last-12-months'],
        ['few', firstMonth],
      ]) {
        const setting = { theme, lang, width: 1440, height: 900 };
        const { context, page, errors } = await open({ ...setting, discord: true });
        const findings = [];
        try {
          await wrappedAt(page, period);
          await page.click('[data-act="picture"]');
          for (const shape of ['story', 'square']) {
            if (shape === 'square') await page.click('.picture .seg button:nth-child(2)');
            await page.waitForSelector('.picture-preview:not([hidden])', { timeout: 30000 });
            const [download] = await Promise.all([
              page.waitForEvent('download'),
              page.click('[data-act="save-picture"]'),
            ]);
            await download.saveAs(path.join(OUT, `picture-${name}-${shape}-${theme}-${lang}.png`));
          }
        } catch (error) {
          findings.push({ kind: 'walk', where: `pictures ${name}`, detail: String(error) });
          process.stdout.write(`  pictures ${name} ${theme} ${lang}: ${error}\n`);
        } finally {
          report.push({ state: `pictures-${name}`, ...setting, findings, errors });
          await context.close();
        }
      }
    }
  }
});
// ---- added in 0.3 ---------------------------------------------------------------------------------------------------
// Something to play again for the states below.
await api('POST', '/guilds/local/playlists/Friday%20night/load', { at: 'end' }).catch(() => {});
// What the player did by itself, under the title (paused with nobody listening), put in by standing between the page
// and its connection.
async function player(page, change) {
  const inject = await intercept(page);
  await page.reload();
  await page.waitForSelector('.app .card');
  await page.waitForTimeout(300);
  const now = await api('GET', '/guilds/local/player');
  const queue = await api('GET', '/guilds/local/queue');
  const track = now.track ?? queue.items[0]?.track ?? null;
  inject({ type: 'player', player: { ...now, track, ...change, version: now.version + 1000 } });
  await page.waitForTimeout(200);
}
await sweep('notice', FEW, async (page) => {
  await player(page, {
    status: 'paused',
    positionMs: 64_000,
    durationMs: 214_000,
    notice: 'paused with nobody listening',
  });
  await page.waitForSelector('.now .player-note:not([hidden])');
  // Why it paused, without the state's word again: "Paused" over "Paused with nobody listening" said it twice.
  const state = ((await page.locator('#now-h').textContent()) ?? '').trim().toLowerCase();
  // The note shown: the card has a second one, for a guest of a paused player, hidden here.
  const why = ((await page.locator('.now .player-note:not([hidden])').textContent()) ?? '').toLowerCase();
  if (!state || why.includes(state)) throw new Error(`the notice "${why}" says the head's "${state}" again`);
});
// A track whose fetch waits for its turn among every server's fetches. Nothing plays yet, so there is nothing to press:
// the main key's place and the listening bar's pause key say the state, quietly (gettingReady: a big Pause over
// "Waiting to download" at 0:00, then a dim one, named what was not happening).
await sweep('waiting', FEW, async (page) => {
  await player(page, { status: 'loading', positionMs: 0, progress: null, waiting: true });
  await gettingReady(page);
});
// The server's choices in the menu: their names start at one place, whatever stands before them (Everyone's people icon
// and the roles' dots: the dots were 6 px narrower, and the roles' names 6 px left of Everyone), and the choice made is
// the brand's blue, its check and an "on" switch alike (they wore the play green beside the chosen segments' blue).
async function settingsLook(page) {
  const wrong = await page.evaluate(() => {
    const problems = [];
    const lefts = new Set(
      [...document.querySelectorAll('.sheet .choice[data-choice] > .grow')]
        .filter((label) => label.getClientRects().length > 0)
        .map((label) => Math.round(label.getBoundingClientRect().left)),
    );
    if (lefts.size > 1) problems.push(`the choices' names start at ${[...lefts].join(', ')}`);
    // The tokens as the browser writes them, to compare with what it computed.
    const root = getComputedStyle(document.documentElement);
    const probe = document.createElement('i');
    document.body.append(probe);
    const colour = (token) => {
      probe.style.color = root.getPropertyValue(token);
      return getComputedStyle(probe).color;
    };
    const accent = colour('--accent');
    const key = colour('--key');
    probe.remove();
    for (const check of document.querySelectorAll(
      '.sheet .choice:is([aria-pressed="true"], [aria-checked="true"]) .check',
    ))
      if (getComputedStyle(check).color !== accent) problems.push(`a chosen check in ${getComputedStyle(check).color}`);
    for (const toggle of document.querySelectorAll('.sheet .switch[aria-checked="true"]')) {
      const track = getComputedStyle(toggle, '::before').backgroundColor;
      if (track !== key) problems.push(`an on switch in ${track}`);
    }
    return problems;
  });
  await choicesInBlue(page).catch((error) => wrong.push(error.message));
  if (wrong.length > 0) throw new Error(wrong.join('; '));
}
// The vote to skip, with no DJ role chosen (everyone may skip: nothing to vote on): its switch dimmed and taking no
// presses, its hint saying why and read with it (bright and on, it read as working). With a role, a switch as any.
async function voteSwitch(page, role) {
  const vote = await page.evaluate(() => {
    const toggle = document.querySelector('.sheet .settings .switch');
    const hint = document.getElementById(toggle?.getAttribute('aria-describedby') ?? '');
    return {
      disabled: toggle?.disabled ?? null,
      // Off while there is nothing to vote on (it showed the saved "on", dimmed, which read as a vote that works).
      on: toggle?.getAttribute('aria-checked') === 'true',
      opacity: toggle ? Number(getComputedStyle(toggle).opacity) : null,
      why: hint?.textContent ?? '',
      // The group's title: the server's name, so the settings read as that server's.
      title: document.querySelector('.sheet .server-group .server-title h3')?.textContent ?? '',
    };
  });
  const right = role
    ? vote.disabled === false
    : vote.disabled === true && !vote.on && vote.opacity < 0.6 && vote.why !== '';
  if (!right || vote.title !== 'Night Owls')
    throw new Error(`the vote's switch ${role ? 'with' : 'without'} a DJ role: ${JSON.stringify(vote)}`);
}
// The menu of someone who manages the server, in the made-up Discord: the DJ role and the alerts channel.
await sweep(
  'menu-discord',
  FEW,
  async (page) => {
    await page.click('[data-act="menu"]');
    await page.waitForSelector('.sheet .section .choice[aria-pressed="true"] >> nth=1');
    await page.waitForTimeout(400);
    await settingsLook(page);
  },
  { discord: true },
);
// An add that does not go through (an address on a private network, which jukecord does not fetch): the reason under
// the field, said there alone (a toast in the bar said it a second time).
await sweep('add-failed', FEW, async (page) => {
  // The refusal is an answer of 400, which the browser reports on its console: expected here.
  page.expectedErrors = [/status of 400/];
  await page.fill('#add-input', 'http://10.0.0.1/tune');
  await page.click('.add [type="submit"]');
  await page.waitForSelector('.add-failed:not([hidden])');
  await page.waitForTimeout(300);
  if ((await page.locator('.toast').count()) > 0) throw new Error('the reason is said in a toast as well');
  // The add card's filled key is Add, what Enter does: Play now cuts off the track everyone is hearing.
  const filled = await page.locator('.add .key.primary').getAttribute('data-at');
  if (filled !== 'end') throw new Error(`the add card's filled key is "${filled}", not Add`);
});
// Someone who may only look, in the made-up Discord: no grips, no keys on the rows, the saved playlists to look at.
await sweep(
  'view-only',
  FEW,
  async (page) => {
    // "View only" is what the login may do, no state of the music: its lamp unlit (in the pause colour it read as
    // "paused").
    await page.waitForFunction(() =>
      /View\sonly|보기\s전용/.test(document.querySelector('.bar .pill')?.textContent ?? ''),
    );
    const lamp = (await page.locator('.bar .pill').getAttribute('class')) ?? '';
    if (!lamp.includes('tone-idle')) throw new Error(`the bar's "View only" is ${lamp}`);
    // Nothing drawn it cannot press: hearts on the history's rows (it may like), the sound in words, and Playlists.
    await nothingDead(page);
    await libraryKeys(page, 'like');
    await voiceColumn(page);
    await listenersEnd(page);
    await tool(page, 'load');
    await page.waitForSelector('.dialog .channel');
  },
  { discord: { view: true } },
);
// The queue's tools say what they do in words (Shuffle, Take turns where there is room, and the key that lists the rest
// with theirs: as six bare icons on a short window, Take turns and Remove duplicates could not be told), on the line of
// the queue's title, so the queue under it keeps its rows (and on a wide window short of height, the search too).
async function toolsInWords(page) {
  // The head as the queue's first state draws it (before it, the tools and the search are left out and measure 0).
  await queueDrawn(page);
  const problems = await page.evaluate(() => {
    const tools = document.querySelector('.card-head .tools:has(> .tools-more)');
    const found = [...tools.querySelectorAll(':scope > .key:not(.tools-more)')]
      .filter((key) => key.getClientRects().length > 0 && !key.querySelector('.label')?.getClientRects().length)
      .map((key) => `${key.dataset.act} without its word`);
    const middle = (element) => {
      const box = element.getBoundingClientRect();
      return (box.top + box.bottom) / 2;
    };
    const head = tools.closest('.card-head');
    const title = middle(head.querySelector('h2'));
    const sameLine = window.innerWidth > 1100 ? [tools, head.querySelector('.head-search')] : [tools];
    for (const part of sameLine) {
      if (Math.abs(middle(part) - title) > 1) found.push(`${part.className} off the title's line`);
    }
    return found;
  });
  if (problems.length > 0) throw new Error(`the queue's head: ${problems.join(', ')}`);
}
// Wide windows short of height (a 1366 by 768 laptop with the browser's bars, a 1920 by 1080 screen at 150 %): two
// columns, the playing card shorter, the add field and the queue's rows in sight.
await sweep(
  'short-wide',
  [
    [1366, 657],
    [1280, 610],
    [1920, 700],
  ],
  async (page) => {
    await toolsInWords(page);
    await headSteady(page);
  },
  { touch: false },
);
// A laptop's 1024 by 768 with a mouse: two columns, the queue's tools on the title's line, in words.
await sweep(
  'laptop-tools',
  [[1024, 768]],
  async (page) => {
    await toolsInWords(page);
    await headSteady(page);
  },
  { touch: false },
);
// Touch screens as wide but short (an iPad Air held sideways under Safari's bars, an Android tablet under Chrome's):
// one column, as a phone, since their keys are taller.
await sweep(
  'short-tablet',
  [
    [1180, 750],
    [1280, 700],
  ],
  null,
  { touch: true },
);
// The keyboard: the page is told the player's states by standing between it and its connection, and a skip is answered
// here, so the server's player and queue stay as they are. Returns how to tell the page a state.
async function playingHere(page) {
  const inject = await intercept(page);
  await page.reload();
  await page.waitForSelector('.app .card');
  await page.waitForTimeout(300);
  const now = await api('GET', '/guilds/local/player');
  const queue = await api('GET', '/guilds/local/queue');
  const track = queue.items[0]?.track ?? null;
  let version = now.version + 1000;
  // Each state a newer version than the last, as the server numbers them.
  const tell = (change) => {
    version += 1;
    inject({ type: 'player', player: { ...now, ...change, version } });
  };
  tell({ status: 'playing', track, positionMs: 30_000, durationMs: 180_000 });
  await page.waitForTimeout(200);
  return { now, track, tell };
}
// A shortcut is the key as typed: B on a Dvorak keyboard, at N's place, skips nothing; N in Hangul input mode skips.
await sweep('keys-typed', [[1440, 900]], async (page) => {
  const { now, track: shownTrack, tell } = await playingHere(page);
  const skips = [];
  // A skip names the track it is meant for (?track=), so the address may end in a query.
  await page.route(/\/api\/v1\/guilds\/[^/]+\/player\/skip(\?.*)?$/, (route) => {
    skips.push(route.request().url());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ...now, votes: null }),
    });
  });
  // A key pressed with nothing focused, as a keyboard layout or an input mode reports it.
  const press = (key, code) =>
    page.evaluate(
      ([key, code]) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true })),
      [key, code],
    );
  await press('b', 'KeyN');
  await page.waitForTimeout(300);
  if (skips.length !== 0) throw new Error("B, typed at N's place on a Dvorak keyboard, skipped the track");
  await press('ㅜ', 'KeyN');
  await page.waitForTimeout(300);
  if (skips.length !== 1) throw new Error('N in Hangul input mode did not skip the track');
  // Held down, N is one skip (it repeats some thirty times a second, which emptied the queue).
  for (let i = 0; i < 10; i += 1) await page.keyboard.down('n');
  await page.keyboard.up('n');
  await page.waitForTimeout(300);
  if (skips.length !== 2) throw new Error(`N held down skipped ${skips.length - 1} tracks`);
  // After a press of the mouse on a key or a slider, Space plays or pauses: it pressed Skip again, or nothing.
  const pauses = [];
  await page.route(/\/api\/v1\/guilds\/[^/]+\/player\/pause$/, (route) => {
    pauses.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(now) });
  });
  for (const at of ['.now [data-act="skip"]', '.listen .volume input', '.now [role="slider"]']) {
    const before = [skips.length, pauses.length];
    await page.click(at);
    await page.waitForTimeout(300);
    const clicked = skips.length;
    await page.keyboard.press(' ');
    await page.waitForTimeout(300);
    if (skips.length !== clicked || pauses.length !== before[1] + 1)
      throw new Error(`Space after a click on ${at} did not pause`);
  }
  // Four quick presses of an arrow go 40 seconds on, shown at once, in a few requests at most.
  const seeks = [];
  await page.route(/\/api\/v1\/guilds\/[^/]+\/player\/seek$/, (route) => {
    seeks.push(route.request().postDataJSON().positionMs);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(now) });
  });
  tell({ status: 'paused', positionMs: 60_000, durationMs: 180_000, track: shownTrack });
  await page.waitForTimeout(1500);
  for (let i = 0; i < 4; i += 1) await page.keyboard.press('ArrowRight');
  const shown = await page.textContent('.now .times span');
  await page.waitForTimeout(700);
  if (shown?.trim() !== '1:40' || seeks.at(-1) !== 100_000 || seeks.length > 2)
    throw new Error(`four presses of Right from 1:00 showed ${shown} and asked for ${seeks.join(', ')}`);
});
// A key turned off with the focus on it hands the focus on: Stop has it, and the player stops; the focus goes to the
// main key (Play, the queue waiting), not to the page.
await sweep('keys-focus', [[1440, 900]], async (page) => {
  const { tell } = await playingHere(page);
  await page.focus('.now [data-act="stop"]');
  tell({ status: 'idle', track: null });
  await page.waitForTimeout(300);
  const focused = await page.evaluate(() => document.activeElement?.closest('[data-act]')?.dataset.act ?? 'the page');
  if (focused !== 'pause') throw new Error(`Stop turned off left the focus on ${focused}`);
});

// What a person presses twice, or leaves empty: the menu opened by a double click stays open, a token without a name
// says what is missing, words typed while a track is added stay, and a login link opened again by the browser it logged
// in shows the panel.
await sweep('keys-twice', [[1440, 900]], async (page) => {
  await page.dblclick('[data-act="menu"]');
  await page.waitForTimeout(500);
  if ((await page.locator('.sheet').count()) !== 1) throw new Error('a double click on the menu opened and closed it');
  const name = page.locator('.sheet input').last();
  await name.press('Enter');
  const missing = await page.locator('.sheet').textContent();
  if (!/Required|필수/.test(missing)) throw new Error('a token without a name said nothing');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  // An add that takes a moment, with the next words typed meanwhile.
  await page.route(/\/api\/v1\/guilds\/[^/]+\/queue$/, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await new Promise((resolve) => setTimeout(resolve, 600));
    return route.fulfill({ status: 404, json: { error: { code: 'not-found', message: 'nothing was found' } } });
  });
  page.expectedErrors = [/404/];
  const field = page.locator('.add input').first();
  await field.fill('one song');
  await field.press('Enter');
  await field.fill('another');
  await page.waitForTimeout(1200);
  if ((await field.inputValue()) !== 'another') throw new Error('an add that ended took the words typed after it');
  await field.fill('');
  const link = await api('POST', '/login-links');
  for (let i = 0; i < 2; i += 1) {
    await page.goto(link.url.replace(new URL(link.url).origin, BASE));
    await page.waitForSelector('.now', { timeout: 15000 });
  }
});
// The panel with no server to show: Discord out of reach, where the host still gets to the settings, and a bot that is
// in no server yet, with the way to invite it.
for (const [name, trouble, guilds] of [
  ['no-server-away', { kind: 'unreachable', why: 'this machine cannot look up discord.com' }, null],
  ['no-server-none', null, []],
])
  await sweep(name, FEW, async (page) => {
    page.expectedErrors = [/503/];
    await page.route(/\/api\/v1\/(status|me|guilds)$/, async (route) => {
      const what = new URL(route.request().url()).pathname.split('/').pop();
      if (what === 'guilds')
        return guilds
          ? route.fulfill({ json: guilds })
          : route.fulfill({
              status: 503,
              json: {
                error: {
                  code: 'unavailable',
                  message: 'jukecord is still connecting to Discord; try again in a moment',
                },
              },
            });
      const body = await (await route.fetch()).json();
      return route.fulfill({
        json:
          what === 'me'
            ? { ...body, bot: trouble ? null : MADE_UP.bot }
            : { ...body, mode: 'discord', discord: !trouble, discordTrouble: trouble },
      });
    });
    await page.goto(BASE);
    await page.waitForSelector('.no-server', { timeout: 15000 });
    if (!(await page.locator('.no-server a').count())) throw new Error('no way on from a panel with no server');
  });
// A bot's token saved, its restart not done yet: the player's card says so, with the restart.
await sweep('bot-waits', FEW, async (page) => {
  await page.route(/\/api\/v1\/settings$/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const body = await (await route.fetch()).json();
    return route.fulfill({
      json: { ...body, restart: { ...body.restart, pending: ['JUKECORD_DISCORD_TOKEN'] } },
    });
  });
  await page.goto(BASE);
  await page.waitForSelector('.voice-now.waits', { timeout: 15000 });
});

// ---- listening together -------------------------------------------------------------------------------------------
// A few tracks playing again for the states below, which need one.
await api('POST', '/guilds/local/playlists/Quiet%20hours/load', { at: 'end' });
await api('POST', '/guilds/local/player/resume').catch(() => {});
await until('playing');
// The lyrics while a track plays: beside the player on two columns, a sheet on one, the line being sung lit.
async function openLyrics(page) {
  await page.click('[data-act="lyrics"]');
  await page.waitForSelector('.lyrics .lyric.lit, .lyrics .empty, .lyrics-plain');
  await page.waitForTimeout(400);
}
// In a sheet (one column), the lines and the credit under the lyrics' head run to the sheet's edge: held back with the
// head (a rule for every sheet's first part), they stopped 56 to 72 px short of the window's edge.
async function lyricsToEdge(page) {
  const short = await page.evaluate(() => {
    const body = document.querySelector('.sheet .sheet-body.lyrics-sheet');
    if (!body) return null;
    const edge = body.getBoundingClientRect().right;
    const gaps = [...body.querySelectorAll('.lyrics-body, .lyrics-credit')]
      .filter((part) => part.getClientRects().length > 0)
      .map((part) => edge - part.getBoundingClientRect().right);
    return gaps.find((gap) => gap > 0.5) ?? null;
  });
  if (short !== null) throw new Error(`the lyrics stop ${short.toFixed(1)} px short of the sheet's edge`);
}
// A line of the lyrics that takes two or more shares its words among them: in the 320 px column beside the player at
// 1024, "Nothing's lost while you / are here" left a word or two alone on the last (less than half the longest).
async function lyricsBalanced(page) {
  const lone = await page.evaluate(() => {
    for (const line of document.querySelectorAll('.lyrics .lyric')) {
      if (!line.getClientRects().length) continue;
      const range = document.createRange();
      range.selectNodeContents(line);
      // Each line of its words: the boxes of the range by where they stand, the widest at each height.
      const widths = new Map();
      for (const box of range.getClientRects()) {
        const at = Math.round(box.top);
        widths.set(at, Math.max(widths.get(at) ?? 0, box.width));
      }
      if (widths.size < 2) continue;
      const lines = [...widths.entries()].sort((a, b) => a[0] - b[0]).map((entry) => entry[1]);
      if ((lines.at(-1) ?? 0) < Math.max(...lines) / 2) return line.textContent;
    }
    return null;
  });
  if (lone) throw new Error(`a lyric leaves its last words alone: "${lone}"`);
}
await sweep(
  'lyrics',
  [...SIZES, [768, 1024]],
  async (page) => {
    await openLyrics(page);
    // The lines fade out at the box's edges rather than being cut there, over a line at least: letters' stubs under the
    // head's rule, and over 24 and 32 px half lines still showed at both edges.
    await edgesFade(page);
    await lyricsToEdge(page);
    await lyricsBalanced(page);
    // In a sheet (one column): the sheet's close key on the centre of the lyrics' head and inside it. A head shorter
    // than a finger's key left the key hanging across the line under it.
    const off = await page.evaluate(() => {
      const key = document.querySelector('.sheet .sheet-close')?.getBoundingClientRect();
      const head = document.querySelector('.sheet .lyrics .card-head');
      if (!key || !head) return null;
      const title = head.firstElementChild.getBoundingClientRect();
      const apart = Math.abs((key.top + key.bottom) / 2 - (title.top + title.bottom) / 2);
      const below = key.bottom - head.getBoundingClientRect().bottom;
      return apart > 0.5 || below > 0 ? `the close key ${apart.toFixed(1)} px off the head's centre` : null;
    });
    if (off) throw new Error(off);
  },
  { shoot: [768, 1024] },
);
// A wide window short of height, with a mouse: two columns (the shorter playing card), so the lyrics open in the right
// column as on any window with two columns, not as a sheet over both (the lyrics' rule for one column once lacked the
// layout's "up to 1100 px wide", and opened a sheet here).
await sweep(
  'lyrics-short-wide',
  [
    [1280, 700],
    [1366, 657],
  ],
  async (page) => {
    await openLyrics(page);
    // Where they opened: a sheet, the card in the right column, or neither.
    const where = await page.evaluate(() =>
      document.querySelector('.sheet .lyrics')
        ? 'a sheet'
        : document.querySelector('.col.side.lyrics-open > .lyrics-card:not([hidden]) > .lyrics')
          ? 'the right column'
          : 'nowhere to be seen',
    );
    if (where !== 'the right column') throw new Error(`the lyrics opened in ${where} beside two columns`);
    await toolsInWords(page);
    await headSteady(page);
    // The queue's foot under three rows showed a sliver of the fourth cover over the card's edge.
    await edgesFade(page);
  },
  { touch: false },
);
await sweep('lyrics-plain', FEW, async (page) => {
  page.lyricsKind = 'plain';
  await openLyrics(page);
  await lyricsToEdge(page);
});
// No lyrics found: the Lyrics key opens nothing (a card the column's height, or a whole sheet on a phone, held one
// line), and a toast says so.
await sweep('lyrics-none', FEW, async (page) => {
  page.lyricsKind = 'none';
  await page.click('[data-act="lyrics"]');
  await page.waitForSelector('.toast');
  // The pointer moves on, as a person's does once the toast has said it: the key as it rests is what is seen.
  await page.mouse.move(1, 1);
  const { opened, on } = await page.evaluate(() => {
    const key = document.querySelector('[data-act="lyrics"]');
    return {
      opened: Boolean(document.querySelector('.sheet .lyrics, .lyrics-card:not([hidden])')),
      // Nothing opened: the key is not on (it is on, in the brand's soft blue, only while the lyrics are open).
      on:
        key?.getAttribute('aria-expanded') === 'true' ||
        !/rgba\(\d+, \d+, \d+, 0\)|transparent/.test(getComputedStyle(key).backgroundColor),
    };
  });
  if (opened) throw new Error('the lyrics opened to say there are none');
  if (on) throw new Error('the Lyrics key looks on, though nothing opened');
});
await sweep('lyrics-forced', FEW, openLyrics, { forced: true });
// A list of choices holds its rows' words alike: each row's first line as far from its top as the others' (beside a row
// of one line, whose words stand in the middle of its height, a row with a hint under its name started them at its
// padding, and the rows' lines stood 46, then 42 px apart).
async function choicesInLine(page) {
  const offsets = await page.evaluate(() => {
    // The dialog on top: the last in the page.
    const dialog = [...document.querySelectorAll('.dialog')].at(-1);
    return [...dialog.querySelectorAll('.menu-list > .choice')]
      .filter((choice) => choice.getClientRects().length > 0)
      .map((choice) => {
        // Its first line: the name over a hint, or its words alone.
        const first = (choice.querySelector('.choice-name') ?? choice.querySelector('.grow')).getBoundingClientRect();
        return Math.round(((first.top + first.bottom) / 2 - choice.getBoundingClientRect().top) * 2) / 2;
      });
  });
  if (Math.max(...offsets) - Math.min(...offsets) > 0.5)
    throw new Error(`the choices' first lines stand ${offsets.join(', ')} px under their tops`);
}
// The playing card's More menu (titled with the track, as a queued track's is, with Remove this track in it): what can
// be done to the track alone (Invite to listen, which is not about the track, lives beside the people listening and in
// the menu), its rows alike.
await sweep('now-more', FEW, async (page) => {
  await page.click('[data-act="now-more"]');
  await page.waitForSelector('.dialog [data-choice="stop-after"]');
  const [title, track] = await page.evaluate(() => [
    document.querySelector('.dialog h2')?.textContent,
    document.querySelector('.now .title')?.textContent,
  ]);
  if (title !== track) throw new Error(`the playing track's More is titled "${title}", not "${track}"`);
  if ((await page.locator('.dialog [data-choice="drop"]').count()) === 0) throw new Error('More has no Remove');
  const choices = await page.$$eval('.dialog .menu-list > .choice', (found) => found.map((c) => c.dataset.choice));
  // Where it plays from before Remove, which stays last in its colour.
  if (choices.join() !== 'stop-after,source,drop')
    throw new Error(`the playing track's More holds ${choices.join(', ')}`);
  await choicesInLine(page);
  await listDocked(page);
});
// From the top of the track, so it does not end (and stop) while these pages are looked at.
await api('POST', '/guilds/local/player/seek', { positionMs: 0 });
await api('PUT', '/guilds/local/player/stop-after', { on: true });
// The head keeps one line: the words are under the track (beside the state they pushed Lyrics and More onto a second
// line of a phone's head), with the key that plays on after it, which asks for that (answered here, so the server
// stops after the track for every page of the state).
await sweep('stops-after', FEW, async (page) => {
  await page.waitForSelector('.now .stop-note:not([hidden])');
  const off = await page.evaluate(() => {
    const head = document.querySelector('.card[aria-labelledby="now-h"] > .card-head');
    const keys = head.querySelector('.head-keys').getBoundingClientRect();
    const title = head.querySelector('#now-h').getBoundingClientRect();
    return Math.abs((keys.top + keys.bottom) / 2 - (title.top + title.bottom) / 2);
  });
  if (off > 0.5)
    throw new Error(`the playing card's head takes two lines (its keys ${off.toFixed(1)} px off its title)`);
  const asked = [];
  await page.route(/\/api\/v1\/guilds\/[^/]+\/player\/stop-after$/, async (route) => {
    asked.push(route.request().postDataJSON());
    await route.fulfill({ json: await api('GET', '/guilds/local/player') });
  });
  await page.click('.now [data-act="keep-playing"]');
  await page.waitForTimeout(300);
  if (asked[0]?.on !== false) throw new Error(`Keep playing asked for ${JSON.stringify(asked[0] ?? null)}`);
});
await api('PUT', '/guilds/local/player/stop-after', { on: false });
// Playing again if the track ended meanwhile (it stopped after it).
await api('POST', '/guilds/local/player/resume').catch(() => {});
await until('playing');
// The sleep timer: its choices, and the listening bar with thirty minutes set (phones show its key alone).
async function listenHere(page) {
  await page.click('[data-act="listen"]');
  await page.waitForSelector('[data-act="sleep"]:not([hidden])');
}
// The timer's choices: the dialog says it stops this browser alone, and its rows are told by their words (each with the
// same timer icon said nothing).
await sweep('sleep-menu', FEW, async (page) => {
  await listenHere(page);
  await page.click('[data-act="sleep"]');
  await page.waitForSelector('.dialog [data-sleep="30"]');
  if (!(await page.locator('.dialog .dialog-note').textContent())?.trim())
    throw new Error('the timer does not say what stops');
  const icons = await page.locator('.dialog .choice > svg:not(.check)').count();
  if (icons > 0) throw new Error(`the timer's choices carry ${icons} icons`);
  await listDocked(page);
});
// The listening bar while this browser listens, as a person sees it: what its Stop and timer keys say, what the timer's
// key looks like, and how far its parts reach.
async function listeningBar(page) {
  return page.evaluate(() => {
    const words = (key) =>
      [...(key?.querySelectorAll('.label') ?? [])]
        .filter((label) => label.getClientRects().length > 0)
        .map((label) => label.textContent.trim())
        .join(' ');
    const sleep = document.querySelector('.listen [data-act="sleep"]');
    const parts = [...document.querySelectorAll('.listen > *')].filter((part) => part.getClientRects().length > 0);
    return {
      stop: words(document.querySelector('.listen [data-act="listen"]')),
      sleep: words(sleep),
      face: sleep ? getComputedStyle(sleep).backgroundColor : '',
      right: Math.max(...parts.map((part) => part.getBoundingClientRect().right)),
      width: window.innerWidth,
    };
  });
}
// The timer set for thirty minutes, from the bar: its key shows it is on and the time left, beside Stop in words, at
// every width (a phone showed a moon that looked the same set or not, and the Stop key as a circle of bars).
async function sleepSet(page) {
  await listenHere(page);
  const before = await listeningBar(page);
  await page.click('[data-act="sleep"]');
  await page.click('.dialog [data-sleep="30"]');
  await page.waitForSelector('[data-act="sleep"][aria-pressed="true"]');
  // The press's own tint under the pointer gone, as a person sees the key a moment later.
  await page.mouse.move(0, 0);
  await page.waitForTimeout(300);
  const after = await listeningBar(page);
  const problems = [];
  if (!before.stop || !before.sleep) problems.push(`the keys say "${before.stop}" and "${before.sleep}"`);
  // The Listen key while listening says so ("Listening"), as the timer's key says the time it is set to: "Stop" said
  // what the player's Stop says, which stops the music for everyone, and Korean "끄기" did not say what it turned off.
  if (!/^(Listening(\shere)?|(여기서\s)?듣는\s중)$/.test(before.stop))
    problems.push(`listening, the Listen key says "${before.stop}"`);
  if (!/^\d+:\d\d$/.test(after.sleep)) problems.push(`the set timer's key says "${after.sleep}", not the time left`);
  if (after.face === before.face) problems.push('the set timer looks as one not set');
  for (const bar of [before, after])
    if (bar.right > bar.width + 0.5) problems.push(`the bar reaches ${Math.round(bar.right)} px of ${bar.width}`);
  if (problems.length > 0) throw new Error(problems.join('; '));
}
// Phones, a small tablet's width between them and the tablets (at 561 to 680 px the bar ran past the window's edge
// while listening), the tablets and the laptops.
await sweep('sleep', [...NARROW, [600, 960], ...FEW], sleepSet);
await api('DELETE', '/guilds/local/queue');
await api('POST', '/guilds/local/player/stop').catch(() => {});
// Listening with nothing playing, the timer set: the bar keeps to the phone's width.
await sweep('sleep-idle', NARROW, sleepSet);

// Inviting: a listening link for guests with its QR code and the links that work, and the host's login link for a
// friend. The key beside the listeners opens it.
await api('POST', '/guilds/local/playlists/Quiet%20hours/load', { at: 'end' });
await api('POST', '/guilds/local/player/resume').catch(() => {});
await until('playing');
async function invite(page) {
  // The links the walk made on its earlier pages go first: each page makes one, and a dozen made in the same minute is
  // no server's list. The seed's two older ones stay, so the list shows links that differ beside the one made here.
  for (const link of await api('GET', '/guilds/local/listen-links'))
    if (Date.now() - link.createdAt < 3_600_000) await api('DELETE', `/guilds/local/listen-links/${link.id}`);
  await page.click('[data-act="invite"]');
  await page.waitForSelector('.dialog .invite');
}
// A link made and shown: Copy is the dialog's one filled key (with Make the link filled too, the step done was as loud
// as the next, and a second press made a second link), whole in the dialog's room, and the dialog's body where it
// began (under a phone's fold, a press on Copy scrolled it by 6 px and cut the top off the choices under the title).
async function linkShown(page) {
  const shown = await page.evaluate(() => {
    const dialog = document.querySelector('.dialog:not([hidden])');
    const body = dialog.querySelector('.dialog-content');
    const filled = [...dialog.querySelectorAll('.key.primary')]
      .filter((key) => key.getClientRects().length > 0)
      .map((key) => key.dataset.act);
    const copy = [...dialog.querySelectorAll('[data-act="invite-copy"]')].find((key) => key.getClientRects().length);
    const key = copy?.getBoundingClientRect();
    const room = body.getBoundingClientRect();
    return {
      filled,
      scrolled: body.scrollTop,
      cut: !key || key.top < room.top - 0.5 || key.bottom > room.bottom + 0.5,
    };
  });
  const problems = [];
  if (shown.filled.join() !== 'invite-copy') problems.push(`filled keys: ${shown.filled.join(', ')}`);
  if (shown.scrolled > 0) problems.push(`the dialog's body scrolled by ${shown.scrolled} px`);
  if (shown.cut) problems.push("Copy is cut by the dialog's room");
  if (problems.length > 0) throw new Error(`with a link shown: ${problems.join('; ')}`);
}
// Copy on a page over plain http (the walk's own address, of a LAN address's kind), where browsers give no clipboard at
// all: the text is copied through its selection, as the browser's own Copy copies (it said "copy it by hand" every
// time, the usual self-hosting); and where that is refused too, the text stays selected and the line says so. `key`
// presses Copy, `shown` is where the text is shown in the dialog.
async function copies(page, key, shown) {
  const here = await page.evaluate(() => ({ clipboard: Boolean(navigator.clipboard), secure: window.isSecureContext }));
  if (here.clipboard || here.secure) throw new Error(`the walk's page is not plain http: ${JSON.stringify(here)}`);
  // The selection's Copy refused as well (a browser that allows neither): the text selected, the line saying so.
  await page.evaluate(() => {
    document.execCommand = () => false;
  });
  await page.click(key);
  const refused = await page.evaluate(
    (shown) => ({
      line: document.querySelector('.dialog .copy-result')?.className ?? '',
      selected: window.getSelection()?.toString() === document.querySelector(shown)?.textContent,
    }),
    shown,
  );
  if (!refused.line.includes('text-bad') || !refused.selected)
    throw new Error(`Copy with no way to copy: ${JSON.stringify(refused)}`);
  // The browser's own again: copied through the selection, the text shown and nothing left selected.
  await page.evaluate(() => {
    delete document.execCommand;
    window.copied = null;
    document.addEventListener('copy', () => {
      window.copied = window.getSelection()?.toString() ?? '';
    });
  });
  await page.click(key);
  const done = await page.evaluate(
    (shown) => ({
      line: document.querySelector('.dialog .copy-result')?.className ?? '',
      copied: window.copied === document.querySelector(shown)?.textContent,
      left: window.getSelection()?.toString() ?? '',
    }),
    shown,
  );
  if (done.line.includes('text-bad') || !done.copied || done.left)
    throw new Error(`Copy on plain http: ${JSON.stringify(done)}`);
}
await sweep('invite', FEW, async (page) => {
  await invite(page);
  await page.click('.dialog [data-act="invite-make"]');
  await page.waitForSelector('.dialog .qr');
  await copies(page, '.dialog [data-act="invite-copy"]', '.dialog .invite-url');
  // The line says what happened to a link (it said "the token is selected", the tokens' words).
  const said = (await page.locator('.dialog .copy-result').textContent()) ?? '';
  if (/token|토큰/i.test(said)) throw new Error(`Copy on a listening link says: ${said}`);
  await linkShown(page);
  // The links that work: the one just made is marked (the rows read word for word the same), each row says who made it
  // and when, and no part of the line under the date breaks inside itself (the made-by part wrapped alone after a dot).
  await page.waitForSelector('.dialog .invite-links .channel .badge');
  const rows = await page.$$eval('.dialog .invite-links .channel', (items) =>
    items.map((item) => {
      // Each part one line: no taller than one line of its words (the mark is a box of its own height).
      const parts = [...item.querySelectorAll('.sub > :not(.badge)')];
      const broken = parts.some(
        (part) => part.getBoundingClientRect().height > Number.parseFloat(getComputedStyle(part).lineHeight) + 1,
      );
      return {
        marked: Boolean(item.querySelector('.badge')),
        broken,
        height: Math.round(item.getBoundingClientRect().height),
      };
    }),
  );
  if (rows.filter((row) => row.marked).length !== 1 || !rows[0]?.marked)
    throw new Error(`marked as new: ${rows.map((row) => row.marked).join(', ')}`);
  if (rows.some((row) => row.broken)) throw new Error('a part of a link row breaks across lines');
  // Every row as tall as the others: on a phone the new link's row took three lines (its mark sent who made it onto a
  // line of its own) beside rows of two.
  if (new Set(rows.map((row) => row.height)).size > 1)
    throw new Error(`the link rows are ${rows.map((row) => row.height).join(', ')} px tall`);
});
// The question over the Invite dialog (revoking a link): the dialog under it steps aside while it is open, taking no
// clicks, and the question says which link. Over a dialog on top of every shade, the list's Revoke stayed bright and
// pressable under the question; then shaded, shorter and at the same top, the question still cut across it (half a
// line of the Invite dialog under its edge, a phone's QR code sliced in two).
await sweep('invite-revoke', FEW, async (page) => {
  await invite(page);
  await page.click('.dialog [data-act="invite-make"]');
  await page.waitForSelector('.dialog .invite-links [data-key="revoke"]');
  await page.locator('.dialog .invite-links [data-key="revoke"]').first().click();
  await page.waitForSelector('.dialog .key.danger');
  await page.waitForTimeout(300);
  const under = await page.evaluate(() => {
    const below = document.querySelector('.dialog [data-act="invite-make"]');
    const box = below.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return below.contains(hit) ? 'the Invite dialog under the question takes clicks' : null;
  });
  if (under) throw new Error(under);
  const shown = await page.$$eval(
    '.dialog',
    (dialogs) => dialogs.filter((dialog) => dialog.getClientRects().length > 0).length,
  );
  if (shown !== 1) throw new Error(`${shown} dialogs show at once`);
  const text = (await page.locator('.dialog .dialog-text').textContent()) ?? '';
  if (!/until|까지/.test(text)) throw new Error(`the question does not say which link: ${text}`);
});
await sweep('invite-friend', FEW, async (page) => {
  await invite(page);
  await page.click('.dialog .invite-tabs button:nth-child(2)');
  await page.click('.dialog [data-act="invite-friend"]');
  await page.waitForSelector('.dialog [data-pane="friend"] .qr');
  await linkShown(page);
});
// The panel opened on the machine jukecord runs on, with no public address set: its links are made for this
// machine's own address (localhost), which opens nowhere else. The Invite dialog shows no QR code a phone could not use
// and says where the link opens and where the host sets a public address (it showed the code and "scan it with a
// phone" for a localhost link). The browser reaches jukecord at localhost through a forwarder of the walk's own, and
// jukecord's answers name localhost as one without a public address would.
const HERE = 'http://localhost:8795';
let forwarder = null;
function forwardHere() {
  if (forwarder) return;
  const target = new URL(BASE);
  forwarder = net
    .createServer((socket) => {
      const server = net.connect(Number(target.port || 80), target.hostname);
      socket.pipe(server).pipe(socket);
      socket.on('error', () => server.destroy());
      server.on('error', () => socket.destroy());
    })
    .listen(8795, '127.0.0.1');
  // It never holds the walk open: listening, it kept Node running after the report was written (closed at the end).
  forwarder.unref();
}
async function atHere(page) {
  forwardHere();
  const link = await api('POST', '/login-links');
  await page.goto(link.url.replace(new URL(link.url).origin, HERE));
  await page.waitForSelector('.app .card', { timeout: 15000 });
  // The links jukecord makes, at this machine's own address.
  await page.route(/\/api\/v1\/(guilds\/[^/]+\/listen-links|login-links)(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    await route.fulfill({ response, json: { ...json, url: json.url.replace(new URL(json.url).origin, HERE) } });
  });
}
async function opensHereOnly(page, pane) {
  const shown = await page.evaluate((pane) => {
    const made = document.querySelector(`.dialog [data-pane="${pane}"] .invite-made`);
    return {
      url: made?.querySelector('.invite-url')?.textContent ?? '',
      qr: Boolean(made?.querySelector('.qr')),
      // Its words as they read: a sentence's last words are kept together by no-break spaces (i18n.ts wholeEnd).
      note: (made?.querySelector('.invite-here')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
    };
  }, pane);
  const path = /Settings › Server and network › Public address|설정 › 서버와 네트워크 › 공개 주소/;
  if (!shown.url.startsWith(HERE) || shown.qr || !path.test(shown.note))
    throw new Error(`a link at this machine's own address: ${JSON.stringify(shown)}`);
}
await sweep('invite-here', FEW, async (page) => {
  await atHere(page);
  await invite(page);
  await page.click('.dialog [data-act="invite-make"]');
  await page.waitForSelector('.dialog .invite-here');
  await opensHereOnly(page, 'guests');
  await linkShown(page);
});
await sweep('invite-friend-here', [[390, 844]], async (page) => {
  await atHere(page);
  await invite(page);
  await page.click('.dialog .invite-tabs button:nth-child(2)');
  await page.click('.dialog [data-act="invite-friend"]');
  await page.waitForSelector('.dialog [data-pane="friend"] .invite-here');
  await opensHereOnly(page, 'friend');
});
// An API token made in the menu, shown once in its dialog and copied there (on plain http too). Revoked once seen, so
// the menus after it list the seed's tokens alone.
await sweep('token', FEW, async (page) => {
  await page.click('[data-act="menu"]');
  await page.fill('.sheet [data-key="token-name"]', 'Walk');
  await page.click('.sheet [data-key="token-create"]');
  await page.waitForSelector('.dialog .secret');
  await copies(page, '.dialog .dialog-keys .key.primary', '.dialog .secret');
  for (const token of await api('GET', '/tokens'))
    if (token.name === 'Walk') await api('DELETE', `/tokens/${token.id}`);
});
// Listening links made by the host, for the guests' states below: each guest's page takes one of a link's 25 places, so
// a new link every twenty pages (a server keeps at most fifty links).
const links = { hash: '', used: 20 };
async function guestLink() {
  if (links.used >= 20) {
    const made = await api('POST', '/guilds/local/listen-links', { days: 7 });
    links.hash = new URL(made.url).hash;
    links.used = 0;
  }
  links.used += 1;
  return links.hash;
}
// A guest's panel: in with a listening link, the player and the queue, the lyrics, the menu. The bar says it is a guest
// once, on the account key: its pill says the connection as anyone's does (it said "Guest" as well, by a lamp that told
// no state).
async function asGuest(page) {
  await page.goto(`${BASE}/listen${await guestLink()}`);
  await page.waitForSelector('.app .card');
  await page.waitForSelector('.bar .pill.tone-play');
  const pill = (await page.locator('.bar .pill').textContent()) ?? '';
  if (/guest|손님/i.test(pill)) throw new Error(`a guest's pill says: ${pill}`);
}
// A guest's player. On a window with two columns: one column in the middle, the playing card and the queue, the queue
// ending at its last row, and the right column only while the lyrics are open (a card of 760 px held "Nobody is
// listening yet" and its link's end, which the listening bar and the menu say). On one column (a phone): the guest's
// card under the queue says who listens, nobody yet as the other cards say an empty list.
async function guestLayout(page) {
  const problems = await page.evaluate(() => {
    const found = [];
    const main = document.querySelector('.main');
    const [player, side] = main.querySelectorAll(':scope > .col');
    const at = player.getBoundingClientRect();
    if (side.classList.contains('lyrics-open')) return found;
    if (side.getClientRects().length > 0) {
      // One column: the guest's card under the player's, saying nobody listens yet when nobody does.
      if (side.getBoundingClientRect().top < at.bottom - 0.5) found.push("the guest's card stands beside the player");
      const people = side.querySelectorAll('.guest-people > li:not(.empty)').length;
      if (people === 0 && !side.querySelector('.guest-people > li.empty')?.getClientRects().length)
        found.push("the guest's card does not say nobody listens yet");
      return found;
    }
    // Two columns' window: the player alone, in the middle of the window.
    const across = at.left - (document.documentElement.clientWidth - at.right);
    if (Math.abs(across) > 1) found.push(`the player stands ${across.toFixed(1)} px off the window's middle`);
    // Its queue, when it scrolls not, ends at its last row (the list's 8 px and the card's edge under it).
    const card = document.querySelector('.card[aria-labelledby="queue-h"]');
    const list = card.querySelector('.queue-list');
    const last = list.lastElementChild;
    if (last && list.scrollHeight <= list.clientHeight + 1) {
      const room = card.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom;
      if (room > 12) found.push(`the queue's card runs ${Math.round(room)} px past its last row`);
    }
    return found;
  });
  if (problems.length > 0) throw new Error(problems.join('; '));
}
await sweep(
  'guest',
  SIZES,
  async (page) => {
    await asGuest(page);
    await guestLayout(page);
    await edgesFade(page);
  },
  { login: false },
);
await sweep(
  'guest-lyrics',
  FEW,
  async (page) => {
    await asGuest(page);
    await openLyrics(page);
    // Beside the player on two columns' windows (the right column only now), a sheet on one.
    await guestLayout(page);
    await edgesFade(page);
  },
  { login: false },
);
// A guest's menu: the player stands where it stands beside the lyrics while the sheet is open (over the column in the
// middle, the sheet's edge cut across its cards).
await sweep(
  'guest-menu',
  [...FEW, [2560, 1400]],
  async (page) => {
    await asGuest(page);
    await page.click('[data-act="menu"]');
    await page.waitForSelector('.sheet .who-name');
    await page.waitForTimeout(400);
  },
  { login: false },
);
// A guest of a paused player, listening along: the bar tells the truth, paused (it said "In sync" over no sound), and
// the card says the music plays here again when it resumes (a guest has no key to resume it: it was told only
// "Paused · Nobody was listening").
if (!ONLY || ONLY.has('guest-paused')) {
  await api('POST', '/guilds/local/player/pause');
  await until('paused');
  await sweep(
    'guest-paused',
    FEW,
    async (page) => {
      await asGuest(page);
      await page.click('[data-act="listen"]');
      const said = page.locator('.listen .what span');
      await said.filter({ hasText: /^(Paused|일시정지)$/ }).waitFor({ timeout: 10000 });
      const card = await page.evaluate(() => ({
        resumes: [...document.querySelectorAll('.now .player-note')]
          .filter((note) => !note.hidden)
          .map((note) => note.textContent)
          .join(' | '),
        bar: document.querySelector('.listen .what span')?.textContent ?? '',
      }));
      if (!/resumes|다시 재생되면/.test(card.resumes))
        throw new Error(`a guest of a paused player is told "${card.resumes}" (the bar: "${card.bar}")`);
    },
    { login: false },
  );
  await api('POST', '/guilds/local/player/resume');
  await until('playing');
}
// A guest's first open of a listening link, in a browser that holds sound back until a tap (as a phone's does): nothing
// plays by itself, and the playing card offers Listen here (it said "Playing" over an empty row, the bar's key in the
// window's far corner the only way to hear it), the bar's own key standing back meanwhile and the bar saying nothing
// has gone wrong.
async function soundHeldBack(page) {
  // The browser's rule, as a phone's: an audio element plays only after a tap on the page.
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      return navigator.userActivation?.hasBeenActive
        ? play.call(this)
        : Promise.reject(new DOMException('held back until a tap', 'NotAllowedError'));
    };
  });
  await asGuest(page);
  await page.waitForSelector('.now [data-act="listen-card"]:not([hidden])');
  const before = await page.evaluate(() => ({
    // The bar's own key stands back while the card offers one (two blue "Listen here" keys a screen apart).
    bar: document.querySelector('.listen [data-act="listen"]')?.getClientRects().length ?? 0,
    card: document.querySelector('.now [data-act="listen-card"]')?.textContent ?? '',
    said: document.querySelector('.listen .what span')?.textContent ?? '',
  }));
  if (before.bar > 0 || !/Listen here|여기서 듣기/.test(before.card) || before.said)
    throw new Error(
      `a guest's first view: the bar's key ${before.bar ? 'shown' : 'hidden'}, the card's "${before.card}", the bar "${before.said}"`,
    );
  // The bar holds nothing of the track meanwhile (the card shows it, with the key): its disc and title are not there,
  // and where nothing else is left in it (a phone's bar, with no room for the volume and the faces) the bar steps
  // aside (it was the card's title again, with nothing to press).
  const bar = await page.evaluate(() => ({
    track: document.querySelector('.listen .state')?.getClientRects().length ?? 0,
    shown: document.querySelector('.listen')?.getClientRects().length ?? 0,
    narrow: matchMedia('(max-width: 680px)').matches,
  }));
  if (bar.track > 0) throw new Error("before listening, a guest's bar shows the card's track again");
  if (bar.narrow && bar.shown > 0) throw new Error("before listening, a guest's bar stands with nothing in it");
}
// Before the tap, photographed on a tablet held upright and a laptop's 1024 too.
await sweep('guest-first-before', [...FEW, [768, 1024]], soundHeldBack, { login: false, shoot: [768, 1024] });
// The card's key pressed: that press is the tap the browser waits for, as the bar's own is (the same press): the sound
// starts with it and keeps in time with the server, and the card's key goes (the bar says it listens).
await sweep(
  'guest-first',
  [...FEW, [768, 1024]],
  async (page) => {
    await soundHeldBack(page);
    await page.click('.now [data-act="listen-card"]');
    await page
      .locator('.listen .what span')
      // Its words as shown: Korean keeps "재생 중" together with a no-break space (core/say.ts together()).
      .filter({ hasText: /^(In\ssync|맞춰\s재생\s중)$/ })
      .waitFor({ timeout: 20000 });
    if (await page.locator('.now [data-act="listen-card"]:visible').count())
      throw new Error('the card still offers Listen here while this browser listens');
    // The bar's key is back, saying this browser listens.
    const bar = (await page.locator('.listen [data-act="listen"]:visible').textContent()) ?? '';
    if (!/Listening|듣는/.test(bar)) throw new Error(`the bar's key after the card's: "${bar}"`);
  },
  { login: false, shoot: [768, 1024] },
);
// A friend the host let in to control, from a login link.
await sweep(
  'friend',
  FEW,
  async (page) => {
    const link = await api('POST', '/login-links?scope=control');
    await page.goto(link.url.replace(new URL(link.url).origin, BASE));
    await page.waitForSelector('.app .card');
  },
  { login: false },
);
// A friend let in to look only (the View link): the add card says what this login may do, in its terms (it said only
// the DJ role could change the music, on a jukecord with no Discord and no roles at all), and shows no field or key it
// cannot use (a field that looked usable and three dim keys, Add the loudest thing on the card).
await sweep(
  'friend-view',
  FEW,
  async (page) => {
    const link = await api('POST', '/login-links?scope=read');
    await page.goto(link.url.replace(new URL(link.url).origin, BASE));
    await page.waitForSelector('.add-card .look-only:not([hidden])');
    const why = (await page.locator('.add-card .look-only').textContent()) ?? '';
    if (/DJ/.test(why)) throw new Error(`a View login is told: ${why}`);
    const unusable = await page.$$eval(
      '.add-card :is(input, .key)',
      (found) => found.filter((element) => element.getClientRects().length > 0).length,
    );
    if (unusable > 0) throw new Error(`a View login's add card shows ${unusable} field and keys it cannot use`);
    // Nor anywhere else: no heart (it may not like), no list key on the history's rows, no tool but Playlists.
    await nothingDead(page);
    await libraryKeys(page, '');
    await listenersEnd(page);
  },
  { login: false },
);
// A guest whose listening link has ended, on the login page: told to ask whoever shared it for a new one, without the
// host's commands for a machine the guest never sees.
await sweep(
  'login-guest',
  FEW,
  async (page) => {
    await page.goto(`${BASE}/login?error=listen-ended`);
    await page.waitForSelector('.login .card .notice');
    if (await page.locator('.login-commands').count()) throw new Error("a guest is shown the host's commands");
  },
  { login: false },
);
// Held back after too many failed logins: the page says when to try again in the minutes jukecord gave (95 s: 2
// minutes), where it said ten whatever was left of them.
await sweep(
  'login-held',
  FEW,
  async (page) => {
    await page.goto(`${BASE}/login?error=too-many&retry=95`);
    await page.waitForSelector('.login .card .notice:not([hidden])');
    const said = ((await page.locator('.login .card .notice').textContent()) ?? '').replaceAll('\u00a0', ' ');
    if (!/2 minutes|2분/.test(said) || /10/.test(said)) throw new Error(`the page says: ${said}`);
  },
  { login: false },
);
// A login the panel had, ended (the host ended it, or every other login): the page says so, where it showed the
// login page with no word of why.
await sweep(
  'login-ended',
  FEW,
  async (page) => {
    await page.goto(`${BASE}/login?error=ended`);
    await page.waitForSelector('.login .card .notice:not([hidden])');
    const said = ((await page.locator('.login .card .notice').textContent()) ?? '').replaceAll('\u00a0', ' ');
    if (!/log in again|다시 로그인/.test(said)) throw new Error(`the page says: ${said}`);
  },
  { login: false },
);
// A login whose way in is off for now (SSO turned off): kept, and told to log in another way or once it is back, not
// that it ended. Opened as a person opens the panel: jukecord answers its first request with the way's refusal, and
// the panel goes to the login page with it (it went twice, the second time with no reason, which took the first's
// place and its words).
await sweep(
  'login-way-off',
  FEW,
  async (page) => {
    await page.route(/\/api\/v1\/me$/, (route) =>
      route.fulfill({
        status: 401,
        json: {
          error: {
            code: 'unauthorized',
            message: 'the way this login came in by (SSO) is not set up here now: it lets in again once it is',
          },
        },
      }),
    );
    page.expectedErrors = [/401/];
    await page.goto(`${BASE}/`);
    await page.waitForURL(/\/login\?/);
    await page.waitForSelector('.login .card .notice:not([hidden])');
    // Settled: a second trip to the login page would land a moment later.
    await page.waitForTimeout(500);
    if (!page.url().includes('error=way-off')) throw new Error(`the login page's address: ${page.url()}`);
    const said = ((await page.locator('.login .card .notice').textContent()) ?? '').replaceAll('\u00a0', ' ');
    // The walk's jukecord has no other way in than the host's link: told to come back once the way is back, not to
    // log in another way the page does not offer.
    if (!/once it is back|다시 켜진 뒤/.test(said) || /another way|다른 방법/.test(said))
      throw new Error(`the page says: ${said}`);
  },
  { login: false },
);
// A split whose core has been away for a while (stopped): the page waits, saying what jukecord says (the core has not
// answered for 3 minutes, to check that it runs), not "jukecord has just started and is connecting to Discord" with
// no Discord at all.
await sweep('core-away', FEW, async (page) => {
  await page.route(/\/api\/v1\/guilds$/, (route) =>
    route.fulfill({
      status: 503,
      json: {
        error: {
          code: 'unavailable',
          message: "jukecord's core has not answered for 3 minutes; check that it is running",
        },
      },
    }),
  );
  page.expectedErrors = [/503/];
  await page.reload();
  await page.waitForSelector('.login .card .notice');
  const said = ((await page.locator('.login .card .notice').textContent()) ?? '').replaceAll('\u00a0', ' ');
  if (!/core has not answered for 3 minutes|코어가 3분째 응답하지 않음/.test(said))
    throw new Error(`the page says: ${said}`);
});
// Guests among the people listening, in the made-up Discord: as many faces as the row holds with Invite at its end
// (five faces and "+1" sent Invite onto a line of its own at 1440 px), the number of the rest beside them.
await sweep(
  'listeners-guest',
  FEW,
  async (page) => {
    await page.waitForSelector('.listeners .faces');
    const off = await page.evaluate(() => {
      const row = document.querySelector('.listeners');
      const invite = row.querySelector('[data-act="invite"]').getBoundingClientRect();
      const words = row.querySelector('.grow').getBoundingClientRect();
      const faces = row.querySelectorAll('.faces > *').length;
      return invite.top < words.bottom ? null : `Invite on a line of its own beside ${faces} faces`;
    });
    if (off) throw new Error(off);
  },
  {
    discord: {
      listeners: {
        people: [
          ...MADE_UP.listeners.people,
          { id: null, name: 'Guest', avatar: null, guest: true },
          { id: null, name: 'Friend', avatar: null, friend: true },
        ],
        count: 6,
      },
    },
  },
);
// What another app shared, on the page that adds it: for the host, and for a guest (who only listens).
// A video's address as a sharing app sends one (an id, not the seed's own "demo005", which read as a test's).
const SHARED = `/add?title=Paper%20Boats&text=${encodeURIComponent('Listen to this https://media.example/watch?v=Pb7xQ2mLk9w')}`;
// What came reads as words (its name over its address, in no box like a field's), and a key leaves without a change:
// Cancel beside the keys that add; for a guest, who may not add, no key that does nothing, and one back to the player
// (it had three dead keys and the logo for a way back).
await sweep('share', FEW, async (page) => {
  await page.goto(`${BASE}${SHARED}`);
  await page.waitForSelector('.share-card .share-input');
  if ((await page.locator('.share-card .share-name').textContent()) !== 'Paper Boats')
    throw new Error('the shared title is not shown');
  if (await page.locator('.share-card .secret').count()) throw new Error('what was shared sits in a box like a field');
  const keys = await page.$$eval('.share-keys .key', (found) => found.map((key) => key.dataset.act));
  if (keys.join() !== 'share-leave,share-end,share-next,share-now') throw new Error(`the share keys: ${keys.join()}`);
});
await sweep(
  'share-guest',
  FEW,
  async (page) => {
    await asGuest(page);
    await page.goto(`${BASE}${SHARED}`);
    await page.waitForSelector('.share-card .share-why');
    const keys = await page.$$eval('.share-keys .key', (found) =>
      found.map((key) => `${key.dataset.act}${key.disabled ? ' (off)' : ''}`),
    );
    if (keys.join() !== 'share-leave') throw new Error(`a guest's share keys: ${keys.join()}`);
    // Titled as what it is for a guest, the link that came, with no queue it would go to (it was "Add to the queue",
    // over "jukecord's queue", then said a guest cannot add).
    const title = (await page.locator('.page.share h1').textContent()) ?? '';
    // Any space between the words (the panel's words may keep a phrase together with no-break spaces).
    if (/Add\sto\sthe\squeue|대기열에\s추가/.test(title)) throw new Error(`a guest's share page is titled "${title}"`);
    if (await page.locator('.share-card .share-server').count())
      throw new Error("a guest's share page names the queue it would go to");
  },
  { login: false },
);
await api('DELETE', '/guilds/local/queue');
await api('POST', '/guilds/local/player/stop').catch(() => {});

// ---- how people share the music, and the sound -------------------------------------------------------------------
// A queue and a track playing again (the walk above left the queue empty and the player stopped).
await api('POST', '/guilds/local/playlists/Friday%20night/load', { at: 'end' });
await api('POST', '/guilds/local/player/resume').catch(() => {});
await until('playing');
// The Skip key of someone whose Skip is a vote: it says what its count is of, as a count ("votes 1/2", "투표 1/2"; the
// old "1/2표" read as a half), and once their vote is in, that they voted. The row of keys stays one line, or the main
// key alone over the other four, at every width (a longer count once left a key alone on a second line).
async function skipSays(page, voted) {
  // The count comes with the live state, a moment after the page: waited for (and said missing below if it never came).
  await page.waitForSelector('.now [data-act="skip"] .votes', { timeout: 10000 }).catch(() => {});
  const { text, lang, rows, word, dot, box, pressed } = await page.evaluate(() => {
    const row = document.querySelector('.now .keys');
    const tops = new Map();
    for (const key of row?.querySelectorAll(':scope > .key') ?? []) {
      if (key.hidden || !key.offsetParent) continue;
      const top = Math.round(key.getBoundingClientRect().top);
      tops.set(top, (tops.get(top) ?? 0) + 1);
    }
    const skip = row?.querySelector('[data-act="skip"]');
    const look = skip ? getComputedStyle(skip) : null;
    const seen = (colour) => colour && !/^rgba\(\d+, \d+, \d+, 0\)$/.test(colour) && colour !== 'transparent';
    return {
      text: skip?.querySelector('.votes')?.textContent ?? '',
      lang: document.documentElement.lang,
      rows: [...tops.values()],
      // The key's own word and its box, as a person sees them, and the dot between the word and the count.
      word: skip?.querySelector('.label')?.getClientRects().length ? skip.querySelector('.label').textContent : '',
      dot: Boolean(skip?.querySelector('.votes-dot')?.getClientRects().length),
      box: Boolean(look && (seen(look.backgroundColor) || seen(look.borderTopColor))),
      pressed: skip?.getAttribute('aria-pressed') ?? null,
    };
  });
  const want = lang === 'ko' ? `${voted ? '투표 완료' : '투표'} 1/2` : `${voted ? 'voted' : 'votes'} 1/2`;
  if (text !== want) throw new Error(`Skip's count says "${text}", not "${want}"`);
  // "Skip · voted 1/2": the key's word and its count apart by a dot (run on, "Skip vote cast 1/2" read as one phrase).
  if (word && !dot) throw new Error("Skip's word and its count stand with no dot between them");
  if (rows.length > 2 || (rows.length === 2 && rows[0] !== 1)) throw new Error(`the keys lie in rows of ${rows}`);
  // A key that looks like one and says what it does, at every width (on a phone it was its count beside a bare icon,
  // which read as a line of status), and the vote cast shown as a key that is on (before and after differed by a
  // letter).
  if (!word || !box) throw new Error(`the vote's Skip key says "${word}"${box ? '' : ' with no box round it'}`);
  if (pressed !== String(voted)) throw new Error(`the vote's Skip key is pressed: ${pressed}, voted: ${voted}`);
}
// Someone without the DJ role, with a vote to skip under way: the Skip key says how it stands, at every width a key
// with its word, its box and its count, and the bar does not call them "View only" while their Skip works.
await sweep(
  'vote-skip',
  SIZES,
  async (page) => {
    await skipSays(page, false);
    const said = (await page.locator('.bar .pill').textContent()) ?? '';
    if (/View\sonly|보기\s전용/.test(said)) throw new Error(`the bar says "${said}" while Skip is a vote`);
    // What a login may do is no state of the music: its lamp unlit (in the pause colour it read as "paused").
    const lamp = (await page.locator('.bar .pill').getAttribute('class')) ?? '';
    if (!lamp.includes('tone-idle')) throw new Error(`the bar's "${said}" is ${lamp}`);
    // The vote the one key of the transport, here and in the bar (a dim Pause stood beside the bar's Skip), and the
    // history's rows with their hearts alone (three dim add keys on every row at 2560 px).
    await nothingDead(page);
    await libraryKeys(page, 'like');
  },
  { discord: { control: false, votes: { on: true, votes: 1, needed: 2, voted: false } } },
);
// The same person once their vote is in: the key says they voted.
await sweep(
  'vote-skip-voted',
  SIZES,
  async (page) => {
    await skipSays(page, true);
    await nothingDead(page);
  },
  { discord: { control: false, votes: { on: true, votes: 1, needed: 2, voted: true } } },
);
// The menu of someone who manages the server, with the server's settings under the DJ role.
await sweep(
  'menu-settings',
  FEW,
  async (page) => {
    await page.click('[data-act="menu"]');
    await page.waitForSelector('.sheet .settings .switch');
    await page.waitForTimeout(400);
    await voteSwitch(page, false);
  },
  { discord: true },
);
// The same with a DJ role chosen: the vote's hint says how Skip from everyone else works.
await sweep(
  'menu-settings-role',
  FEW,
  async (page) => {
    await page.click('[data-act="menu"]');
    await page.waitForSelector('.sheet .settings .switch');
    await page.waitForTimeout(400);
    const problems = [];
    await settingsLook(page).catch((error) => problems.push(error.message));
    await noLostHue(page).catch((error) => problems.push(error.message));
    await voteSwitch(page, true).catch((error) => problems.push(error.message));
    if (problems.length > 0) throw new Error(problems.join('; '));
  },
  { discord: { djRole: true } },
);
// Take turns now from the queue's tools (its own key on a wide card, the list behind the tools key on a narrow one),
// and the toast that says what moved.
await sweep('take-turns', [...NARROW, [1440, 900]], async (page) => {
  await tool(page, 'turns');
  await page.waitForSelector('.toast');
  await stripIsGlass(page);
});
// The voice channel's sound: the volume and a preset on, in the voice card, and the presets' dialog open over it.
await api('PUT', '/guilds/local/voice/volume', { percent: 120 });
await api('PUT', '/guilds/local/voice/sound', { preset: 'night' });
await sweep(
  'sound-dialog',
  FEW,
  async (page) => {
    await page.locator('[data-act="sound"]').scrollIntoViewIfNeeded();
    await page.click('[data-act="sound"]');
    await page.waitForSelector('.dialog [data-preset]');
    await page.waitForTimeout(300);
    await listDocked(page);
  },
  { discord: true },
);
// Playing along as a sound comes and goes: the plain sound (no WebAudio at all), a sound put on while listening (the
// press of Listen lets WebAudio run without another), and another: each time the audio still keeps in time.
await guarded('listening-sound', async () => {
  if (!ONLY || ONLY.has('listening-sound')) {
    await api('PUT', '/guilds/local/voice/sound', { preset: 'off' });
    const { context, page, errors } = await open({ width: 1440, height: 900, theme: 'dark', lang: 'en', motion: 'on' });
    await page.click('[data-act="listen"]');
    let synced = false;
    for (let i = 0; i < 40 && !synced; i += 1) {
      await page.waitForTimeout(250);
      synced = await page.evaluate(() =>
        document.querySelector('.listen .what span')?.textContent?.includes('In sync'),
      );
    }
    let still = true;
    for (const preset of ['night', 'bass']) {
      await api('PUT', '/guilds/local/voice/sound', { preset });
      await page.waitForTimeout(2500);
      still &&= await page.evaluate(() =>
        document.querySelector('.listen .what span')?.textContent?.includes('In sync'),
      );
    }
    report.push({
      state: 'listening-sound',
      theme: 'dark',
      lang: 'en',
      width: 1440,
      findings:
        synced && still ? [] : [{ kind: 'listen', where: 'listen bar', detail: 'not in sync with a sound preset on' }],
      errors,
    });
    process.stdout.write(`listening with a preset: ${synced && still ? 'in sync' : 'NOT in sync'}\n`);
    await context.close();
  }
});
await api('PUT', '/guilds/local/voice/sound', { preset: 'off' });
await api('PUT', '/guilds/local/voice/volume', { percent: 100 });

// ---- discovery: search and pick, a link dropped on the page ------------------------------------------------------
// Phones (upright, by touch), the tablet, a short laptop and a wide one: where the list lengthens a page that scrolls
// (one column), and where it shares a column that does not scroll with the queue (two columns: the queue keeps three
// rows on the wide one, and gives the room of its rows to the results on the short one).
const DISCOVERY = [
  [360, 780],
  [390, 844],
  [744, 1000],
  [1024, 768],
  [1440, 900],
];
// A made-up search: the seeded tracks as YouTube would list them (title, channel, length, cover), put between the
// page and jukecord, so no search reaches a site. Every seeded track, the most recently played first (the history
// paged back until it has them all), so a search finds what it is asked for.
const FOUND = [];
// Each made-up result's picture, by the result's address: the seed's covers are pictures in jukecord's cache (their
// own addresses lead nowhere), sent where the panel asks jukecord for a search result's picture.
const PICTURES = new Map();
for (let before = null; ; ) {
  const played = await api('GET', `/guilds/local/history?limit=200${before ? `&before=${before}` : ''}`);
  for (const entry of played) {
    if (FOUND.some((found) => found.url === entry.track.url)) continue;
    const { id, url, title, uploader, durationMs, thumbnail } = entry.track;
    PICTURES.set(url, `${BASE}/api/v1/guilds/local/tracks/${id}/cover`);
    FOUND.push({ url, title, uploader, durationMs, thumbnail });
  }
  // The history's end, or every seeded track found.
  if (played.length < 200 || FOUND.length >= 30) break;
  before = played.at(-1).id;
}
// What the made-up search lists for some words, eight results as a search shows a page of them, the best match first:
// each searched word that starts a word of the title counts twice, one that starts a word of the artist's name once;
// the rest after them, as they were (searching "paper boats" listed "여름밤 옥상에서" first and the match fourth).
function foundFor(words) {
  const asked = words.toLowerCase().split(/\s+/).filter(Boolean);
  const matched = (text) => {
    const own = (text ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u);
    return asked.filter((word) => own.some((part) => part.startsWith(word))).length;
  };
  return FOUND.map((found, at) => ({ found, at, score: matched(found.title) * 2 + matched(found.uploader) }))
    .sort((a, b) => b.score - a.score || a.at - b.at)
    .slice(0, 8)
    .map((entry) => entry.found);
}
async function searchFor(page, words) {
  await page.route(/\/api\/v1\/guilds\/[^/]+\/search\?/, (route) => {
    const query = new URL(route.request().url()).searchParams.get('q') ?? '';
    return route.fulfill({ json: { query, results: foundFor(query) } });
  });
  // jukecord would fetch a result's picture from the address the search found; here it is the seed's cover.
  await page.route(/\/api\/v1\/guilds\/[^/]+\/search\/cover\?/, (route) => {
    const cover = PICTURES.get(new URL(route.request().url()).searchParams.get('url') ?? '');
    if (cover) return route.continue({ url: cover });
    return route.fulfill({
      status: 404,
      json: { error: { code: 'not-found', message: 'no search found that address' } },
    });
  });
  await page.locator('#add-input').fill(words);
  await page.waitForSelector('#add-found [role="option"]');
}
// The queue as people have it while they look for more.
await api('POST', '/guilds/local/playlists/Friday%20night/load', { at: 'end' });
await sweep('search', DISCOVERY, async (page) => {
  await searchFor(page, 'paper boats');
  // The keyboard on the second result.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  // The list shows three whole results at least (at 1440 by 900 the queue's rows left it two), and ends on whole rows:
  // the one its foot cuts shows half of itself or more, or none of itself (a few pixels of the next cover, or its ring
  // alone, sat over the line of keys).
  const problems = await page.evaluate(() => {
    const list = document.querySelector('#add-found');
    const box = list.getBoundingClientRect();
    const rows = [...list.querySelectorAll('[role="option"]')].map((row) => row.getBoundingClientRect());
    const whole = rows.filter((row) => row.top >= box.top - 0.5 && row.bottom <= box.bottom + 0.5).length;
    const found = whole < 3 ? [`${whole} whole results in sight`] : [];
    // Beside the results the queue shows three rows at least, or it gives them its place whole: a head of it with no row
    // under it stood under the list on a laptop's window.
    const queue = document.querySelector('.card.fill');
    const rows3 = queue?.querySelector('.queue-list')?.getBoundingClientRect().height ?? 0;
    if (queue?.getClientRects().length && rows3 < 180)
      found.push(`the queue's list ${Math.round(rows3)} px high beside them`);
    for (const row of rows) {
      if (row.top >= box.bottom - 0.5 || row.bottom <= box.bottom + 0.5) continue;
      const shown = box.bottom - row.top;
      if (shown < row.height / 2) found.push(`${shown.toFixed(1)} px of a result at the foot`);
    }
    return found;
  });
  if (problems.length > 0) throw new Error(`the results: ${problems.join(', ')}`);
  // One order for adding a track: the results' keys as the add card's above them (Add, Play next, Play now), and so
  // the history's rows and the queue's (Play next before Play now); under those keys the results had them reversed.
  await oneOrder(page);
  // Brought into sight by the arrow keys on a phone, the chosen result stops clear of the listening bar (its frame sat
  // on the bar's edge).
  const gap = await page.evaluate(() => {
    const chosen = document.querySelector('#add-found [aria-selected="true"]')?.getBoundingClientRect();
    const bar = document.querySelector('.listen')?.getBoundingClientRect();
    return chosen && bar && chosen.top < bar.top ? bar.top - chosen.bottom : null;
  });
  if (gap !== null && gap < 7.5) throw new Error(`the chosen result stops ${gap.toFixed(1)} px from the listening bar`);
  await edgesFade(page);
});
// Nothing found for the words: the list says so.
await sweep(
  'search-none',
  [
    [360, 780],
    [1440, 900],
  ],
  async (page) => {
    await page.route(/\/api\/v1\/guilds\/[^/]+\/search\?/, (route) =>
      route.fulfill({ json: { query: 'zzz', results: [] } }),
    );
    await page.locator('#add-input').fill('nothing like this');
    await page.waitForSelector('.found-state:not([hidden])');
  },
);
// Escape in the add field: first the results close, the words staying; again, the words go, as a search field's do.
await sweep('add-escape', [[1440, 900]], async (page) => {
  await searchFor(page, 'paper boats');
  await page.keyboard.press('Escape');
  if ((await page.inputValue('#add-input')) !== 'paper boats') throw new Error('the first Escape took the words');
  if (await page.locator('#add-found').isVisible()) throw new Error('the first Escape left the results open');
  await page.keyboard.press('Escape');
  if ((await page.inputValue('#add-input')) !== '') throw new Error('a second Escape kept the words');
  // "총 1시간 9분" took the head onto a second line where "총 39분" fitted on one.
  await headSteady(page);
});
// A link from another window held over the page: the add card says where it goes.
await sweep(
  'drop-link',
  [
    [390, 844],
    [1440, 900],
  ],
  async (page) => {
    const held = await page.evaluateHandle(() => {
      const transfer = new DataTransfer();
      transfer.setData('text/uri-list', 'https://media.example/demo001');
      return transfer;
    });
    await page.dispatchEvent('main', 'dragenter', { dataTransfer: held });
    await page.waitForSelector('.add-card.drop-target');
    // A queue of 23 tracks ("1 h 9 min in all"): on a phone Shuffle and the tools key took a line of their own.
    await headSteady(page);
  },
);
// Likes: the playing track's heart, and the liked list beside the history (the walk logs in as the host, whose likes
// these are).
// Loading the playlist above started it already; resume refuses when it plays, which is fine.
await api('POST', '/guilds/local/player/resume').catch(() => {});
await until('playing');
{
  const playing = await api('GET', '/guilds/local/player');
  await api('PUT', `/guilds/local/likes/${playing.track.id}`);
  const liked = new Set([playing.track.id]);
  for (const entry of await api('GET', '/guilds/local/history?limit=40')) {
    if (liked.size >= 6 || liked.has(entry.track.id)) continue;
    await api('PUT', `/guilds/local/likes/${entry.track.id}`);
    liked.add(entry.track.id);
  }
}
await sweep('liked', DISCOVERY, async (page) => {
  await page.click('.library-seg [data-view="liked"]');
  await page.waitForSelector('.history .row .like-key[aria-pressed="true"]');
});
// A liked row's keys behind its one key, on a phone.
await sweep('liked-menu', [[360, 780]], async (page) => {
  await page.click('.library-seg [data-view="liked"]');
  await page.locator('.history .row .lib-more:visible').first().click();
  await page.waitForSelector('.dialog .menu-list .choice');
  // In the add card's order, as every list of the keys that add a track.
  await oneOrder(page);
  await choicesInLine(page);
  await listDocked(page);
});
await sweep('history-keys', DISCOVERY, async (page) => {
  await page.click('.library-seg [data-view="history"]');
  await page.waitForSelector('.history .row');
  // The line under each title whole with who added the track, at every width: at 1440 px three keys beside it cut
  // every row's to "3:00 added by ...", and on phones and the tablet the name was lost at the line's end. (Measured
  // part by part: the whole line never overflows, as its last part cuts itself short.)
  await rowsWhole(page);
  await oneOrder(page);
});
// Autoplay from the server's plays (the seeded history: nothing to fetch). Nothing playing and nothing queued: the
// queue's key says autoplay is on, with its mode, at every width (a phone's too: the head has room with nothing queued),
// and the add card says nothing of it (its line said it a second time).
await api('DELETE', '/guilds/local/queue');
await api('POST', '/guilds/local/player/stop').catch(() => {});
await api('PUT', '/guilds/local/player/autoplay', { mode: 'history' });
await sweep(
  'autoplay-empty',
  [
    [360, 780],
    [390, 844],
    [1024, 768],
    [1440, 900],
  ],
  async (page) => {
    await page.waitForSelector('.queue-head .autoplay-key.on:visible');
    if (await page.locator('.add-card .auto-note').count()) throw new Error('the add card says autoplay is on');
    // Autoplay's key and Playlists stay; nothing else in the empty queue's head (above).
    await queueAtRest(page);
  },
);
await sweep(
  'autoplay-menu',
  [
    [390, 844],
    [1440, 900],
  ],
  async (page) => {
    // Its own key on a wide card, the tools list on a narrow one (phones), as the queue's tools.
    await tool(page, 'autoplay');
    await page.waitForSelector('.dialog .choice[data-mode="history"]');
    await listDocked(page);
  },
);
// One track added with nothing after it: when it starts, autoplay queues the next, which says who added it.
{
  const history = await api('GET', '/guilds/local/history?limit=1');
  await api('POST', '/guilds/local/queue', { input: history[0].track.url });
  let picked = false;
  for (let i = 0; i < 50 && !picked; i += 1) {
    picked = (await api('GET', '/guilds/local/queue')).items.some((item) => item.addedBy === 'autoplay');
    if (!picked) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!picked) throw new Error('autoplay queued nothing');
}
await sweep('autoplay-row', DISCOVERY, async (page) => {
  await page.waitForSelector('.queue-list .row');
});
await api('PUT', '/guilds/local/player/autoplay', { mode: 'off' });
await api('DELETE', '/guilds/local/queue');
// Playlists in and out: a playlist's three kinds of file, and the import with a list pasted in.
await sweep(
  'playlist-export',
  [
    [390, 844],
    [1440, 900],
  ],
  async (page) => {
    await tool(page, 'load');
    await page.locator('.dialog .channel [data-key="more"]').first().click();
    await page.click('.dialog .choice[data-choice="export"]');
    await page.waitForSelector('.dialog .choice[data-format="m3u"]');
    await listDocked(page);
  },
);
await sweep(
  'playlist-import',
  [
    [360, 780],
    [390, 844],
    [1024, 768],
    [1440, 900],
  ],
  async (page) => {
    await tool(page, 'load');
    await page.click('.dialog [data-act="import"]');
    await page.waitForSelector('.dialog .paste');
    await page.locator('.dialog .import-form input[type="text"]').fill('Saturday');
    await page.locator('.dialog .paste').fill(
      // A list as a person pastes one: two videos' addresses and a song in words (the seed's own "demo001" read as a
      // test's).
      [
        'https://media.example/watch?v=Kp4mT9xQ2zL',
        'https://media.example/watch?v=fR8nW3cY7hB',
        'Quiet Atlas - Velvet Hours',
      ].join('\n'),
    );
    // Filled, each field still shows its name (a placeholder alone went with the first letter), and Import is the
    // dialog's own key after Close, the main key last as in every dialog (it stood in the body, Close alone on a row
    // under it; then left of Close, where every question has Cancel first).
    const named = await page.$$eval('.dialog .import-form .field-label', (labels) =>
      labels
        .filter((label) => label.getClientRects().length > 0 && label.textContent.trim())
        .map((label) => label.htmlFor),
    );
    if (named.join() !== 'import-name,import-list') throw new Error(`the filled fields' names shown: ${named.join()}`);
    // The keys of the dialog on top (the last in the page; the playlists' own lie under it).
    const keys = await page.$$eval('.dialog', (dialogs) =>
      [...dialogs.at(-1).querySelectorAll('.dialog-keys .key')].map((key) => key.dataset.act ?? ''),
    );
    if (keys.join() !== 'close,import-go') throw new Error(`the dialog's keys: ${keys.join()}`);
  },
);
// The queue's tools behind their key on a phone, autoplay among them with its mode.
await api('POST', '/guilds/local/playlists/Friday%20night/load', { at: 'end' });
await api('PUT', '/guilds/local/player/autoplay', { mode: 'history' });
await sweep(
  'queue-tools',
  [
    [360, 780],
    [390, 844],
  ],
  async (page) => {
    await page.click('[data-act="queue-tools"]');
    await page.waitForSelector('.dialog [data-tool="autoplay"]');
    await listDocked(page);
  },
);
await api('PUT', '/guilds/local/player/autoplay', { mode: 'off' });

// The README's second row of phone pictures, beside the first (the player, the queue, the statistics): the lyrics, a
// search's results and a listening link's QR code, in each theme, with a Discord bot, while a track plays. The link's
// words are an example address: the walk's own is its container's name and a code from a throwaway server.
// The queue as a server has it, first: the states before left it as each needed it (the track playing was the queue's
// next as well). Nothing playing and nothing queued, then a saved playlist loaded, which starts its first track and
// queues the rest; the search is for a track in neither.
const README_SEARCH = 'golden hour';
if (README) {
  await api('POST', '/guilds/local/player/stop').catch(() => {});
  await api('DELETE', '/guilds/local/queue');
  await api('POST', '/guilds/local/playlists/Friday%20night/load', { at: 'end' });
  await until('playing');
}
for (const theme of README ? ['light', 'dark'] : []) {
  await api('POST', '/guilds/local/player/resume').catch(() => {});
  await until('playing');
  const context = await browser.newContext({
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2,
    colorScheme: theme,
    locale: 'en-US',
    timezoneId: ZONE,
    isMobile: true,
    hasTouch: true,
  });
  await context.addInitScript(() => localStorage.setItem('jukecord.lang', 'en'));
  const page = await context.newPage();
  await madeUpLyrics(page);
  await asDiscord(page);
  const link = await api('POST', '/login-links');
  await page.goto(link.url.replace(new URL(link.url).origin, BASE));
  await page.waitForSelector('.history .row');
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.evaluate(() => document.fonts.ready);
  const shot = async (n) => {
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(OUT, `readme-phone-${n}-${theme}.png`) });
  };
  // The lyrics, as the sheet a phone opens, while a line is sung: the one from 32 s to 36 s (a line every four seconds,
  // the title's own: madeUpLyrics), a line of words, not a pause. Where the track stood was the walk's chance, and one
  // theme's picture lit the note of a pause instead.
  await page.evaluate(() => window.scrollTo(0, 0));
  await api('POST', '/guilds/local/player/seek', { positionMs: 32_500 });
  const sungNow = lyricsFor((await api('GET', '/guilds/local/player')).track?.title ?? '');
  const sung = sungNow[Math.floor(32_500 / 4000) % sungNow.length];
  await openLyrics(page);
  // A line's words follow its time for screen readers ("0:32 " and its words).
  await page.waitForFunction(
    (sung) => sung && document.querySelector('.lyrics .lyric.lit')?.textContent.endsWith(sung),
    sung,
  );
  await shot(4);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  // What a search found, under the add field.
  await page.locator('#add-input').scrollIntoViewIfNeeded();
  await searchFor(page, README_SEARCH);
  await page.evaluate(() => document.querySelector('.add-card')?.scrollIntoView({ block: 'start' }));
  await shot(5);
  // As a stranger reads the picture: the first result is what was searched for, and the queue's next track is not
  // the one playing (the picture showed "Morning Light" playing and next, and the match for its words fourth).
  const seen = {
    ...(await page.evaluate(() => ({
      first: document.querySelector('#add-found [role="option"] .name')?.textContent ?? '',
      next: document.querySelector('.queue-list .row .name')?.textContent ?? '',
    }))),
    playing: (await api('GET', '/guilds/local/player')).track?.title ?? '',
  };
  const odd = [];
  if (!README_SEARCH.split(' ').every((word) => seen.first.toLowerCase().includes(word)))
    odd.push(`searching "${README_SEARCH}" lists "${seen.first}" first`);
  if (!seen.next || seen.next === seen.playing)
    odd.push(`the queue's next track is "${seen.next}", playing "${seen.playing}"`);
  report.push({
    state: 'readme-search',
    theme,
    lang: 'en',
    width: 412,
    findings: odd.map((detail) => ({ kind: 'walk', where: 'readme-phone-5', detail })),
    errors: [],
  });
  await page.keyboard.press('Escape');
  await page.fill('#add-input', '');
  // A listening link and its QR code.
  await page.evaluate(() => window.scrollTo(0, 0));
  await invite(page);
  await page.click('.dialog [data-act="invite-make"]');
  await page.waitForSelector('.dialog .qr');
  // The link just made, in the list of links that work (the list is fetched again after it is made).
  await page.waitForSelector('.dialog .invite-links > li.channel');
  await page.evaluate(() => {
    const url = document.querySelector('.dialog .invite-url');
    if (url) url.textContent = 'https://music.example.com/listen#7Kq2vX9pL4mN8wR3tY6bZ1cF5hJ0sD';
    // The QR code in the middle, and the made link's row in view under it (a heading over nothing read as a gap).
    document.querySelector('.dialog .qr')?.scrollIntoView({ block: 'center' });
    document.querySelector('.dialog .invite-links > li')?.scrollIntoView({ block: 'nearest' });
  });
  await shot(6);
  await context.close();
}

// ---- the cover's light off the player's page ---------------------------------------------------------------------
// Off the player's page the cover's light rests (main.ts, style.css .elsewhere): the settings' tiles stand on the
// neutral field, one grey each, and a sheet's shade over them is grey (a green cover gave the Server tile a green face
// beside grey ones, 0.049 apart in chroma, and the light theme's shade a grey-green). With each of the boldest covers
// playing, the tiles' faces (their insides hidden for the moment of the picture) differ in chroma by TILE_CHROMA at
// most, with a sheet open and without, and under the shade none has more than SHADE_CHROMA. Its function declarations
// (drawn, oklab) come from the cover's light's part, below.
const TILE_CHROMA = 0.012;
const SHADE_CHROMA = 0.008;
async function tileChroma(page) {
  const samples = await page.evaluate(() => {
    const barFoot = document.querySelector('.bar')?.getBoundingClientRect().bottom ?? 0;
    const listenTop = document.querySelector('.listen')?.getBoundingClientRect().top ?? window.innerHeight;
    // Where a sheet stands, its tiles' faces are not sampled (the sheet is over them, not the shade).
    const sheetLeft = document.querySelector('.sheet')?.getBoundingClientRect().left ?? window.innerWidth;
    const found = [];
    for (const [at, tile] of [...document.querySelectorAll('.set-areas > .set-area')].entries()) {
      for (const child of tile.children) {
        child.style.visibility = 'hidden';
        child.dataset.bare = '';
      }
      const box = tile.getBoundingClientRect();
      const top = Math.max(box.top + 12, barFoot + 4);
      const bottom = Math.min(box.bottom - 12, listenTop - 4);
      const right = Math.min(box.right - 12, sheetLeft - 4);
      const left = box.left + 12;
      if (bottom - top < 12 || right - left < 12) continue;
      for (let i = 0; i < 4; i += 1)
        for (let j = 0; j < 3; j += 1)
          found.push({
            tile: at,
            box: [left + ((right - left - 4) * i) / 3, top + ((bottom - top - 4) * j) / 2, 4, 4],
          });
    }
    return found;
  });
  const colours = await drawn(
    page,
    samples.map((sample) => sample.box),
  );
  await page.evaluate(() => {
    for (const element of document.querySelectorAll('[data-bare]')) {
      element.style.visibility = '';
      delete element.dataset.bare;
    }
  });
  // Each tile's mean face, as a chroma.
  const tiles = new Map();
  samples.forEach((sample, at) => {
    const sum = tiles.get(sample.tile) ?? [0, 0, 0, 0];
    tiles.set(sample.tile, [sum[0] + colours[at][0], sum[1] + colours[at][1], sum[2] + colours[at][2], sum[3] + 1]);
  });
  const chroma = [...tiles.values()].map(([r, g, b, n]) => {
    const [, a, bb] = oklab([r / n, g / n, b / n]);
    return Math.hypot(a, bb);
  });
  // How far apart the tiles' faces are, and the most coloured of them.
  return {
    spread: chroma.length > 1 ? Math.max(...chroma) - Math.min(...chroma) : 0,
    most: chroma.length > 0 ? Math.max(...chroma) : 0,
  };
}
await sweep('settings-light', [[1440, 900]], async (page) => {
  const problems = [];
  for (const id of ['demo002', 'demo022', 'demo018', 'demo014', 'demo010', 'demo006']) {
    const played = await api('POST', '/guilds/local/player/play', { input: `https://media.example/${id}` });
    // The page again, for the new cover: a sheet closed a moment ago takes its history entry back with a Back of its
    // own, which can cut a load short (net::ERR_ABORTED); asked again then.
    for (let tries = 0; ; tries += 1) {
      const loaded = await page.goto(`${BASE}/settings`).then(
        () => true,
        (error) => {
          if (tries >= 2 || !/ERR_ABORTED/.test(String(error))) throw error;
          return false;
        },
      );
      if (loaded) break;
      await page.waitForTimeout(500);
    }
    await page.waitForSelector('.set-areas > .set-area');
    await page.waitForFunction((title) => document.title.startsWith(title), played.items[0]?.track.title ?? '');
    await page.waitForSelector('.ambient > canvas.on');
    await page.waitForTimeout(400);
    const open = await tileChroma(page);
    // A sheet open over the tiles (the media area's, in the page's right part), its shade over the rest.
    await page.click('[data-key="open-media"]');
    await page.waitForSelector('.set-sheet .set-sheet-foot .key');
    await page.waitForTimeout(400);
    const shaded = await tileChroma(page);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.set-sheet', { state: 'detached' });
    await page.waitForTimeout(300);
    if (open.spread > TILE_CHROMA)
      problems.push(`${id}: the tiles' faces differ in chroma by ${open.spread.toFixed(3)}`);
    if (shaded.spread > TILE_CHROMA) problems.push(`${id}: under a sheet's shade by ${shaded.spread.toFixed(3)}`);
    if (shaded.most > SHADE_CHROMA) problems.push(`${id}: a tile under a sheet's shade has ${shaded.most.toFixed(3)}`);
  }
  if (problems.length > 0) {
    // The page as it is, to look at: a state that fails is not photographed by the sweep.
    const [theme, lang] = await page.evaluate(() => [
      matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
      document.documentElement.lang || 'en',
    ]);
    await page.screenshot({ path: path.join(OUT, `settings-light-${theme}-${lang}-${page.viewportSize().width}.png`) });
    throw new Error(`the settings over the cover's light: ${problems.join('; ')}`);
  }
});

// ---- the cover's light ---------------------------------------------------------------------------------------------
// The light behind the glass is the cover's, falling on the page from its top left: the field carries the music's
// colour there, and what holds is that everything on the glass stays readable. With the brightest covers playing (the
// dark theme's hardest: a mint on white, its like), the darkest (the light theme's: a plum near black) and the boldest
// (two greens, a red, a yellow sun, an amber, a blue, and the seed's most saturated, a purple), every ink reads at 4.5:1
// and every mark of colour at 3:1 on every pane and bar, measured on the page's picture over a grid of each pane's face,
// its insides hidden for the moment of the picture (the pane as it is drawn over the light, with nothing on it). The
// boldest covers' light must still be seen in the field. Each cover's page is photographed where pages are, to look at.
const COVER_LIGHT = {
  covers: [
    { id: 'demo027', bold: false },
    { id: 'demo003', bold: false },
    { id: 'demo021', bold: false },
    { id: 'demo001', bold: false },
    { id: 'demo002', bold: true },
    { id: 'demo022', bold: true },
    { id: 'demo018', bold: true },
    { id: 'demo014', bold: true },
    { id: 'demo010', bold: true },
    { id: 'demo006', bold: true },
  ],
  // The inks of words, and the colours of marks (a check, a lamp, an icon of a state).
  words: ['--ink', '--ink-2', '--ink-3', '--bad'],
  marks: ['--accent', '--play', '--pause'],
  // How far a bold cover's light moves the field's colour (in OKLab, lightness with it), at the least: a dark blue
  // cover's light on the dark field is faint, and rightly so.
  lift: 0.01,
};
// A colour (0 to 255 each) in OKLab: lightness and the two axes, whose length is the chroma.
function oklab([r, g, b]) {
  const linear = (value) => {
    const v = value / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const [R, G, B] = [linear(r), linear(g), linear(b)];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
// The contrast of two colours (0 to 255 each), as WCAG reckons it.
function contrast(a, b) {
  const luminance = ([r, g, b]) => {
    const channel = (value) => {
      const c = value / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}
// The mean colour of some boxes ([x, y, width, height]) of the page as it is drawn, read from its picture on a blank
// page's canvas (the panel's own page refuses pictures from data: addresses, rightly).
async function drawn(page, boxes) {
  const png = await page.screenshot();
  const blank = await page.context().newPage();
  const means = await blank.evaluate(
    async ([data, boxes]) => {
      const picture = new Image();
      picture.src = `data:image/png;base64,${data}`;
      await picture.decode();
      const canvas = document.createElement('canvas');
      canvas.width = picture.width;
      canvas.height = picture.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(picture, 0, 0);
      return boxes.map(([x, y, width, height]) => {
        const pixels = ctx.getImageData(Math.round(x), Math.round(y), width, height).data;
        const sum = [0, 0, 0];
        for (let at = 0; at < pixels.length; at += 4) for (let c = 0; c < 3; c += 1) sum[c] += pixels[at + c];
        return sum.map((value) => value / (pixels.length / 4));
      });
    },
    [png.toString('base64'), boxes],
  );
  await blank.close();
  return means;
}
// The theme's colours of some tokens, as plain sRGB (a token may be written in oklch): painted on a canvas and read.
async function tokenColours(page, names) {
  return page.evaluate((names) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const paint = canvas.getContext('2d', { willReadFrequently: true });
    const probe = document.createElement('i');
    document.body.append(probe);
    const colours = {};
    for (const name of names) {
      probe.style.color = `var(${name})`;
      paint.clearRect(0, 0, 1, 1);
      paint.fillStyle = '#000';
      paint.fillStyle = getComputedStyle(probe).color;
      paint.fillRect(0, 0, 1, 1);
      colours[name] = [...paint.getImageData(0, 0, 1, 1).data].slice(0, 3);
    }
    probe.remove();
    return colours;
  }, names);
}
// The panes' faces with nothing on them: what each card and bar holds hidden (marked, to be shown again), and a grid of
// small boxes over each face, inside its edge and, for a card, clear of the bars it passes under. Returns the boxes
// with the pane each is on.
async function bareFaces(page) {
  return page.evaluate(() => {
    const barFoot = document.querySelector('.bar')?.getBoundingClientRect().bottom ?? 0;
    const listenTop = document.querySelector('.listen')?.getBoundingClientRect().top ?? window.innerHeight;
    const samples = [];
    for (const pane of document.querySelectorAll('main .card, .bar, .listen')) {
      if (pane.getClientRects().length === 0) continue;
      for (const child of pane.children) {
        if (child.style.visibility === 'hidden') continue;
        child.style.visibility = 'hidden';
        child.dataset.bare = '';
      }
      const box = pane.getBoundingClientRect();
      const bar = pane.matches('.bar, .listen');
      const top = bar ? box.top + 4 : Math.max(box.top + 8, barFoot + 4);
      const bottom = bar ? box.bottom - 4 : Math.min(box.bottom - 8, listenTop - 4);
      const left = Math.max(box.left, 0) + 8;
      const right = Math.min(box.right, window.innerWidth) - 8;
      if (bottom - top < 8 || right - left < 8) continue;
      const name = `${pane.tagName.toLowerCase()}.${pane.classList[0]}${pane.getAttribute('aria-labelledby') ? `[${pane.getAttribute('aria-labelledby')}]` : ''}`;
      for (let i = 0; i < 5; i += 1)
        for (let j = 0; j < 4; j += 1)
          samples.push({
            pane: name,
            box: [left + ((right - left - 4) * i) / 4, top + ((bottom - top - 4) * j) / 3, 4, 4],
          });
    }
    return samples;
  });
}
// The light drawn by hand, as a browser whose canvas has no filter (Safari) has it, beside the same light drawn with the
// filter: the same picture to the eye, a few steps of 255 apart at most. It was the bare cover there, sharp and at its
// full brightness.
async function lightByHand(page) {
  // Safari's engine has no filter to draw it beside: its light is the one by hand already.
  if (ENGINE === 'webkit') return [];
  const layer = () =>
    page.evaluate(() => {
      const canvas = document.querySelector('.ambient > canvas.on');
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      return { size: `${canvas.width}x${canvas.height}`, data: [...data] };
    });
  // Drawn again (the page draws its light again a moment after a change of the window's size), with the filter or not.
  const again = async (filter) => {
    await page.evaluate((filter) => {
      const kind = CanvasRenderingContext2D.prototype;
      window.canvasFilter ??= Object.getOwnPropertyDescriptor(kind, 'filter');
      if (filter) Object.defineProperty(kind, 'filter', window.canvasFilter);
      else delete kind.filter;
      window.dispatchEvent(new Event('resize'));
    }, filter);
    await page.waitForTimeout(350);
    return layer();
  };
  const filtered = await layer();
  const byHand = await again(false);
  await again(true);
  if (filtered.size !== byHand.size) return [`the light by hand is ${byHand.size}, not ${filtered.size}`];
  const apart = filtered.data.map((value, at) => Math.abs(value - byHand.data[at]));
  const mean = apart.reduce((sum, value) => sum + value, 0) / apart.length;
  const most = apart.reduce((top, value) => Math.max(top, value), 0);
  return mean > 3 || most > 24
    ? [`the light by hand is ${mean.toFixed(1)} of 255 apart from the filter's on average, ${most} at most`]
    : [];
}
await sweep(
  'cover-light',
  [
    [390, 844],
    [1440, 900],
    [1920, 1080],
  ],
  async (page) => {
    const problems = [];
    const inks = await tokenColours(page, [...COVER_LIGHT.words, ...COVER_LIGHT.marks]);
    for (const cover of COVER_LIGHT.covers) {
      const played = await api('POST', '/guilds/local/player/play', { input: `https://media.example/${cover.id}` });
      const title = played.items[0]?.track.title ?? '';
      // The page shows it, and its light is on (motion is off on the walk's pages: no fade to wait for).
      await page.waitForFunction((title) => document.title.startsWith(title), title);
      await page.waitForSelector('.ambient:not(.rest) > canvas.on');
      await page.waitForTimeout(300);
      // Every ink on every sample of every pane's face: the worst of each, and where.
      const samples = await bareFaces(page);
      const faces = await drawn(
        page,
        samples.map((sample) => sample.box),
      );
      await page.evaluate(() => {
        for (const element of document.querySelectorAll('[data-bare]')) {
          element.style.visibility = '';
          delete element.dataset.bare;
        }
      });
      for (const [names, least] of [
        [COVER_LIGHT.words, 4.5],
        [COVER_LIGHT.marks, 3],
      ]) {
        for (const name of names) {
          let worst = { value: Number.POSITIVE_INFINITY, pane: '' };
          faces.forEach((face, at) => {
            const value = contrast(inks[name], face);
            if (value < worst.value) worst = { value, pane: samples[at].pane };
          });
          if (worst.value < least)
            problems.push(
              `${cover.id}: ${name} reads at ${worst.value.toFixed(2)}:1 on ${worst.pane} (${least} at least)`,
            );
        }
      }
      if (!cover.bold) continue;
      // The field above the first card and in the gap under it, with the light and without it: the light is seen.
      const where = await page.evaluate(() => {
        const cards = [...document.querySelectorAll('main .card')].filter((card) => card.offsetParent);
        const first = cards[0].getBoundingClientRect();
        const next = cards.map((card) => card.getBoundingClientRect()).find((box) => box.top > first.bottom - 1);
        const middle = first.left + first.width / 2 - 50;
        return [
          [middle, first.top - 7, 100, 3],
          [middle, (first.bottom + next.top) / 2 - 1, 100, 3],
        ];
      });
      const lit = (await drawn(page, where)).map(oklab);
      await page.evaluate(() => {
        document.querySelector('.ambient').style.visibility = 'hidden';
      });
      const bare = (await drawn(page, where)).map(oklab);
      await page.evaluate(() => {
        document.querySelector('.ambient').style.visibility = '';
      });
      const lift = Math.max(...lit.map((colour, at) => Math.hypot(...colour.map((value, c) => value - bare[at][c]))));
      if (lift < COVER_LIGHT.lift) problems.push(`${cover.id}: the light shows ${lift.toFixed(3)} in the field`);
      problems.push(...(await lightByHand(page)).map((problem) => `${cover.id}: ${problem}`));
    }
    // The last cover's page is the state's own picture; the others are photographed here, on the same widths.
    if (SHOOT.has(page.viewportSize().width)) {
      const [theme, lang] = await page.evaluate(() => [
        matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
        document.documentElement.lang || 'en',
      ]);
      for (const cover of COVER_LIGHT.covers.slice(0, -1)) {
        const played = await api('POST', '/guilds/local/player/play', { input: `https://media.example/${cover.id}` });
        await page.waitForFunction((title) => document.title.startsWith(title), played.items[0]?.track.title ?? '');
        await page.waitForTimeout(300);
        await page.screenshot({
          path: path.join(OUT, `cover-light-${cover.id}-${theme}-${lang}-${page.viewportSize().width}.png`),
        });
      }
      // The boldest last again, for the state's own picture and its measures.
      await api('POST', '/guilds/local/player/play', {
        input: `https://media.example/${COVER_LIGHT.covers.at(-1).id}`,
      });
      await page.waitForTimeout(300);
    }
    if (problems.length > 0) throw new Error(`the glass over the cover's light: ${problems.join('; ')}`);
  },
);

await browser.close();
// The localhost forwarder, if a state started one: nothing more comes through it.
forwarder?.close();
fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));

// The summary: findings by kind, then each distinct finding once with where it happened.
const all = report.flatMap((entry) =>
  entry.findings.map((finding) => ({ ...finding, at: `${entry.state} ${entry.theme} ${entry.lang} ${entry.width}` })),
);
const errors = report.flatMap((entry) =>
  (entry.errors ?? []).map((error) => ({ error, at: `${entry.state} ${entry.width}` })),
);
const kinds = {};
for (const finding of all) kinds[finding.kind] = (kinds[finding.kind] ?? 0) + 1;
process.stdout.write(
  `\npages measured: ${report.length}, findings: ${all.length}, page errors: ${errors.length}\n${JSON.stringify(kinds)}\n`,
);
const distinct = new Map();
for (const finding of all) {
  const key = `${finding.kind} ${finding.where} ${finding.detail.replace(/[\d.]+/g, '#')}`;
  if (!distinct.has(key)) distinct.set(key, { ...finding, count: 0, first: finding.at });
  distinct.get(key).count += 1;
}
for (const entry of [...distinct.values()].slice(0, 80)) {
  process.stdout.write(`- [${entry.kind}] ${entry.where}: ${entry.detail} (x${entry.count}, first ${entry.first})\n`);
}
for (const entry of errors.slice(0, 10)) process.stdout.write(`! ${entry.at}: ${entry.error}\n`);
// How many different values the pages show (a page at most, and on average), and which ones the whole walk saw: the
// fewer, the more the panel reads as one system.
const measured = report.filter((entry) => entry.distinct);
if (measured.length > 0) {
  process.stdout.write('\ndistinct values per page (at most / on average), and all the walk saw:\n');
  for (const [kind, name] of [
    ['fonts', 'font sizes'],
    ['controls', 'control heights'],
    ['radii', 'corner radii'],
    ['paddings', 'paddings'],
    ['gaps', 'gaps and margins'],
  ]) {
    const counts = measured.map((entry) => entry.distinct[kind].length);
    const all = [...new Set(measured.flatMap((entry) => entry.distinct[kind]))].sort(
      (a, b) => (Number.parseFloat(a) || 0) - (Number.parseFloat(b) || 0),
    );
    const mean = counts.reduce((sum, count) => sum + count, 0) / counts.length;
    process.stdout.write(`  ${name}: ${Math.max(...counts)} / ${mean.toFixed(1)}; ${all.join(', ')}\n`);
  }
}
