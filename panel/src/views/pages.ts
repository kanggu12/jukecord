/**
 * The other pages: listening statistics, the log (for the host), and the login page.
 *
 * The charts follow one set of rules: columns at most 24px wide, rounded at the data end and square on the baseline,
 * 2px apart, one colour for the one measure (plays), checked for contrast on both themes; the whole column is the
 * hover and focus target, every value is in the tooltip and in the table view, and text never takes the bar colour.
 */
import { ranks } from '../../../src/core/facts.ts';
import { ApiError, type AuthMethods, api, directoryLogin, type LogRecord, type Stats, type Status } from '../api.ts';
import { niceTop } from '../axis.ts';
import { avatarUrl, face, fill, h, held, icon, refill } from '../dom.ts';
import { loginRefusal, retrySeconds, wholeEnd } from '../i18n.ts';
import { logoMark } from '../logo.ts';
import { state, t, watch } from '../state.ts';
import {
  apportioned,
  dayRangeText,
  dayText,
  hourSpanText,
  lengthParts,
  lengthText,
  momentText,
  monthText,
} from '../time.ts';
import { fadeEdges } from '../ui/fade.ts';
import { problem } from '../ui/layers.ts';
import { inviteAddress, troubleSentence } from './settings-model.ts';
import { count } from './wrapped.ts';

// A log record's moment in this browser's time zone, to the second, as the panel writes moments ("Nov 12, 14:03:27",
// "11월 12일 14:03:27"; the year when it is not this one).
function logTime(iso: string): string {
  return momentText(new Date(iso).getTime(), state.lang, { seconds: true });
}

// A column chart with a y axis, a tooltip on each column and a table view.
function columns(
  values: { label: string; tip: string; value: number }[],
  axis: { at: number; label: string }[],
  tableHead: [string, string],
): { plot: HTMLElement; table: HTMLElement } {
  const top = niceTop(Math.max(0, ...values.map((entry) => entry.value)));
  const tip = h('div', { class: 'chart-tip', hidden: true });
  const bars = h('div', { class: 'bars', role: 'list' });
  for (const entry of values) {
    const slot = h(
      'div',
      {
        class: `slot ${entry.value === 0 ? 'zero' : ''}`.trim(),
        tabindex: '0',
        role: 'listitem',
        'aria-label': `${entry.label}: ${t().playsCount(entry.value)}`,
      },
      h('div', { class: 'b', style: `height:${(entry.value / top) * 100}%` }),
    );
    const show = () => {
      // The column the tip is about, lit (one at a time: the pointer on one, the keyboard's focus on another).
      for (const other of bars.querySelectorAll('.slot.on')) other.classList.remove('on');
      slot.classList.add('on');
      tip.hidden = false;
      // The count with its unit ("5 plays"), then when (and for how long, a day's or a week's).
      fill(tip, h('b', { class: 'value' }, t().playsCount(entry.value)), entry.tip);
      placeTip(tip, slot, plot);
    };
    const hide = () => {
      slot.classList.remove('on');
      tip.hidden = true;
    };
    slot.onpointerenter = show;
    slot.onfocus = show;
    slot.onpointerleave = hide;
    slot.onblur = hide;
    bars.append(slot);
  }
  const plot = h(
    'div',
    { class: 'plot' },
    // The numbers stand on their lines (top, middle, bottom), as wide as the longest of them.
    h(
      'div',
      { class: 'yaxis', 'aria-hidden': 'true', style: `--digits:${String(top).length}` },
      h('span', { class: 'tick', style: 'top:0' }, String(top)),
      h('span', { class: 'tick', style: 'top:50%' }, String(top / 2)),
      h('span', { class: 'tick', style: 'top:100%' }, '0'),
    ),
    h(
      'div',
      null,
      bars,
      // Each label where it belongs on the bars, in bars from the first one's left edge (a day under the middle of its
      // bar, an hour at the edge where it starts: the hours' last label is 24, at the end of the last bar).
      h(
        'div',
        { class: 'axis', 'aria-hidden': 'true' },
        ...axis.map((tick) =>
          h('span', { class: 'tick', style: `--at:${(tick.at / values.length) * 100}` }, tick.label),
        ),
      ),
    ),
    tip,
  );
  const table = h(
    'table',
    { class: 'chart-table' },
    h('thead', null, h('tr', null, h('th', null, tableHead[0]), h('th', { class: 'n' }, tableHead[1]))),
    h(
      'tbody',
      null,
      ...values.map((entry) => h('tr', null, h('td', null, entry.label), h('td', { class: 'n' }, String(entry.value)))),
    ),
  );
  return { plot, table };
}

