/**
 * The panel's start: who is logged in, which server to show, the frame (the bar, the page, the listening bar), the
 * live connection, and the keyboard shortcuts.
 *
 * Pages: / (the player), /stats, /stats/wrapped, /logs (the host only) and /login. Moving between them keeps the player screen and
 * the listening bar alive, so the music in this browser does not stop when someone looks at the statistics.
 */
import {
  ApiError,
  api,
  authMethods,
  coverUrl,
  isWayOff,
  joinListen,
  loggingOut,
  type Player,
  setCsrf,
  useLoginLink,
  whenLoggedOut,
} from './api.ts';
import { avatarUrl, face, fill, guildIconUrl, h, holdWhile, icon, refill } from './dom.ts';
import { Live } from './live.ts';
import { logoMark } from './logo.ts';
import { applyQueuePatch, type QueuePatchMessage } from './queue-patch.ts';
import { liveAway, playerReady } from './ready.ts';
import { blurAndTone, blurReach, toneOf } from './soft.ts';
import {
  collect,
  hostLike,
  isPerson,
  keep,
  liveWhy,
  lookOnlyWhy,
  mayControl,
  maySkip,
  NO_VOTES,
  PLAIN,
  state,
  t,
  update,
  watch,
} from './state.ts';
import { closeSheets, goTo, layerBack, layerOpen, messageOf, problem, toast } from './ui/layers.ts';
import { addCard } from './views/add.ts';
import { guestCard } from './views/guest.ts';
import { historyCard } from './views/history.ts';
import { lightField } from './views/light.ts';
import { listenBar } from './views/listen.ts';
import { lyricsView } from './views/lyrics.ts';
import { applyLook, menuSheet, serversSheet, shortcutsDialog } from './views/menu.ts';
import { nowCard } from './views/now.ts';
import { loginPage, logsPage, noServerPage, statsPage, waitingPage } from './views/pages.ts';
import { act, placeNow, refreshLikes, seekTo, skipOrVote } from './views/player.ts';
import { queueCard } from './views/queue.ts';
import { settingsPage } from './views/settings.ts';
import { troubleSentence } from './views/settings-model.ts';
import { addPage } from './views/shared.ts';
import { voiceCard } from './views/voice.ts';
import { wrappedPage } from './views/wrapped.ts';

const root = document.getElementById('app') as HTMLElement;

// While the live connection is away the player's keys are off, and the one the keyboard is on keeps the focus.
holdWhile(() => liveAway(state.player, state.live));

type Route = 'player' | 'stats' | 'logs' | 'wrapped' | 'add' | 'settings';

// The page a path shows; the log is the host's only.
function routeOf(path: string): Route {
  // A guest has the player alone (and the page of what another app shared, which says a guest only listens).
  if (state.me?.kind === 'guest') return path.startsWith('/add') ? 'add' : 'player';
  // Wrapped is a page under the statistics: its own address, before the statistics' own.
  if (path.startsWith('/stats/wrapped')) return 'wrapped';
  if (path.startsWith('/stats')) return 'stats';
  // What another app shared (the installed panel is a share target).
  if (path.startsWith('/add')) return 'add';
  if (path.startsWith('/logs') && hostLike()) return 'logs';
  // jukecord's own settings are the host's alone: its token or its own login link, never a member's admin level.
  if (path.startsWith('/settings') && state.me?.kind === 'host') return 'settings';
  return 'player';
}

/**
 * Goes to the login page (the login is gone or never was): a guest's, because its listening link has ended; a login
 * the panel had, because it has ended (the host ended it, or every other login, or it ran out), which the page says
 * (it showed the login page with no word of why). Never logged in here: the page as it is.
 */
function toLogin(error?: string, reason = ''): void {
  const next = location.pathname === '/login' ? '/' : `${location.pathname}${location.search}`;
  // A logout of this page's own says nothing on the login page: the 4401 and the 401s it brings are expected. A login
  // whose way in is off (SSO turned off for a while) is kept by jukecord and lets in again once it is back: said so,
  // at the first visit too (where nothing was known of it), not "Your login has ended".
  const lost = isWayOff(reason)
    ? 'way-off'
    : state.me?.kind === 'guest'
      ? 'listen-ended'
      : state.me
        ? 'ended'
        : undefined;
  const why = error ?? (loggingOut() ? undefined : lost);
  location.assign(`/login?${new URLSearchParams({ ...(why ? { error: why } : {}), next })}`);
}

/**
 * A listening link opened (/listen#<code>): the code after the "#" goes to jukecord from here (it never reaches a
 * server otherwise, so no log or proxy sees it) and leaves the address at once. In: the panel opens as usual, as the
 * guest (or as the login this browser has already). Not in: the login page says why.
 */
async function join(): Promise<boolean> {
  const code = location.hash.slice(1);
  history.replaceState(null, '', '/');
  fill(root, waitingPage(state.status, t().joining));
  try {
    await joinListen(code);
    return true;
  } catch (error) {
    const reason =
      error instanceof ApiError && error.status === 429
        ? 'too-many'
        : error instanceof ApiError && error.status === 409
          ? 'listen-full'
          : 'listen-link';
    // Held back: with when to try again, which the page says (it said ten minutes, whatever was left of them).
    const retry = error instanceof ApiError && error.status === 429 ? error.retryAfter : null;
    location.assign(`/login?${new URLSearchParams({ error: reason, ...(retry ? { retry: String(retry) } : {}) })}`);
    return false;
  }
}

// Where a login link leads; its code is the rest of the path.
const LINK_PATH = '/auth/link/';