// Where a chart's tip stands: over its column, the point under it at the column's middle, when the chart has the room
// above the column; else beside the column's top, on the chart's wider side, the point at its side. Inside the chart's
// body either way (into its padding, a step short of the card's edge), so it never crosses the card's edge. (Centred
// over the column and pushed back inside the plot, a tip of the last hour stood over hours 18 to 22, its own column
// unmarked.)
function placeTip(tip: HTMLElement, slot: HTMLElement, plot: HTMLElement): void {
  // The tip's place is the plot's (its offset parent); its room across is the chart's body, padding and all.
  const frame = plot.getBoundingClientRect();
  const body = (plot.parentElement ?? plot).getBoundingClientRect();
  // The column's mark (its height is the count's) and the bars' box (the tip keeps above their baseline).
  const mark = (slot.firstElementChild ?? slot).getBoundingClientRect();
  const bars = (slot.parentElement ?? slot).getBoundingClientRect();
  const width = tip.offsetWidth;
  const height = tip.offsetHeight;
  // Apart from the column by the spacing scale's step, the point's length.
  const gap = 8;
  // The point clear of the tip's rounded corners: the corner (--r, 8 px) and half the turned square's width.
  const corner = 14;
  // The column's middle and its top, in the plot's coordinates; the body's sides in them too, a step inside them (at
  // the body's very side, the tip stood 2 px from the card's edge).
  const middle = mark.left + mark.width / 2 - frame.left;
  const top = mark.top - frame.top;
  const first = body.left - frame.left + gap;
  const last = body.right - frame.left - gap;
  const within = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));
  if (top - gap - height >= 0) {
    // Above: centred on the column as far as the chart's sides let it be.
    const left = within(middle - width / 2, first, last - width);
    tip.dataset.side = 'above';
    tip.style.left = `${left}px`;
    tip.style.top = `${top - gap - height}px`;
    // The point under the column's middle.
    tip.style.setProperty('--point', `${within(middle - left, corner, width - corner)}px`);
    return;
  }
  // Beside: a column too tall for the tip over it, the tip on the side with more of the chart.
  const right = middle < frame.width / 2;
  const left = right ? mark.right - frame.left + gap : mark.left - frame.left - gap - width;
  // Its top at the column's top, kept above the bars' baseline.
  const y = within(top, 0, bars.bottom - frame.top - height);
  tip.dataset.side = right ? 'right' : 'left';
  tip.style.left = `${left}px`;
  tip.style.top = `${y}px`;
  // The point a little under the column's top, clear of the tip's corners.
  tip.style.setProperty('--point', `${within(top + corner - y, corner, height - corner)}px`);
}

// A chart card with a key that switches between the chart and its table.
function chartCard(title: string, chart: { plot: HTMLElement; table: HTMLElement }): HTMLElement {
  const body = h('div', { class: 'chart' }, chart.plot);
  const words = t();
  // Labelled in every chart (style.css keeps the label even in narrow cards), with the same icon.
  const table = h(
    'button',
    { class: 'key sm quiet table-key', type: 'button', 'aria-pressed': 'false' },
    icon('table'),
    h('span', { class: 'label' }, words.table),
  );
  table.title = words.tableHint;
  table.onclick = () => {
    const showing = table.getAttribute('aria-pressed') === 'true';
    table.setAttribute('aria-pressed', String(!showing));
    fill(body, showing ? chart.plot : chart.table);
  };
  return h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', null, title), h('div', { class: 'tools' }, table)),
    body,
  );
}