/**
 * A login link opened (/auth/link/<code>): the code goes to jukecord from here, so that only a browser that shows the
 * page uses the link up (a chat's preview of it did). In: the panel opens as usual. Not in: the panel all the same for a
 * browser logged in already (the link opened a second time, from a tab kept or the terminal), else the login page says
 * why.
 */
async function enter(): Promise<boolean> {
  const code = location.pathname.slice(LINK_PATH.length);
  for (let wait = 1000; ; wait = Math.min(10_000, wait * 2)) {
    fill(root, waitingPage(state.status, t().loggingIn));
    try {
      await useLoginLink(code);
      break;
    } catch (error) {
      // No answer, or a failure of jukecord's own (it is starting again): the link still stands, and is tried again.
      if (!(error instanceof ApiError) || error.status >= 500) {
        fill(root, waitingPage(state.status, error instanceof ApiError ? t().startFailed : t().offline));
        await new Promise((resolve) => window.setTimeout(resolve, wait));
        continue;
      }
      const inAlready = await api.me().then(
        () => true,
        () => false,
      );
      if (inAlready) break;
      const query = new URLSearchParams({ error: error.status === 429 ? 'too-many' : 'link' });
      if (error.status === 429 && error.retryAfter) query.set('retry', String(error.retryAfter));
      location.replace(`/login?${query}`);
      return false;
    }
  }
  // The used code leaves the address, so a reload opens the panel.
  history.replaceState(null, '', '/');
  return true;
}

async function boot(): Promise<void> {
  applyLook();
  try {
    update({ status: await api.status() });
  } catch {
    // jukecord not answering: the login page and the frame say so through the live connection below.
  }
  if (location.pathname === '/login') {
    // The ways in that are set up here; without an answer, the page shows what the status says (Discord, the host's).
    const methods = await authMethods().catch(() => null);
    fill(root, loginPage(state.status, methods, new URLSearchParams(location.search).get('error')));
    return;
  }
  if (location.pathname === '/listen' && !(await join())) return;
  if (location.pathname.startsWith(LINK_PATH) && !(await enter())) return;
  whenLoggedOut((reason) => toLogin(undefined, reason));
  // Who is logged in. jukecord not answering, or answering with a failure (busy, an error of its own): the page says
  // so and asks again (1 s, doubling up to 10 s), as for the servers below, instead of staying blank.
  let me: Awaited<ReturnType<typeof api.me>> | null = null;
  for (let wait = 1000; me === null; wait = Math.min(10_000, wait * 2)) {
    try {
      me = await api.me();
    } catch (error) {
      // The request went to the login page itself, with jukecord's reason (a login whose way in is off is told so):
      // going again here, with no reason, took that page's place and its words.
      if (error instanceof ApiError && error.status === 401) return;
      // A request that never got an answer (no connection, or none within the panel's time: status 0) is jukecord not
      // answering; an answer that is a failure is its own.
      fill(
        root,
        waitingPage(state.status, error instanceof ApiError && error.status > 0 ? t().startFailed : t().offline),
      );
      await new Promise((resolve) => window.setTimeout(resolve, wait));
    }
  }
  setCsrf(me.csrf);
  update({ me });
  // Just after a start jukecord may not know its Discord servers yet (503), or may not answer at all: the page says
  // so and asks again (1 s, doubling up to 10 s) instead of staying blank.
  let guilds: Awaited<ReturnType<typeof api.guilds>> | null = null;
  const bootedAt = performance.now();
  for (let wait = 1000; guilds === null; wait = Math.min(10_000, wait * 2)) {
    try {
      guilds = await api.guilds();
    } catch (error) {
      // The request went to the login page itself, with jukecord's reason (a login whose way in is off is told so):
      // going again here, with no reason, took that page's place and its words.
      if (error instanceof ApiError && error.status === 401) return;
      // 503: jukecord answers but cannot list them yet. Said as jukecord says why, in the panel's language: still
      // connecting to Discord (the panel's own words for it), or a split's core starting, restarting or away for a
      // while ("the core has not answered for 3 minutes; check that it is running"). Every 503 read as "connecting to
      // Discord", with its spinner, even where there is no Discord at all and the core had stopped.
      const discord = error instanceof ApiError && error.status === 503 && /connecting to Discord/.test(error.message);
      if (discord) {
        const status = await api.status().catch(() => null);
        if (status) update({ status });
        // Discord out of reach, or the token refused: the host needs the settings to mend it, so the panel opens with no
        // server to show (it waited here for good, and the page that could help was behind it). A start's own few
        // seconds are waited for, off the settings page.
        const slow = performance.now() - bootedAt > 8000;
        if (me.kind === 'host' && (status?.discordTrouble || slow || routeOf(location.pathname) === 'settings')) {
          guilds = [];
          break;
        }
      }
      const why = discord
        ? state.status?.discordTrouble
          ? t().botDown
          : t().connectingDiscord
        : !(error instanceof ApiError) || error.status !== 503
          ? t().offline
          : messageOf(error);
      fill(root, waitingPage(state.status, why));
      await new Promise((resolve) => window.setTimeout(resolve, wait));
    }
  }
  let saved: string | null = null;
  try {
    saved = localStorage.getItem('jukecord.guild');
  } catch {
    saved = null;
  }
  const guild = guilds.find((entry) => entry.id === saved) ?? guilds[0] ?? null;
  update({ guilds, guild });
  frame();
  if (!guild) void findServer(saved);
}

// With no server to show (Discord out of reach, the bot in none yet), asks for one every few seconds and opens it once
// there is one: the panel showed none until it was loaded again.
async function findServer(saved: string | null): Promise<void> {
  while (!state.guild) {
    await new Promise((resolve) => window.setTimeout(resolve, 4000));
    try {
      const status = await api.status();
      update({ status });
      // Connected meanwhile: who the bot is, for the key that adds it to a server.
      if (status.discord && !state.me?.bot) update({ me: await api.me() });
      const guilds = await api.guilds();
      const guild = guilds.find((entry) => entry.id === saved) ?? guilds[0];
      if (!guild) continue;
      update({ guilds });
      choose(guild.id);
    } catch {
      // Still none, or jukecord away for a moment: asked again.
    }
  }
}

// The live connection, made once the frame is up.
let live: Live;
// Whether it has been open for the server shown: until then the bar says "Connecting", after that "Reconnecting" (a
// server switch starts again from "Connecting", as the card does: nothing was lost).
let everOpen = false;
// Whether the history and the likes were asked for this server a moment ago (the panel's opening, a switch to it): the
// first whole state after that asks nothing again. A first visit asked for each twice, the history's 17 KiB included.
let justAsked = false;

// The panel starts again with the servers there are now, once no sheet or dialog is open over it: the one that set up a
// bot still says how its restart went.
function startAgain(): void {
  const wait = window.setInterval(() => {
    if (layerOpen() || document.querySelector('.set-sheet')) return;
    window.clearInterval(wait);
    location.reload();
  }, 300);
}