/** Listening statistics of the server shown. */
export function statsPage(): HTMLElement {
  let days = 30;
  const content = h('div', { class: 'page-body' });
  const range = h('div', { class: 'seg', role: 'group' });
  const title = h('h1');
  // Wrapped, the page under this one: a key with its name (the panel follows the link without reloading).
  const wrapped = h('a', { class: 'key', href: '/stats/wrapped', 'data-route': 'wrapped' });
  // The page's own main landmark (the player's is hidden while this one shows).
  const page = h(
    'main',
    { class: 'page' },
    h('div', { class: 'page-head stats-head' }, title, h('div', { class: 'page-tools' }, range, wrapped)),
    content,
  );

  const drawRange = () => {
    const words = t();
    title.textContent = words.stats;
    fill(wrapped, icon('gift'), h('span', { class: 'label' }, words.wrapped));
    // The row of choices named for screen readers, as the menu's are.
    range.setAttribute('aria-label', words.statsRange);
    fill(
      range,
      ...(
        [
          [7, words.days7],
          [30, words.days30],
          [90, words.days90],
          [365, words.days365],
        ] as const
      ).map(([value, label]) => {
        const button = h('button', { type: 'button', 'aria-pressed': String(value === days) }, label);
        button.onclick = () => {
          days = value;
          drawRange();
          void load();
        };
        return button;
      }),
    );
  };

  const draw = (stats: Stats) => {
    const words = t();
    // Per day, or per week over a year (365 bars would be hairlines). Counted back from today, so the newest bar is a
    // whole week and a short one, if any, is the oldest.
    const span = days >= 365 ? 7 : 1;
    const buckets: { first: string; last: string; plays: number; playedMs: number }[] = [];
    for (let end = stats.days.length; end > 0; end -= span) {
      const chunk = stats.days.slice(Math.max(0, end - span), end);
      buckets.unshift({
        first: chunk[0]?.day ?? '',
        last: chunk.at(-1)?.day ?? '',
        plays: chunk.reduce((sum, day) => sum + day.plays, 0),
        playedMs: chunk.reduce((sum, day) => sum + day.playedMs, 0),
      });
    }
    // The time listened and each bar's, rounded so that the bars' add up to the total as shown (each rounded on its
    // own, two days of 2.4 minutes showed 2 and 2 under a total of 5).
    const lengths = apportioned(buckets.map((bucket) => bucket.playedMs));
    const [hours, rest] = lengthParts(lengths.total, state.lang);
    const tiles = h(
      'div',
      { class: 'tiles' },
      ...(
        [
          [words.tilePlays, count(stats.plays), ''],
          [words.tileListened, hours, rest],
          [words.tileTracks, count(stats.tracks), ''],
          [words.tilePeople, count(stats.people), ''],
        ] as const
      ).map(([label, value, unit]) =>
        h(
          'div',
          { class: 'card tile' },
          h('div', { class: 'k' }, label),
          h('div', { class: 'v' }, value, unit ? h('small', null, unit) : null),
        ),
      ),
    );
    if (stats.plays === 0) {
      fill(
        content,
        tiles,
        h('div', { class: 'card' }, h('div', { class: 'empty' }, icon('chart-column'), words.statsEmpty)),
      );
      return;
    }
    // A bar's days as the panel writes days: a week as its span ("Nov 5 – 11"), a day alone ("Nov 12"); short in the
    // tooltip, with the year in the table and for screen readers (a year of weeks has two of each month and day).
    const when = (bucket: (typeof buckets)[number], year: boolean) =>
      span > 1 && bucket.first !== bucket.last
        ? dayRangeText(bucket.first, bucket.last, state.lang, year)
        : dayText(bucket.first, state.lang, year);
    const dayValues = buckets.map((bucket, index) => ({
      label: when(bucket, true),
      // When, and how long was listened then, in words ("Nov 12 · 11 min"); the bars' times add up to the total.
      tip: `${when(bucket, false)} · ${lengthText(lengths.parts[index] ?? lengths.total, state.lang)}`,
      value: bucket.plays,
    }));
    // Under the first, the middle and the last bar. A year of weeks crosses a new year, so its labels name the month
    // and its year ("Nov 2025"), which also read in order.
    const middle = Math.floor(buckets.length / 2);
    const tickOf = (index: number) => {
      const day = buckets[index]?.first ?? '';
      // Under the middle of the bar (a day is the bar itself).
      return { at: index + 0.5, label: span > 1 ? monthText(day, state.lang) : dayText(day, state.lang, false) };
    };
    const perDay = columns(
      dayValues,
      [tickOf(0), tickOf(middle), tickOf(buckets.length - 1)],
      [span > 1 ? words.weekColumn : words.dayColumn, words.playsColumn],
    );
    // Each hour as the span it is ("09:00 – 10:00"), in the tooltip, the table and for screen readers alike: one way
    // for an hour on every page (the table's "09:00" beside the tip's span was two).
    const hourValues = stats.hours.map((value, hour) => ({
      label: hourSpanText(hour, state.lang),
      tip: hourSpanText(hour, state.lang),
      value,
    }));
    // The hours at the edges between the bars, where each starts, as a clock's are read: 0, 6, 12, 18 and 24 at the
    // end of the day (23 under the last bar's middle read as a day that ends an hour early).
    const perHour = columns(
      hourValues,
      [0, 6, 12, 18, 24].map((hour) => ({ at: hour, label: String(hour) })),
      [words.hourColumn, words.playsColumn],
    );
    // Ranked lists with a meter each, longest first; the count beside the name with its unit (the people's are plays
    // of what they added, which add up to the plays), in text colours. Entries of the same count share a place, as on
    // Wrapped (two tracks of 9 plays were 5th and 6th).
    const topPlays = Math.max(1, ...stats.topTracks.map((entry) => entry.plays));
    const trackPlaces = ranks(stats.topTracks.map((entry) => entry.plays));
    const tracks = h(
      'ol',
      { class: 'ranks' },
      ...stats.topTracks.map((entry, index) =>
        h(
          'li',
          { class: 'rank' },
          h('span', { class: 'faint num' }, trackPlaces[index] ?? index + 1),
          h(
            'a',
            {
              href: entry.track.url,
              target: '_blank',
              rel: 'noopener noreferrer',
              style: 'text-decoration:none;min-width:0',
            },
            held(entry.track.title),
          ),
          h('span', { class: 'n' }, words.playsCount(entry.plays)),
          h(
            'span',
            { class: 'meter', 'aria-hidden': 'true' },
            h('i', { style: `width:${(entry.plays / topPlays) * 100}%` }),
          ),
        ),
      ),
    );
    const topPeople = Math.max(1, ...stats.topPeople.map((entry) => entry.plays));
    const peoplePlaces = ranks(stats.topPeople.map((entry) => entry.plays));
    const people = h(
      'ol',
      { class: 'ranks' },
      ...stats.topPeople.map((entry, index) =>
        h(
          'li',
          { class: 'rank' },
          h('span', { class: 'faint num' }, peoplePlaces[index] ?? index + 1),
          h(
            'span',
            { class: 'who' },
            // The host has no picture and no name: a person for a face, as on the account key (its word's letter,
            // "호", read as a name).
            face(entry.name ?? words.host, avatarUrl(entry.userId, entry.avatar), 'sm', entry.userId === null),
            entry.name ?? words.theHost,
          ),
          h('span', { class: 'n' }, words.playsCount(entry.plays)),
          h(
            'span',
            { class: 'meter', 'aria-hidden': 'true' },
            h('i', { style: `width:${(entry.plays / topPeople) * 100}%` }),
          ),
        ),
      ),
    );
    fill(
      content,
      tiles,
      h(
        'div',
        { class: 'charts' },
        chartCard(span > 1 ? words.perWeek : words.perDay, perDay),
        chartCard(words.perHour, perHour),
      ),
      h(
        'div',
        { class: 'charts' },
        h(
          'section',
          { class: 'card' },
          h('div', { class: 'card-head' }, h('h2', null, words.mostPlayed)),
          h('div', { class: 'chart' }, tracks),
        ),
        h(
          'section',
          { class: 'card' },
          h('div', { class: 'card-head' }, h('h2', null, words.picksPlayed)),
          h('div', { class: 'chart' }, people),
        ),
      ),
    );
  };

  // Each request is numbered: only the latest one draws (pressing "12 months" then "7 days" shows the 7 days).
  let asked = 0;
  const load = async () => {
    const guild = state.guild?.id;
    if (!guild) return;
    asked += 1;
    const mine = asked;
    try {
      const stats = await api.stats(guild, days);
      if (mine === asked) draw(stats);
    } catch (error) {
      if (mine === asked) problem(error);
    }
  };
  drawRange();
  void load();
  watch(['guild'], () => void load());
  watch(['lang'], () => {
    drawRange();
    void load();
  });
  return page;
}