function frame(): void {
  // Browser-only, or with a bot: their servers are others, so a jukecord that came back as the other starts the panel
  // again (one left open while a bot was set up stood at "Reconnecting" to a server that is no more).
  const mode = state.status?.mode;
  let changed = false;
  watch(['status'], () => {
    if (changed || !mode || !state.status || state.status.mode === mode) return;
    changed = true;
    startAgain();
  });
  live = new Live({
    status: (status) => {
      // A connection lost before the first state came: that state is a reconnection's, after which the history and the
      // likes are asked again (tracks may have played meanwhile).
      if (status === 'closed') justAsked = false;
      update({ live: status });
    },
    outdated: () => toast(t().reload, 'pause', 'refresh-cw'),
    message: (message) => receive(message),
    // 1013, jukecord asks to be tried again later: why is said now (in the person's language), and stays in the
    // bar's label (its title) and on the playing card until a connection is taken.
    waiting: (reason) => {
      update({ liveWaiting: reason });
      const why = liveWhy();
      if (why) toast(why, 'bad', 'wifi-off');
    },
    // 4401, the login is gone: to the login page. 4410, the server shown is closed to this login now: start again
    // with the servers it can open. 4403, this page's address is not the one jukecord expects: said on the page.
    ended: (code, reason) => {
      if (code === 4401) toLogin(undefined, reason);
      else if (code === 4410) startAgain();
      else {
        // Said now, and for as long as it lasts in the bar's label (whose title gives the reason) and on the playing
        // card, whole.
        update({ live: 'refused' });
        problem(t().wrongAddress);
      }
    },
  });

  // Back in view, or back on a network: whether the connection outlived it is asked at once.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') live.check();
  });
  window.addEventListener('online', () => live.check());

  // Open for the server shown: a drop from now on is a reconnection.
  watch(['live'], () => {
    if (state.live === 'open') everOpen = true;
  });

  // The bar.
  const version = h('span', { class: 'version' });
  const brand = h(
    'a',
    // Named in words: on a phone the name beside the mark is hidden, and the link would have no name.
    { class: 'brand', href: '/', 'data-route': 'player', 'aria-label': 'jukecord' },
    logoMark(26),
    // The name and the version, one group on one baseline, centred beside the mark.
    h('span', { class: 'wordmark' }, h('b', null, 'jukecord'), version),
  );
  const serverIcon = h('span', { class: 'guild-icon' });
  const serverName = h('span', { class: 'label' });
  // Its name cut short when long, given whole in its title (the mark for the layout's instrument).
  const server = h(
    'button',
    { class: 'server', type: 'button', 'data-clip': 'ok' },
    serverIcon,
    serverName,
    icon('chevron-down'),
  );
  const pill = h('span', { class: 'pill' });
  const toasts = h('div', { class: 'toasts', 'aria-live': 'polite' });
  // The room between the bar's parts, where the toasts live.
  const spacer = h('div', { class: 'spacer' }, toasts);
  const nav = h('nav', { class: 'nav' });
  const account = h('button', { class: 'account', type: 'button', 'data-act': 'menu' });
  const bar = h('header', { class: 'bar' }, brand, h('span', { class: 'divider' }), server, pill, spacer, nav, account);
  // The pages keep their words in the bar while they fit beside its other parts with room left for a toast (a toast
  // lives in the bar, on two lines where it needs them): tried with the words, and their icons alone where they do not
  // fit. The window's width alone could not say it (the language, the pages a login has, a server's name change what
  // fits): from 901 to 1100 px the pages were four bare icons beside about 450 px of empty bar.
  const TOAST_ROOM = 200;
  const fitNav = () => {
    bar.classList.remove('nav-icons');
    // The spacer gets what the other parts leave (nothing of its own): its width is the room left with the words.
    if (!nav.hidden && nav.getClientRects().length > 0 && spacer.clientWidth < TOAST_ROOM)
      bar.classList.add('nav-icons');
  };
  // Again whenever the bar's width changes (its own size never follows the words, so this does not run in turn), and
  // once a font has come in (the words measured in the one standing in for it).
  new ResizeObserver(() => fitNav()).observe(bar);
  document.fonts.addEventListener('loadingdone', () => fitNav());

  // The pages. The player screen is built once and kept; the others are built on each visit.
  // Each page has one level-one heading: the player's is for screen readers (the cards carry their own titles).
  const playerTitle = h('h1', { class: 'sr' });
  watch(['lang'], () => {
    playerTitle.textContent = t().player;
  });
  playerTitle.textContent = t().player;
  // A guest sees the player and the queue (and the lyrics beside them while open); everyone else the whole screen. On a
  // window with two columns a guest's are one, in the middle, until the lyrics open beside it (style.css, .main.guest).
  const guest = state.me?.kind === 'guest';
  const playerScreen = h(
    'main',
    { class: guest ? 'main guest' : 'main' },
    playerTitle,
    // Adding comes right under what plays, above the queue: at the bottom of the queue it was a screen down on short
    // windows and phones, and far from "add a track" on an empty queue. A guest adds nothing.
    h('div', { class: 'col' }, nowCard(live), guest ? null : addCard(), queueCard()),
    // The right column also holds the lyrics, in place of the cards above them while they are open; a guest's has the
    // people listening and its link, as the voice channel and the history are not a guest's to see. That card shows on
    // one column only (a phone's listening bar has no room for the faces); on two, the bar and the menu say the same.
    guest
      ? h('div', { class: 'col side' }, guestCard(), lyricsView(live))
      : h('div', { class: 'col side' }, voiceCard(), historyCard(), lyricsView(live)),
  );
  // The cards rise into place once, when the panel opens; coming back from another page they are simply there.
  window.setTimeout(() => playerScreen.classList.add('risen'), 1200);
  const page = h('div', { class: 'page-slot', style: 'min-height:0;display:contents' });
  const listen = listenBar(live);
  fill(root, h('div', { class: 'app' }, bar, playerScreen, page, listen));

  let leave: (() => void) | null = null;
  const show = () => {
    const route = routeOf(location.pathname);
    leave?.();
    leave = null;
    // The pages that are a server's own have nothing to show without one.
    const bare = !state.guild && route !== 'settings' && route !== 'logs';
    playerScreen.hidden = route !== 'player' || bare;
    update({ onPlayer: !playerScreen.hidden });
    // Nor has the bar that listens.
    listen.hidden = !state.guild;
    // The cover's light at rest off the player's page (lightAway, below).
    lightAway(route !== 'player');
    if (route === 'player' && !bare) {
      fill(page);
    } else {
      const built = collect(() =>
        bare
          ? noServerPage()
          : route === 'stats'
            ? statsPage()
            : route === 'wrapped'
              ? wrappedPage()
              : route === 'add'
                ? addPage(navigate, () => serversSheet(choose))
                : route === 'settings'
                  ? settingsPage()
                  : logsPage(),
      );
      leave = built.dispose;
      fill(page, built.value);
    }
    drawBar();
  };
  const navigate = (path: string) => {
    // The sheet first: its history entry, when it is the newest, becomes the new page's (see goTo).
    closeSheets();
    goTo(path);
    show();
  };
  // Back and Forward: a layer's own entry closes the layer on top (or was the panel's own); any other is a page.
  window.onpopstate = (event) => {
    if (!layerBack(event.state)) show();
  };
  // Links inside the panel move between pages without reloading (which would stop the music here).
  document.addEventListener('click', (event) => {
    const link = (event.target as Element).closest('a[data-route]') as HTMLAnchorElement | null;
    if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    // With what it asks of the page (/settings?change=discord opens the bot's setup there).
    const to = new URL(link.href);
    navigate(`${to.pathname}${to.search}`);
  });

  const drawBar = () => {
    const words = t();
    const route = routeOf(location.pathname);
    version.textContent = state.status ? `v${state.status.version}` : '';
    const guild = state.guild;
    const iconUrl = guild ? guildIconUrl(guild.id, guild.icon) : null;
    refill(
      serverIcon,
      `${iconUrl}|${guild?.name}`,
      iconUrl ? h('img', { src: iconUrl, alt: '' }) : (guild?.name ?? '?').slice(0, 1),
    );
    serverName.textContent = guild?.name ?? '';
    // A long name is cut short in the bar: the key's title gives it whole (and says what the key opens).
    server.title = guild ? `${words.servers}: ${guild.name}` : words.servers;
    server.setAttribute('aria-label', `${words.servers}: ${guild?.name ?? ''}`);
    // Browser-only has one local queue (the bar's state says so); one server needs no chooser.
    server.hidden = state.status?.mode === 'browser-only' || !guild;
    server.disabled = state.guilds.length <= 1;
    (server.querySelector('.icon:last-child') as SVGElement | null)?.toggleAttribute(
      'hidden',
      state.guilds.length <= 1,
    );
    // One label for the state of the connection, then whether this login may only look. A guest's is the connection's
    // alone: its account key and menu say it is a guest ("Guest" here as well made three in the bar, beside a lamp
    // that told no state). Someone without the DJ role whose Skip is a vote may do more than look: the label says that
    // (it said "View only" beside a Skip key that worked). What a login may do is no state of the music or the
    // connection: its lamp is unlit, as Browser only's is (in the pause colour it read as "paused").
    const guestLogin = state.me?.kind === 'guest';
    const limited = Boolean(guild) && !mayControl();
    const voter = limited && maySkip();
    const [tone, label] = !guild
      ? // No server to show, and no live connection for one: how the bot stands.
        state.status?.discord
        ? ['idle', words.noServer]
        : state.status?.discordTrouble
          ? ['bad', words.discordDown]
          : ['pause', words.connectingLive]
      : state.live === 'refused'
        ? ['bad', words.refused]
        : state.live !== 'open'
          ? ['pause', everOpen ? words.reconnecting : words.connectingLive]
          : guestLogin
            ? ['play', words.connected]
            : state.status?.mode === 'browser-only'
              ? ['idle', words.browserOnly]
              : state.status && !state.status.discord
                ? ['bad', words.discordDown]
                : limited
                  ? ['idle', voter ? words.skipByVote : words.lookOnly]
                  : ['play', words.connected];
    pill.className = `pill tone-${tone}`;
    pill.title =
      state.live === 'refused'
        ? words.wrongAddress
        : state.live !== 'open' && state.liveWaiting !== null
          ? (liveWhy() ?? '')
          : !guestLogin && limited
            ? voter
              ? words.skipByVoteHint
              : lookOnlyWhy()
            : // The bot not connected after a login that failed: why, in Discord's terms.
              label === words.discordDown && state.status?.discordTrouble
              ? troubleSentence(state.status.discordTrouble, words)
              : '';
    // Its word cut short on a phone's bar, where the version beside the mark and the server's name share its room (the
    // whole word is its title).
    refill(
      pill,
      label,
      h('span', { class: 'dot' }),
      h('span', { class: 'pill-word', title: label, 'data-clip': 'ok' }, label),
    );
    // The links and the account key are rebuilt only when what they show changes: a click or the focus on them
    // must survive the status and guild updates.
    const host = hostLike();
    // jukecord's own settings, the host's alone (not a member's admin level): a page of the bar's on a wide window.
    const owner = state.me?.kind === 'host';
    // A guest has the player alone: no pages to move between.
    nav.hidden = guestLogin;
    refill(
      nav,
      `${route}|${state.lang}|${host}|${owner}`,
      ...(
        [
          ['/', 'player', 'music-2', words.player],
          ['/stats', 'stats', 'chart-column', words.stats],
          ...(host ? [['/logs', 'logs', 'scroll-text', words.logs]] : []),
          ...(owner ? [['/settings', 'settings', 'settings', words.settings]] : []),
        ] as [string, Route, 'music-2', string][]
      ).map(([path, name, iconName, text]) =>
        h(
          'a',
          {
            href: path,
            'data-route': name,
            // Wrapped is under the statistics: their link stays the current one there.
            'aria-current': route === name || (name === 'stats' && route === 'wrapped') ? 'page' : null,
            title: text,
          },
          icon(iconName),
          h('span', { class: 'label' }, text),
        ),
      ),
    );
    const me = state.me;
    // The host has no Discord name: "Host" in the panel's language; a friend and a guest neither.
    const name =
      me?.kind === 'host'
        ? words.host
        : me?.kind === 'friend'
          ? words.friend
          : me?.kind === 'guest'
            ? words.guest
            : (me?.name ?? '');
    if (me)
      refill(
        account,
        `${me.id}|${name}|${me.avatar}`,
        // The host, a friend and a guest have no account: a person in their face, not the letter of a word. A member
        // has one (at the host's identity provider or directory): their initials.
        face(name, avatarUrl(me.id, me.avatar), 'sm', !isPerson()),
        // Cut short when long (a Discord name can be 32 letters), with the whole name as its title.
        h('span', { class: 'name', title: name, 'data-clip': 'ok' }, name),
        icon('menu'),
      );
    // The name the key shows, then what it opens (a screen reader hears what is on the key). Its title says the same:
    // on a phone the key is a face and the menu's icon alone, its name hidden for the bar's room, as the server's key
    // has its title.
    const accountName = name ? `${name}, ${words.menu}` : words.menu;
    account.setAttribute('aria-label', accountName);
    account.title = accountName;
    // The words may fit now, or no longer (another language, the server's name, the pages this login has).
    fitNav();
  };
  server.onclick = () => serversSheet(choose);
  // The key says whether its menu is open (screen readers, and the bar shows it held while it is).
  account.setAttribute('aria-haspopup', 'dialog');
  account.setAttribute('aria-expanded', 'false');
  // The key opens the menu and closes it again (on a phone the menu covers the page, and this key stays above it).
  const menuHooks = {
    opened: () => account.setAttribute('aria-expanded', 'true'),
    closed: () => account.setAttribute('aria-expanded', 'false'),
  };
  account.onclick = (event) => {
    // The second press of a double click is the first one's: the menu opened and closed at once.
    if (event.detail > 1) return;
    if (account.getAttribute('aria-expanded') === 'true') closeSheets();
    else menuSheet(navigate, menuHooks);
  };
  watch(['status', 'guild', 'live', 'liveWaiting', 'lang', 'me', 'guilds', 'votes'], drawBar);
  // The light behind the glass: the cover of the track playing, in two layers that take turns, so the old cover fades
  // out while the new one fades in. Nothing playing: the last track played, at half the strength (the ambient's rest
  // class), so the glass keeps a light behind it; with nothing played yet, the field's own white light alone. Each
  // layer is a small picture, a tenth of the window, blurred and toned as it is drawn (paintLight), which the page
  // scales up: a blur over the whole window, drawn at its full size, cost a phone's graphics most of what they had.
  const ambient = h('div', { class: 'ambient', 'aria-hidden': 'true' }, h('canvas'), h('canvas'));
  document.body.prepend(ambient);
  const layers = [...ambient.children] as HTMLCanvasElement[];
  // A third layer of the same cover, unseen at rest, that brightens with the music's low end while this browser
  // listens (light.ts).
  const beat = h('canvas', { class: 'beat' });
  ambient.append(beat);
  lightField(beat);
  // The picture each layer shows (the two that take turns, then the beat's), to draw again in another window's shape
  // or another theme's tone.
  const painted = new Map<HTMLCanvasElement, HTMLImageElement | null>();
  // Draws a cover on a layer: a tenth of the window in its shape (64 points across: the blur leaves nothing finer to
  // see), filled as a cover fills its box, blurred by a ninth of its width and toned for the theme, as the page drew it
  // at the window's size before (style.css, --ambient-tone).
  const paintLight = (layer: HTMLCanvasElement, picture: HTMLImageElement | null) => {
    painted.set(layer, picture);
    const width = 64;
    const height = Math.max(1, Math.round((width * window.innerHeight) / Math.max(1, window.innerWidth)));
    // Set again even when the same: a canvas's size set clears it, for the drawing below.
    layer.width = width;
    layer.height = height;
    const pen = layer.getContext('2d');
    if (!pen || !picture || picture.naturalWidth === 0) return;
    const tone = getComputedStyle(document.documentElement).getPropertyValue('--ambient-tone').trim();
    const blur = width * 0.11;
    const scale = Math.max(width / picture.naturalWidth, height / picture.naturalHeight);
    const drawnWidth = picture.naturalWidth * scale;
    const drawnHeight = picture.naturalHeight * scale;
    const left = (width - drawnWidth) / 2;
    const top = (height - drawnHeight) / 2;
    // Asked of the kind, not of this pen: a filter set on a pen that has none stays on it as a plain word.
    if ('filter' in CanvasRenderingContext2D.prototype) {
      pen.filter = `blur(${blur.toFixed(2)}px) ${tone}`;
      pen.drawImage(picture, left, top, drawnWidth, drawnHeight);
      return;
    }
    // A browser whose canvas has no filter (Safari): the same done by hand (soft.ts), on a drawing with room around it
    // for the blur to reach what of the cover stands outside the window.
    const reach = blurReach(blur);
    const wide = h('canvas');
    wide.width = width + 2 * reach;
    wide.height = height + 2 * reach;
    const ink = wide.getContext('2d', { willReadFrequently: true });
    if (!ink) return;
    ink.drawImage(picture, left + reach, top + reach, drawnWidth, drawnHeight);
    const pixels = ink.getImageData(0, 0, wide.width, wide.height);
    blurAndTone(pixels.data, wide.width, wide.height, blur, toneOf(tone));
    pen.putImageData(pixels, -reach, -reach);
  };
  // Every layer drawn again with its picture: the window's shape changed, or the theme's tone.
  const repaintLight = () => {
    for (const [layer, picture] of painted) paintLight(layer, picture);
  };
  let reshaped = 0;
  window.addEventListener('resize', () => {
    window.clearTimeout(reshaped);
    reshaped = window.setTimeout(repaintLight, 200);
  });
  // Another theme's tone, once the page has it (the menu's choice, or the system's).
  watch(['theme'], () => window.requestAnimationFrame(repaintLight));
  window
    .matchMedia('(prefers-color-scheme: dark)')
    .addEventListener('change', () => window.requestAnimationFrame(repaintLight));
  // A cover's picture to draw: one the page has already (the playing card's disc, a row's album) when there is one,
  // so the light asks jukecord for nothing more (it asked for each cover again, twice); else loaded once. Null when it
  // does not load.
  const pictureOf = (address: string): Promise<HTMLImageElement | null> => {
    const whole = new URL(address, location.href).href;
    // Loaded here: what the page has none of yet.
    const load = () => {
      const picture = new Image();
      picture.decoding = 'async';
      picture.src = whole;
      return picture.decode().then(
        () => picture,
        () => null,
      );
    };
    const there = [...document.images].find((image) => image.src === whole);
    if (!there) return load();
    if (there.complete) return Promise.resolve(there.naturalWidth > 0 ? there : null);
    // Still loading (the playing card's disc, as the panel opens): the light waits for it rather than asking again; a
    // picture the page holds off on (out of sight, loaded lazily) is loaded here after a moment instead.
    return new Promise((resolve) => {
      const later = window.setTimeout(() => void load().then(resolve), 2000);
      const done = (picture: HTMLImageElement | null) => {
        window.clearTimeout(later);
        resolve(picture);
      };
      there.addEventListener('load', () => done(there), { once: true });
      there.addEventListener('error', () => done(null), { once: true });
    });
  };
  // The cover asked for (the track playing now, or the last one played), the one on the top layer, and which layer is
  // on top.
  let ambientCover: string | null = null;
  let shownCover: string | null = null;
  let ambientTop = 0;
  // While the layer that would take the next cover is still fading out its own, the change waits (a picture swapped
  // under a half-faded layer shows as a cut, which quick skips made every other time).
  let ambientWait = 0;
  const light = () => {
    ambientWait = 0;
    const cover = ambientCover;
    if (cover === shownCover) return;
    const top = layers[ambientTop];
    const free = layers[1 - ambientTop];
    if (!top || !free) return;
    if (!cover) {
      // Nothing playing: the light fades out and the field rests.
      top.classList.remove('on');
      shownCover = null;
      return;
    }
    // Still showing some of its old cover (its fade-out lasts 1.4 s): asked again in a moment, with whatever cover
    // is the newest by then. With motion off it is clear at once.
    if (Number(getComputedStyle(free).opacity) > 0.01) {
      ambientWait = window.setTimeout(light, 150);
      return;
    }
    // Taken now, so a second change meanwhile waits for this one's picture rather than starting another.
    shownCover = cover;
    ambientWait = -1;
    void pictureOf(cover).then((picture) => {
      ambientWait = 0;
      paintLight(free, picture);
      paintLight(beat, picture);
      // The new cover fades in over the old one, which fades out.
      free.classList.add('on');
      top.classList.remove('on');
      ambientTop = 1 - ambientTop;
      // A newer cover asked for while this one loaded takes its turn now.
      if (ambientCover !== shownCover) light();
    });
  };
  // Off the player's page (the settings, the statistics, the log) the light rests, further than with nothing playing
  // (style.css, .elsewhere), and the beat's layer is not seen: its tiles and a sheet's shade stood on the cover's colour
  // (a green cover gave the Server tile a green face beside grey ones, and the shade a grey-green). The player's page
  // has the music's light.
  let elsewhere = false;
  function lightAway(away: boolean): void {
    elsewhere = away;
    ambient.classList.toggle('rest', away || !state.player?.track);
    ambient.classList.toggle('elsewhere', away);
  }
  watch(['player', 'history'], () => {
    // The cover from jukecord's own address (see coverUrl): the track playing (or paused), else the newest played.
    const playing = state.player;
    const last = state.history[0];
    const guild = state.guild?.id;
    const resting = !playing?.track || elsewhere;
    const cover = playing?.track
      ? coverUrl(playing.guildId, playing.track)
      : last && guild
        ? coverUrl(guild, last.track)
        : null;
    ambient.classList.toggle('rest', resting);
    if (cover === ambientCover) return;
    ambientCover = cover;
    // A change already waiting takes the newest cover when its turn comes.
    if (!ambientWait) light();
  });
  // The tab shows what plays; on its own watch, so player snapshots do not redraw the bar.
  watch(['player'], () => {
    document.title = state.player?.track ? `${state.player.track.title} · jukecord` : 'jukecord';
  });

  show();
  // Without a bot, the host's card says whether one only waits for a restart: asked of the settings once.
  if (state.me?.kind === 'host' && state.status?.mode === 'browser-only')
    void api['host-settings']().then(
      (view) => update({ botWaits: view.restart.pending.includes('JUKECORD_DISCORD_TOKEN') }),
      () => {},
    );
  // The first server to show, found after the panel opened with none: its pages in place of the one that said so (the
  // settings and the log stay as they are).
  let without = !state.guild;
  watch(['guild'], () => {
    if (!without || !state.guild) return;
    without = false;
    const route = routeOf(location.pathname);
    if (route === 'settings' || route === 'logs') {
      listen.hidden = false;
      return;
    }
    show();
  });
  if (state.guild) live.show(state.guild.id);
  // At once on opening; later refreshes wait a moment for the server to write the entry.
  void refreshHistory(0);
  // This login's likes, for the hearts and the liked list.
  void refreshLikes();
  justAsked = true;
  shortcuts();
  // Whether Discord is connected is asked again now and then (it is not part of the live updates).
  window.setInterval(async () => {
    try {
      const next = await api.status();
      const before = state.status;
      // Only a change of what the panel shows counts (the uptime changes every time and would redraw for nothing).
      const same =
        before !== null &&
        before.version === next.version &&
        before.discord === next.discord &&
        JSON.stringify(before.discordTrouble) === JSON.stringify(next.discordTrouble) &&
        before.mode === next.mode &&
        before.login.discord === next.login.discord;
      if (!same) update({ status: next });
    } catch {
      // The live connection's state already says jukecord is away.
    }
  }, 30_000);
}

// Switches to another server.
function choose(id: string): void {
  const guild = state.guilds.find((entry) => entry.id === id);
  if (!guild || guild.id === state.guild?.id) return;
  keep('guild', guild.id);
  // An open sheet (the menu with the old server's DJ role) belongs to the server it was opened for.
  closeSheets();
  everOpen = false;
  update({
    guild,
    player: null,
    queue: null,
    voice: null,
    listeners: { people: [], count: 0 },
    history: [],
    votes: NO_VOTES,
    sound: PLAIN,
  });
  live.show(guild.id);
  void refreshHistory();
  void refreshLikes();
  justAsked = true;
}

// Messages from the live connection.
function receive(message: Record<string, unknown>): void {
  if (message.type === 'error') {
    problem(String(message.message ?? 'error'));
    return;
  }
  if (typeof message.guild === 'string' && message.guild !== state.guild?.id) return;
  switch (message.type) {
    case 'state':
      update({
        player: message.player as Player,
        queue: message.queue as typeof state.queue,
        voice: message.voice as typeof state.voice,
        listeners: message.listeners as typeof state.listeners,
        // A jukecord from before votes sends none: none open, and Skip is not a vote.
        votes: (message.votes as typeof state.votes | undefined) ?? NO_VOTES,
        // Nor, before the sound, a sound: the track as it is.
        sound: (message.sound as typeof state.sound | undefined) ?? PLAIN,
      });
      // A whole state comes after (re)connecting: tracks may have played while this page was away, and likes may have
      // changed in another tab or in Discord. The first one after the panel opened, or after a switch of server, comes
      // a moment after both were asked for: they are not asked again.
      if (justAsked) justAsked = false;
      else {
        void refreshHistory(0);
        void refreshLikes();
      }
      return;
    case 'player': {
      const next = message.player as Player;
      const before = state.player;
      // Snapshots can arrive out of order on a busy connection; an older one is dropped.
      if (before && before.track?.id === next.track?.id && next.version < before.version) return;
      update({ player: next });
      // A track that ended or changed went into the history.
      if (before && (before.track?.id !== next.track?.id || (next.status === 'idle' && before.status !== 'idle'))) {
        void refreshHistory();
      }
      return;
    }
    case 'queue':
      update({ queue: message.queue as typeof state.queue });
      return;
    case 'queue-patch': {
      // The queue's changes since the version held (live.ts asks for them): applied to it, or, when they do not follow
      // it (a gap), the whole state asked for again.
      const next = state.queue ? applyQueuePatch(state.queue, message as unknown as QueuePatchMessage) : null;
      if (next === null) live.again();
      else if (next !== state.queue) update({ queue: next });
      return;
    }
    case 'voice':
      update({ voice: message.voice as typeof state.voice });
      return;
    case 'listeners':
      update({ listeners: message.listeners as typeof state.listeners });
      return;
    case 'votes':
      update({ votes: message.votes as typeof state.votes });
      return;
    case 'sound':
      update({ sound: message.sound as typeof state.sound });
      return;
  }
}