/** The log, newest at the bottom, with filters; for the host. */
export function logsPage(): HTMLElement {
  let level = 'info';
  let records: LogRecord[] = [];
  const title = h('h1');
  const levels = h('div', { class: 'seg', role: 'group' });
  const component = h('input', { type: 'search', autocomplete: 'off' });
  const refresh = h('button', { class: 'key refresh-key', type: 'button' });
  const older = h('button', { class: 'key', type: 'button' });
  // A named region the keyboard can enter, so the records can be scrolled without a mouse.
  const list = h('div', { class: 'logs scroll', style: 'flex:1;min-height:0', role: 'region', tabindex: '0' });
  // The records fade out at an edge with more beyond it (the first one in sight was sliced through its letters).
  fadeEdges(list);
  // Older records go above the ones shown, so the key that brings them sits at the top of the list (its row is hidden
  // when there is nothing older).
  const olderHead = h('div', { class: 'card-head log-older', hidden: true }, older);
  const card = h('section', { class: 'card fill' }, olderHead, list);
  // The page's own main landmark (the player's is hidden while this one shows).
  const page = h(
    'main',
    { class: 'page', style: 'height:calc(100dvh - var(--bar-h) - var(--listen-h))' },
    h(
      'div',
      { class: 'page-head' },
      title,
      h(
        'div',
        { class: 'page-tools' },
        levels,
        h('label', { class: 'field log-filter' }, icon('search'), component),
        refresh,
      ),
    ),
    card,
  );

  const row = (record: LogRecord) => {
    // Colour for what needs a look, a warning or an error; the others' level is a word in the quiet ink, as the time
    // beside it (an "Info" chip on every row was colour that said nothing).
    const tone = { debug: null, info: null, warn: 'pause', error: 'bad' }[record.level];
    const words = t();
    // One record's level, in the singular and in the panel's words (the filter's keys use the plural).
    const levelName = {
      debug: words.recordDebug,
      info: words.recordInfo,
      warn: words.recordWarn,
      error: words.recordError,
    }[record.level];
    const fields = Object.entries(record.fields)
      .map(([key, value]) => `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
      .join(' ');
    return h(
      'div',
      { class: 'log' },
      // The moment as the panel writes moments, to the second.
      h('span', { class: 'faint num' }, logTime(record.time)),
      h('span', null, h('span', { class: tone ? `badge tone-${tone}` : 'badge plain' }, levelName)),
      h('span', { class: 'muted' }, record.component),
      h('span', null, record.msg, fields ? h('span', { class: 'fields' }, ` ${fields}`) : null),
    );
  };
  const drawList = () => {
    if (records.length === 0) fill(list, h('div', { class: 'empty' }, icon('scroll-text'), t().noLogs));
    else fill(list, ...records.map(row));
  };
  // Each request is numbered: only the latest one draws (typing in the filter sends one per pause, and an older,
  // slower answer must not replace the list for what is typed now).
  let asked = 0;
  const load = async (before?: string) => {
    asked += 1;
    const mine = asked;
    try {
      const page = await api.logs({
        level,
        component: component.value.trim(),
        limit: 200,
        ...(before ? { before } : {}),
      });
      if (mine !== asked) return;
      // Older records go on top; the ones being read stay where they were on the screen.
      const fromBottom = list.scrollHeight - list.scrollTop;
      records = before ? [...page, ...records] : page;
      // A page shorter than asked for was the last one: there is nothing older to bring.
      olderHead.hidden = page.length < 200 || records.length === 0;
      drawList();
      list.scrollTop = before ? list.scrollHeight - fromBottom : list.scrollHeight;
    } catch (error) {
      if (mine === asked) problem(error);
    }
  };
  const draw = () => {
    const words = t();
    title.textContent = words.logs;
    list.setAttribute('aria-label', words.logs);
    // The row of choices named for screen readers, as the menu's are.
    levels.setAttribute('aria-label', words.logLevel);
    fill(
      levels,
      ...(
        [
          ['debug', words.levelAll],
          ['info', words.levelInfo],
          ['warn', words.levelWarn],
          ['error', words.levelError],
        ] as const
      ).map(([value, label]) => {
        const button = h('button', { type: 'button', 'aria-pressed': String(value === level) }, label);
        button.onclick = () => {
          level = value;
          draw();
          void load();
        };
        return button;
      }),
    );
    component.placeholder = words.component;
    component.setAttribute('aria-label', words.component);
    // Its word beside its icon on every window: a key that does something says what (on a phone it stands on the
    // title's line, where it has the room).
    fill(refresh, icon('refresh-cw'), h('span', { class: 'label' }, words.refresh));
    fill(older, icon('history'), words.older);
  };
  // The filter follows the typing, a moment after the last key.
  let typing = 0;
  component.oninput = () => {
    window.clearTimeout(typing);
    typing = window.setTimeout(() => void load(), 300);
  };
  refresh.onclick = () => void load();
  older.onclick = () => void load(records[0]?.time);
  draw();
  void load();
  watch(['lang'], () => {
    draw();
    drawList();
  });
  return page;
}

/** The login page: Discord login when it is set up, and how to get a login link from the host. */
/**
 * The page shown while the panel cannot start yet: jukecord has just started and does not know its Discord servers
 * (it answers 503 for a few seconds), or it is not answering at all. The words say which; the panel asks again.
 */
export function waitingPage(status: Status | null, text: string): HTMLElement {
  return h(
    'main',
    { class: 'login' },
    h(
      'section',
      { class: 'card' },
      h(
        'div',
        { class: 'brand' },
        logoMark(40),
        h(
          'span',
          { class: 'wordmark' },
          h('b', null, 'jukecord'),
          status ? h('span', { class: 'version' }, `v${status.version}`) : null,
        ),
      ),
      // The page's level-one heading, for screen readers: the name the mark and the words beside it show.
      h('h1', { class: 'sr' }, 'jukecord'),
      h('div', { class: 'notice tone-load', role: 'status' }, icon('loader-circle', 'spin'), text),
    ),
  );
}

/**
 * The player's page with no Discord server to show: why (the bot connecting, not connected, or in no server), and for
 * the host the way on (the bot's settings, or its invitation). Every card said "Connecting" for ever instead.
 */
export function noServerPage(): HTMLElement {
  const title = h('h1', { class: 'sr' });
  const body = h('div', { class: 'empty' });
  const draw = () => {
    const words = t();
    title.textContent = words.player;
    const { status, me } = state;
    const owner = me?.kind === 'host';
    const trouble = status?.discordTrouble ?? null;
    // Connecting as it does after a start, until a login has failed.
    const connecting = !status?.discord && !trouble;
    const why = connecting
      ? words.connectingDiscord
      : !status?.discord
        ? // What is wrong with the token or the network is the host's to mend; others hear that the bot is away.
          owner && trouble
          ? troubleSentence(trouble, words)
          : words.botDown
        : me?.kind === 'user'
          ? words.youInNoServer
          : words.botInNoServer;
    const bot = me?.bot?.id ?? null;
    refill(
      body,
      `${state.lang}|${why}|${owner}|${bot}`,
      icon(connecting ? 'loader-circle' : 'bot', connecting ? 'spin' : ''),
      h('p', { role: 'status' }, held(wholeEnd(why))),
      !owner
        ? null
        : status?.discord && bot
          ? h(
              'a',
              { class: 'key primary', href: inviteAddress(bot), target: '_blank', rel: 'noopener noreferrer' },
              icon('external-link'),
              words.inviteTitle,
            )
          : h('a', { class: 'key', href: '/settings', 'data-route': 'settings' }, icon('settings'), words.settings),
    );
  };
  watch(['lang', 'status', 'me'], draw);
  draw();
  return h('main', { class: 'page no-server' }, title, h('section', { class: 'card' }, body));
}

/**
 * The login page: the mark and the name over one plate of the ways in that are set up here, each a key that says
 * what it does (through the host's identity provider, with Discord), then the directory account's form, then the
 * host's own way (a link from its machine). A refusal is one sentence at the top of the plate, in the panel's words;
 * the directory form says its own refusals inside it, over its key, without leaving the page (at the plate's top, a
 * wrong password was said over the SSO and Discord keys, far from the form it was about).
 */
export function loginPage(status: Status | null, methods: AuthMethods | null, error: string | null): HTMLElement {
  const words = t();
  const next = new URLSearchParams(location.search).get('next') ?? '/';
  // Out of a listening link (it ended, was revoked, or is full): a guest, who has no login of their own to ask for.
  const guest = error?.startsWith('listen-') ?? false;
  // What the page says went wrong, in one sentence: only the panel's own words for the codes it knows (the address's
  // text is anyone's to write, and the page must not say it in jukecord's name); another code says only that the
  // login did not go through. Hidden while there is nothing to say; the same line takes the form's refusals.
  const notice = h('div', { class: 'notice tone-bad', role: 'alert', hidden: error === null });
  // A try held back: the seconds jukecord put in the address with it, to say when to try again.
  const retry = retrySeconds(new URLSearchParams(location.search).get('retry'));
  const say = (code: string | null) => {
    notice.hidden = code === null;
    fill(notice, ...(code === null ? [] : [icon('circle-alert'), loginRefusal(words, code, retry)]));
  };
  // The ways in, the identity provider's first: the first of them is the main key, the brand's blue.
  const sso = methods?.sso ?? null;
  const discord = methods?.discord ?? status?.login.discord ?? false;
  const directory = methods?.directory ?? null;
  const keys = [
    sso
      ? h(
          'a',
          {
            class: 'key login-key',
            // Refused as one in none of the groups: another account, which the provider asks for then.
            href: `/auth/sso?next=${encodeURIComponent(next)}${error === 'no-group' ? '&another' : ''}`,
            dataset: { way: 'sso' },
          },
          icon('key-round'),
          sso.label ?? words.loginSso,
        )
      : null,
    discord
      ? h(
          'a',
          { class: 'key login-key', href: `/auth/login?next=${encodeURIComponent(next)}`, dataset: { way: 'discord' } },
          icon('log-in'),
          words.loginDiscord,
        )
      : null,
  ].filter((key): key is HTMLAnchorElement => key !== null);
  // The form's own refusal takes the place of the page's (one sentence at a time).
  const form = directory ? directoryForm(directory.label, next, () => say(null)) : null;
  const main = keys[0] ?? form?.querySelector<HTMLButtonElement>('button[type="submit"]');
  main?.classList.add('primary');
  // Said once the ways are known: a way in that is off, where the page offers no other, is told to come back once it is
  // (it was told to "log in another way" over the host's commands alone).
  say(error === 'way-off' && keys.length === 0 && !form ? 'way-off-only' : error);
  // The host's own way: a link from the machine jukecord runs on (`jukecord open`), by how it was installed; a guest
  // whose listening link ended asks whoever shared it for a new one (the host's commands are not theirs).
  // Under other ways in, the commands wait behind a quiet key (people with a way of their own need none of them, and
  // they took half the plate); alone, they are what the plate holds, in sight.
  const apart = keys.length > 0 || form !== null;
  const commands = h(
    'dl',
    { class: 'login-commands', id: 'login-commands', hidden: apart },
    h('dt', null, words.loginCompose),
    h('dd', null, h('code', null, './jukecord open')),
    h('dt', null, words.loginElsewhere),
    h('dd', null, h('code', null, 'jukecord link')),
    h('dt', null, words.loginSource),
    h('dd', null, h('code', null, 'node src/cli/main.ts link')),
  );
  const show = apart
    ? h(
        'button',
        {
          class: 'key sm quiet login-toggle',
          type: 'button',
          'aria-expanded': 'false',
          'aria-controls': 'login-commands',
        },
        icon('chevron-down', 'login-toggle-icon'),
        words.loginHostCommands,
      )
    : null;
  if (show)
    show.onclick = () => {
      commands.hidden = !commands.hidden;
      show.setAttribute('aria-expanded', String(!commands.hidden));
    };
  const own = guest
    ? h('p', { class: 'login-host' }, words.loginGuest)
    : h(
        'div',
        { class: 'login-host' },
        // The ask, and under it, from a line of its own, where the commands below are typed (behind their key, under
        // other ways in).
        h('p', null, words.loginHost, ...(show ? [] : [h('br'), words.loginHostWhere])),
        show,
        commands,
      );
  // The host's way under the others, apart from them by a line; alone, it is what the plate holds.
  if (apart) own.classList.add('apart');
  return h(
    'main',
    { class: 'login' },
    h(
      'div',
      { class: 'login-stage' },
      h(
        'div',
        { class: 'brand login-brand' },
        logoMark(48),
        h(
          'span',
          { class: 'wordmark' },
          h('b', null, 'jukecord'),
          status ? h('span', { class: 'version' }, `v${status.version}`) : null,
        ),
      ),
      h(
        'section',
        { class: 'card login-plate', 'aria-label': words.loginTitle },
        // The plate's title, in sight (it had none but for screen readers).
        h('h1', { class: 'login-title' }, words.loginHead),
        notice,
        keys.length > 0 ? h('div', { class: 'login-ways' }, ...keys) : null,
        // "or" between the keys and the form, when there are both.
        keys.length > 0 && form ? h('div', { class: 'login-or', role: 'separator' }, words.loginOr) : null,
        form,
        own,
      ),
    ),
  );
}

// The directory account's form: the name and the password, and the key that sends them. It stays on the page: a
// refusal is said in the form, over its key (the page's own line at the plate's top is cleared: `quiet`), the
// password is cleared and the cursor put where to type again; a login that goes through goes where the person wanted
// to go.
function directoryForm(label: string | null, next: string, quiet: () => void): HTMLFormElement {
  const words = t();
  // The form's refusal, in the panel's words for the answer's code, over the key that sent it.
  const notice = h('div', { class: 'notice tone-bad form-notice', role: 'alert', hidden: true });
  // A try held back says when the form may be sent again, by the answer's Retry-After.
  const say = (code: string, retry: number | null = null) => {
    quiet();
    notice.hidden = false;
    fill(notice, icon('circle-alert'), loginRefusal(words, code, retry));
  };
  const name = h('input', {
    id: 'login-user',
    name: 'username',
    type: 'text',
    autocomplete: 'username',
    autocapitalize: 'none',
    spellcheck: 'false',
    required: true,
    maxlength: '256',
  });
  const password = h('input', {
    id: 'login-password',
    name: 'password',
    type: 'password',
    autocomplete: 'current-password',
    required: true,
    maxlength: '1024',
  });
  const send = h(
    'button',
    { class: 'key login-key', type: 'submit', dataset: { way: 'directory' } },
    icon('log-in'),
    h('span', null, label ?? words.loginDirectory),
  );
  const form = h(
    'form',
    { class: 'login-form', method: 'post', action: '/auth/directory', novalidate: true },
    h('label', { class: 'login-label', for: 'login-user' }, words.loginUser),
    h('div', { class: 'field' }, icon('user'), name),
    h('label', { class: 'login-label', for: 'login-password' }, words.loginPassword),
    h('div', { class: 'field' }, icon('lock'), password),
    notice,
    send,
  );
  // A press while one is under way sends nothing more.
  let sending = false;
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (sending) return;
    // Both are needed: said here, before anything is sent (an empty password is never sent to a directory).
    if (name.value.trim() === '' || password.value === '') {
      say('invalid');
      (name.value.trim() === '' ? name : password).focus();
      return;
    }
    sending = true;
    send.setAttribute('aria-busy', 'true');
    // The key says it is working: its icon turns, its words stay (the key keeps its width and place).
    send.firstElementChild?.replaceWith(icon('loader-circle', 'spin'));
    try {
      location.assign(await directoryLogin(name.value, password.value, next));
    } catch (error) {
      say(
        error instanceof ApiError && error.code in words.loginErrors ? error.code : 'directory-down',
        error instanceof ApiError ? error.retryAfter : null,
      );
      // The password again, from the start; the name stays (a wrong name is typed over).
      password.value = '';
      password.focus();
      send.firstElementChild?.replaceWith(icon('log-in'));
      send.removeAttribute('aria-busy');
      sending = false;
    }
  };
  return form;
}