// The recent plays, asked again after a track changes (a short wait lets the server write the entry first).
let historyTimer = 0;
async function refreshHistory(wait = 400): Promise<void> {
  // A guest has no history to show (and may not ask for it).
  if (state.me?.kind === 'guest') return;
  window.clearTimeout(historyTimer);
  historyTimer = window.setTimeout(async () => {
    const guild = state.guild?.id;
    if (!guild) return;
    try {
      const history = await api.history(guild, 50);
      // An answer for a server no longer shown is dropped.
      if (state.guild?.id === guild) update({ history });
    } catch (error) {
      if (state.guild?.id === guild) problem(error);
    }
  }, wait);
}

// Space plays or pauses, the arrows seek, N skips, / goes to the add field, ? lists these.
function shortcuts(): void {
  // Whether the key with the focus was reached by a press of the mouse or a finger. (:focus-visible does not tell: in
  // Chromium and Safari it is true from the next press of any key on, so Space after a click on Skip skipped again.)
  let pressing = false;
  let byPointer = false;
  const pressed = (pointer: boolean) => () => {
    pressing = pointer;
    if (pointer) byPointer = true;
  };
  document.addEventListener('pointerdown', pressed(true), true);
  document.addEventListener('keydown', pressed(false), true);
  // Moved on by the panel itself after a click (a key that went away hands its focus on), it is still the pointer's.
  document.addEventListener('focusin', () => {
    byPointer = pressing;
  });
  document.addEventListener('keydown', (event) => {
    const target = event.target as HTMLElement;
    // Typing in a field, or a key with Ctrl/Cmd/Alt, is not a shortcut (a slider takes no words: only its arrows are
    // its own, below).
    // Nor is a key pressed while a sheet or a dialog is open: arrows there move between its choices.
    if (
      layerOpen() ||
      target.closest('input:not([type="range"]), textarea, select, [contenteditable], .dialog, .sheet') ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    )
      return;
    const guild = state.guild?.id;
    const player = state.player;
    // The character the key types; in an input mode that types no Latin letters (Hangul reports "ㅜ" for N, or
    // "Process"), the one its place types on a US keyboard instead. Only then: on Dvorak or Colemak the place of N types
    // another letter (B, K), which must not skip the track for the whole server.
    const typed = /^[\x20-\x7e]$/.test(event.key) ? event.key : placed(event.code, event.shiftKey);
    if (typed === '?') {
      event.preventDefault();
      shortcutsDialog();
      return;
    }
    if (!guild || routeOf(location.pathname) !== 'player') return;
    if (typed === '/') {
      event.preventDefault();
      (document.getElementById('add-input') as HTMLInputElement | null)?.focus();
      return;
    }
    // The keys below act on the player: not before its state has come, nor while the connection is away (the card's
    // keys are off then, and a press went to a jukecord that did not answer).
    if (!playerReady(player, state.live)) return;
    // N is Skip (read by its place too, see typed above), which someone without the DJ role may press as a vote where
    // Skip is one.
    if ((typed === 'n' || typed === 'N') && maySkip() && player?.track) {
      event.preventDefault();
      // Held down it repeats some thirty times a second, which emptied a queue for everyone: one press is one skip.
      if (!event.repeat) void skipOrVote(null);
      return;
    }
    if (!mayControl() || !player?.track) return;
    // Space on a key the keyboard reached presses that key (as everywhere); on a key last clicked with the mouse it
    // plays or pauses, rather than pressing Skip or Shuffle again.
    const keyboardKey = !byPointer && target.closest('button, a') !== null;
    if (event.key === ' ' && !keyboardKey) {
      event.preventDefault();
      // The track getting ready: nothing to pause yet, as the main key (at work then) says. Nor does Space held down
      // pause and resume by turns.
      if (player.status === 'loading' || event.repeat) return;
      void act(null, () => (player.status === 'paused' ? api.resume(guild) : api.pause(guild)));
    } else if (
      (event.key === 'ArrowRight' || event.key === 'ArrowLeft') &&
      !target.closest('[role="slider"], input[type="range"]')
    ) {
      event.preventDefault();
      seekTo(placeNow(player, live.now()) + (event.key === 'ArrowRight' ? 10_000 : -10_000));
    }
  });
}

// What a key types on a US keyboard, by its place (event.code), for the shortcuts' keys: N, / and ?. Hangul input
// types / and ? as they are; N is the one it changes, but all three are here for any other input mode that does.
function placed(code: string, shift: boolean): string | null {
  if (code === 'KeyN') return shift ? 'N' : 'n';
  if (code === 'Slash') return shift ? '?' : '/';
  return null;
}

void boot();
// Installable as an app: the service worker keeps the panel's own files for when jukecord cannot be reached (never the
// API or the audio). Browsers allow one on https and on this machine only; elsewhere the panel works as before.
if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('/sw.js').catch(() => {
    // Not installed (a browser that refuses it): the panel works the same without it.
  });
}
