/**
 * Wrapped: a server's year in music (or a month, or the last 12 months), a page under the statistics. The song of the
 * time on its record, the first track, the totals, the most played tracks and whose picks played most, and the
 * moments: the busiest day of the week and hour of the day (where they are habits), the longest day, the days with
 * music. "Save as picture" draws it into a PNG to share (picture.ts).
 *
 * The time is in the page's address (/stats/wrapped?period=2026-03), so a link (the Discord card's) opens that time;
 * choosing another puts it there too, and Back goes to the one before.
 */

import { busiestHour, busiestWeekday, hasSong, ranks } from '../../../src/core/facts.ts';
import { api, coverUrl, type Guild, type Wrapped } from '../api.ts';
import { avatarUrl, face, fill, guildIconUrl, h, held, icon, subLine } from '../dom.ts';
import { state, t, watch } from '../state.ts';
import { dayRangeText, dayText, hourSpanText, lengthParts, lengthText, momentText, withLongest } from '../time.ts';
import { goTo, menuDialog, problem, showDialog } from '../ui/layers.ts';
import { drawPicture, type PictureContent, type Shape } from './picture.ts';
import { album } from './player.ts';

/** A time's name inside a sentence, in the panel's language: "2026", "November 2026", "the last 12 months". */
export function timeName(period: Wrapped['period']): string {
  const words = t();
  if (period.kind === 'last-12-months') return words.wrappedTwelve;
  const [year = '', month] = period.key.split('-');
  return month ? words.wrappedMonth(year, Number(month)) : words.wrappedYear(year);
}

/**
 * A day of the time as the panel writes days ("Jun 24", "6월 24일"), without its year: the head over it gives the
 * time's days, and twelve months hold each date once (with it, "2026년 6월 26일" took two lines of a phone's tile).
 */
export function dayName(day: string): string {
  return dayText(day, state.lang, false);
}

/** A count as people read it: "1,806" ("1,806" in Korean too). */
export function count(value: number): string {
  return value.toLocaleString(state.lang === 'ko' ? 'ko-KR' : 'en-US');
}

/**
 * The time listened and the longest day's, as shown: rounded so that they agree (the longest day never more than the
 * total, and the days with music at the longest day's length reach the total at least).
 */
function lengths(wrapped: Wrapped) {
  return withLongest(wrapped.playedMs, wrapped.longestDay?.playedMs ?? 0, wrapped.days);
}

// The time asked for in the page's address, when there is one.
function periodInAddress(): string | undefined {
  const asked = new URLSearchParams(location.search).get('period');
  return asked && /^(\d{4}|\d{4}-\d{2}|last-12-months)$/.test(asked) ? asked : undefined;
}

// A small chart of counts (plays by day of the week, by hour), the busiest column (`most`) in full colour. It is a
// picture of the numbers, named whole for screen readers ("Plays by day of the week: Sunday 12, ..."); the busiest is
// said in words beside it.
function spark(values: readonly number[], labels: readonly string[], name: string, most: number): HTMLElement {
  const top = Math.max(1, ...values);
  return h(
    'div',
    {
      class: 'spark',
      role: 'img',
      'aria-label': `${name}: ${values.map((value, index) => `${labels[index]} ${value}`).join(', ')}`,
    },
    ...values.map((value, index) =>
      h('i', {
        class: index === most ? 'top' : value === 0 ? 'zero' : '',
        style: `height:${Math.max(4, (value / top) * 100)}%`,
      }),
    ),
  );
}

/** The page. */
export function wrappedPage(): HTMLElement {
  let period = periodInAddress();
  let shown: Wrapped | null = null;
  const title = h('h1');
  const range = h('span', { class: 'faint num wrapped-range' });
  // Back to the statistics: the page this one is under (a link the panel follows without reloading).
  const back = h('a', { class: 'key quiet back-key', href: '/stats', 'data-route': 'stats' });
  const periodKey = h('button', { class: 'key period-key', type: 'button', 'data-act': 'period' });
  const save = h('button', { class: 'key primary', type: 'button', 'data-act': 'picture' });
  const content = h('div', { class: 'page-body wrapped-body' });
  // The page's own main landmark (the player's is hidden while this one shows).
  const page = h(
    'main',
    { class: 'page wrapped' },
    h(
      'div',
      { class: 'page-head' },
      back,
      h('div', { class: 'wrapped-heading' }, title, range),
      h('div', { class: 'page-tools' }, periodKey, save),
    ),
    content,
  );

  // The head's words, which follow the language and the time shown.
  const drawHead = () => {
    const words = t();
    fill(back, icon('chevron-left'), h('span', { class: 'label' }, words.stats));
    back.title = words.stats;
    const time = shown ? timeName(shown.period) : '';
    title.textContent = shown ? words.wrappedTitle(time) : words.wrapped;
    // Its days, as the panel writes a span of days ("Nov 14, 2025 – Nov 13, 2026").
    range.textContent = shown ? dayRangeText(shown.period.from, shown.period.to, state.lang, true) : '';
    // The key says the time shown, and what it chooses (for screen readers, which hear its name).
    const label = shown
      ? `${time.charAt(0).toUpperCase()}${time.slice(1)}`
      : (period ?? String(new Date().getFullYear()));
    fill(periodKey, icon('calendar'), h('span', { class: 'label' }, label), icon('chevron-down'));
    periodKey.setAttribute('aria-label', `${words.wrappedPeriods}: ${label}`);
    periodKey.disabled = !shown;
    fill(save, icon('image-down'), h('span', { class: 'label' }, words.savePicture));
    save.title = words.savePicture;
    // A time with no plays has nothing to save: no key for it (a filled slab half a phone wide that did nothing). Off
    // while the time loads.
    save.hidden = shown !== null && shown.plays === 0;
    save.disabled = !shown;
  };

  const draw = (wrapped: Wrapped) => {
    const words = t();
    const time = timeName(wrapped.period);
    if (wrapped.plays === 0) {
      fill(content, h('div', { class: 'card' }, h('div', { class: 'empty' }, icon('gift'), words.statsEmpty)));
      return;
    }
    const { total, longest: longestLength } = lengths(wrapped);
    const [hours, rest] = lengthParts(total, state.lang);
    // The song of the time, on its record: the cover in its case with the record half out of it, as a row's album,
    // made big. Only a song that played more than once: among tracks played once each, none is the time's song.
    const song = hasSong(wrapped) ? wrapped.song : null;
    const songCard = song
      ? h(
          'section',
          { class: 'card wrapped-song', 'aria-labelledby': 'wrapped-song-h' },
          h('div', { class: 'card-head' }, h('h2', { id: 'wrapped-song-h' }, words.wrappedSong(time))),
          h(
            'div',
            { class: 'song' },
            record(wrapped),
            h(
              'div',
              { class: 'info' },
              h(
                'h3',
                { class: 'title' },
                h('a', { href: song.track.url, target: '_blank', rel: 'noopener noreferrer' }, held(song.track.title)),
              ),
              song.track.uploader ? h('div', { class: 'meta' }, song.track.uploader) : null,
              h('div', { class: 'facts' }, words.songFacts(song.days, song.plays)),
            ),
          ),
        )
      : null;
    // The first track of the time: what it began with, and when.
    const first = wrapped.firstTrack;
    const firstRow = first
      ? h(
          'ol',
          { class: 'list' },
          h(
            'li',
            { class: 'row', dataset: { id: `first-${first.track.id}` } },
            album(first.track),
            h(
              'div',
              { class: 'text' },
              // Two lines at most (style.css), the whole title its tooltip.
              h(
                'div',
                { class: 'name', title: first.track.title, 'data-clip': 'ok' },
                h(
                  'a',
                  { href: first.track.url, target: '_blank', rel: 'noopener noreferrer' },
                  held(first.track.title),
                ),
              ),
              // When and who, one line apart by a dot, as the page's other lines of facts and the picture write it
              // ("Dec 6, 04:30 · added by the host": with a gap alone the two ran on as one).
              subLine(h('span', null, `${firstWhen(first.playedAt, wrapped.period)} · ${firstBy(first)}`)),
            ),
          ),
        )
      : null;
    // Beside the song, a card under its own head, as the song's is. With no song, a tile among the totals beside it,
    // its name where theirs are (a card's head beside the totals' names stood 5 px off their line).
    const firstCard = firstRow
      ? songCard
        ? h(
            'section',
            { class: 'card wrapped-first', 'aria-labelledby': 'wrapped-first-h' },
            h('div', { class: 'card-head' }, h('h2', { id: 'wrapped-first-h' }, words.firstTrack)),
            firstRow,
          )
        : h(
            'section',
            { class: 'card tile wrapped-first', 'aria-labelledby': 'wrapped-first-h' },
            h('div', { class: 'k', id: 'wrapped-first-h' }, words.firstTrack),
            firstRow,
          )
      : null;
    // The totals, as the statistics show them.
    const tiles = h(
      'div',
      { class: 'tiles' },
      ...(
        [
          [words.tilePlays, count(wrapped.plays), ''],
          [words.tileListened, hours, rest],
          [words.tileTracks, count(wrapped.tracks), ''],
          [words.tilePeople, count(wrapped.people), ''],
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
    // The most played, each on its album, with its plays and its place (shared in a tie: two tracks played once each
    // are both first).
    const trackPlaces = ranks(wrapped.topTracks.map((entry) => entry.plays));
    const topTracks = h(
      'ol',
      { class: 'list wrapped-tracks' },
      ...wrapped.topTracks.map((entry, index) =>
        h(
          'li',
          { class: 'row', dataset: { id: `top-${entry.track.id}` } },
          h('span', { class: 'pos' }, trackPlaces[index] ?? index + 1),
          album(entry.track),
          h(
            'div',
            { class: 'text' },
            // Two lines at most (style.css), the whole title its tooltip.
            h(
              'div',
              { class: 'name', title: entry.track.title, 'data-clip': 'ok' },
              h('a', { href: entry.track.url, target: '_blank', rel: 'noopener noreferrer' }, held(entry.track.title)),
            ),
            entry.track.uploader ? subLine(h('span', null, entry.track.uploader)) : null,
          ),
          h('span', { class: 'n' }, words.playsCount(entry.plays)),
        ),
      ),
    );
    // Whose picks played most: faces and meters, as on the statistics, each with the plays of what they added.
    const most = Math.max(1, ...wrapped.topPeople.map((entry) => entry.plays));
    const peoplePlaces = ranks(wrapped.topPeople.map((entry) => entry.plays));
    const topPeople = h(
      'ol',
      { class: 'ranks' },
      ...wrapped.topPeople.map((entry, index) =>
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
          // Plays, with their unit: they add up to the time's plays, and a bare number read as tracks added.
          h('span', { class: 'n' }, words.playsCount(entry.plays)),
          h(
            'span',
            { class: 'meter', 'aria-hidden': 'true' },
            h('i', { style: `width:${(entry.plays / most) * 100}%` }),
          ),
        ),
      ),
    );
    // The moments: the busiest day of the week and hour of the day with their small charts (each only when it is a
    // habit, facts.ts), the longest day, and the days with music.
    const day = busiestWeekday(wrapped);
    const hour = busiestHour(wrapped);
    const longest = wrapped.longestDay;
    const moment = (label: string, value: string, sub: string | null, chart: HTMLElement | null) =>
      h(
        'div',
        { class: 'card tile moment' },
        h('div', { class: 'k' }, label),
        h('div', { class: 'v' }, value),
        sub ? h('div', { class: 'sub' }, sub) : null,
        chart,
      );
    const shownMoments = [
      day >= 0
        ? moment(
            words.busiestDay,
            words.weekdaysMany[day] ?? '',
            words.playsCount(wrapped.weekdays[day] ?? 0),
            spark(wrapped.weekdays, words.weekdays, words.byWeekday, day),
          )
        : null,
      hour >= 0
        ? moment(
            words.busiestHour,
            // The span it is, as the picture, the statistics' tip and the Discord card write an hour ("11:00" here
            // beside "11:00 – 12:00" in the picture).
            hourSpanText(hour, state.lang),
            words.playsCount(wrapped.hours[hour] ?? 0),
            spark(
              wrapped.hours,
              wrapped.hours.map((_, index) => hourSpanText(index, state.lang)),
              words.byHour,
              hour,
            ),
          )
        : null,
      longest
        ? moment(
            words.longestDay,
            dayName(longest.day),
            `${lengthText(longestLength, state.lang)} · ${words.playsCount(longest.plays)}`,
            null,
          )
        : null,
      // A count of days, bare as the other counts are (in Korean "2일" beside a date read as the second of a month).
      moment(words.tileDays, count(wrapped.days), null, null),
    ].filter((tile) => tile !== null);
    // In the page's grid of tiles, each as wide as a total's tile (style.css: a short row ends where its tiles do; two
    // days' moments stretched across a laptop's row were 696 px each).
    const moments = h('div', { class: 'tiles moments' }, ...shownMoments);
    fill(
      content,
      // The history reaches back only so far: said once, at the top.
      wrapped.keptFrom
        ? h(
            'p',
            { class: 'faint wrapped-kept' },
            words.keptFrom(dayText(wrapped.keptFrom, state.lang, true), count(10_000)),
          )
        : null,
      // The song of the time beside the first track, the totals under them. With no song (every track played once),
      // the totals take the song's place, two by two, and the first track keeps its column: alone across the row, its
      // card was 1,408 px wide on a laptop with its row in the first 360.
      ...(songCard
        ? [h('div', { class: 'wrapped-hero' }, songCard, firstCard), tiles]
        : [h('div', { class: 'wrapped-hero' }, tiles, firstCard)]),
      h(
        'div',
        { class: 'charts wrapped-tops' },
        h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, words.mostPlayed)), topTracks),
        h(
          'section',
          { class: 'card' },
          h('div', { class: 'card-head' }, h('h2', null, words.picksPlayed)),
          h('div', { class: 'chart' }, topPeople),
        ),
      ),
      moments,
    );
  };

  // Each request is numbered: only the latest one draws (choosing two times quickly shows the second).
  let asked = 0;
  const load = async () => {
    const guild = state.guild?.id;
    if (!guild) return;
    asked += 1;
    const mine = asked;
    try {
      const wrapped = await api.wrapped(guild, period);
      if (mine !== asked) return;
      shown = wrapped;
      drawHead();
      draw(wrapped);
    } catch (error) {
      if (mine === asked) problem(error);
    }
  };

  // The times there are, newest first: this year, the last 12 months, the other years, then each month with plays.
  periodKey.onclick = () => {
    if (!shown) return;
    const words = t();
    const thisYear = String(new Date().getFullYear());
    const choices: [string, string][] = [
      [thisYear, words.wrappedThisYear(words.wrappedYear(thisYear))],
      ['last-12-months', capital(words.wrappedTwelve)],
      ...shown.years
        .filter((year) => year !== thisYear)
        .map((year): [string, string] => [year, words.wrappedYear(year)]),
      ...shown.months.map((month): [string, string] => {
        const [year = '', number] = month.split('-');
        return [month, words.wrappedMonth(year, Number(number))];
      }),
    ];
    const list = h('div', { class: 'menu-list' });
    const dialog = menuDialog(words.wrappedPeriods, list);
    const current = shown.period.key;
    fill(
      list,
      ...choices.map(([key, label]) => {
        const button = h(
          'button',
          {
            class: 'choice',
            type: 'button',
            'aria-current': key === current ? 'true' : 'false',
            dataset: { period: key },
          },
          h('span', { class: 'grow' }, label),
          icon('check', 'check'),
        );
        button.onclick = () => {
          dialog.close();
          if (key === current) return;
          period = key;
          // The address says the time shown: a reload or a link opens it, and Back goes to the one before.
          goTo(`/stats/wrapped?period=${encodeURIComponent(key)}`);
          void load();
        };
        return button;
      }),
    );
  };
  save.onclick = () => {
    if (shown && shown.plays > 0) pictureDialog(shown);
  };

  drawHead();
  void load();
  watch(['guild'], () => void load());
  watch(['lang'], () => {
    drawHead();
    if (shown) draw(shown);
  });
  return page;
}

// "The last 12 months", as a choice of its own.
function capital(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

// When the first track played: its day and its time of day, in this browser's time zone, as the panel writes a moment
// ("Nov 22, 19:30"); with its year when the time spans two.
function firstWhen(at: number, period: Wrapped['period']): string {
  return momentText(at, state.lang, { year: period.kind === 'last-12-months' });
}

// Who added the first track: a person, the host, or autoplay (which played it when the queue ran out).
function firstBy(first: NonNullable<Wrapped['firstTrack']>): string {
  const words = t();
  if (first.addedBy === 'autoplay') return words.byAutoplay;
  return first.addedBy ? words.addedBy(first.addedByName ?? first.addedBy) : words.byHost;
}

// The song of the time on its record: its album made big (the cover in its case, the record half out of it with the
// cover on its label). No light of its own behind it: the cover's light is the panel's sign of the track playing now.
function record(wrapped: Wrapped): HTMLElement {
  const song = wrapped.song;
  return h('div', { class: 'record', 'aria-hidden': 'true' }, song ? album(song.track) : null);
}

// The picture to share: its shape (a story or a square), drawn here, and saved (or shared, where the system can).
function pictureDialog(wrapped: Wrapped): void {
  const words = t();
  const guild = state.guild;
  if (!guild) return;
  let shape: Shape = 'story';
  let blob: Blob | null = null;
  let address: string | null = null;
  const shapes = h('div', { class: 'seg', role: 'group', 'aria-label': words.pictureShape });
  // The picture is shown as it was drawn, the canvas itself (the page's rules allow no blob: pictures), named for
  // screen readers as a picture.
  const frame = h('div', { class: 'picture-frame' });
  const status = h('p', { class: 'picture-status', role: 'status' });
  const save = h('button', { class: 'key primary', type: 'button', 'data-act': 'save-picture' });
  fill(save, icon('image-down'), words.save);
  // Sharing a file is offered where the system can take one (phones, mostly): the picture goes to its share sheet.
  const probe = typeof File === 'function' ? new File([new Uint8Array(1)], 'x.png', { type: 'image/png' }) : null;
  const canShare = Boolean(probe && navigator.canShare?.({ files: [probe] }));
  const share = canShare ? h('button', { class: 'key', type: 'button', 'data-act': 'share-picture' }) : null;
  if (share) fill(share, icon('share-2'), words.share);
  const dialog = showDialog(words.savePicture, h('div', { class: 'picture' }, shapes, frame, status), [
    ...(share ? [share] : []),
    save,
  ]);
  const name = () => `jukecord-${wrapped.period.key}-${shape}.png`;
  // Draws the picture in the shape chosen; a newer drawing replaces an older one still under way.
  let drawing = 0;
  const draw = async () => {
    drawing += 1;
    const mine = drawing;
    save.disabled = true;
    if (share) share.disabled = true;
    fill(frame);
    status.hidden = false;
    fill(status, icon('loader-circle', 'spin'), words.drawing);
    try {
      const canvas = await drawPicture(pictureContent(wrapped, guild), shape);
      const made = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (mine !== drawing) return;
      if (!made) throw new Error('no picture');
      blob = made;
      if (address) URL.revokeObjectURL(address);
      address = URL.createObjectURL(made);
      canvas.className = `picture-preview ${shape}`;
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', words.pictureAlt(words.wrappedTitle(timeName(wrapped.period)), guild.name));
      fill(frame, canvas);
      status.hidden = true;
      save.disabled = false;
      if (share) share.disabled = false;
    } catch {
      if (mine === drawing) fill(status, icon('circle-alert'), words.notDrawn);
    }
  };
  for (const [value, label] of [
    ['story', words.story],
    ['square', words.square],
  ] as const) {
    const button = h('button', { type: 'button', 'aria-pressed': String(value === shape) }, label);
    button.onclick = () => {
      if (shape === value) return;
      shape = value;
      for (const other of shapes.children) other.setAttribute('aria-pressed', String(other === button));
      void draw();
    };
    shapes.append(button);
  }
  save.onclick = () => {
    if (!address) return;
    // A link to the drawn picture, pressed: the browser saves it under its name.
    const link = h('a', { href: address, download: name() });
    document.body.append(link);
    link.click();
    link.remove();
  };
  if (share) {
    share.onclick = () => {
      if (!blob) return;
      const file = new File([blob], name(), { type: 'image/png' });
      // Closed without sharing is the person's choice, not a problem to report.
      navigator.share({ files: [file], title: words.wrappedTitle(timeName(wrapped.period)) }).catch(() => {});
    };
  }
  // The drawn picture is let go with the dialog.
  void dialog.done.then(() => {
    drawing += 1;
    if (address) URL.revokeObjectURL(address);
  });
  void draw();
}

// What the picture says, in the panel's language: the server, the time, the song, the totals, the most played, the
// moments and whose picks played most.
function pictureContent(wrapped: Wrapped, guild: Guild): PictureContent {
  const words = t();
  const time = timeName(wrapped.period);
  const [year = '', month] = wrapped.period.key.split('-');
  // The time, big: the year, the month's name, or the last 12 months by the name the title gives them, so the story's
  // two lines say what the square's one line and the page's title say (the story said "12 months", the square "The
  // last 12 months"); the words beside it name the rest.
  const big = wrapped.period.kind === 'last-12-months' ? capital(time) : month ? words.monthName(Number(month)) : year;
  const sub = words.inMusic(wrapped.period.kind === 'month' ? year : null);
  // The figures as the page shows them: the lengths agreeing, the moments only where they are habits, the song only
  // when it played more than once.
  const { total, longest } = lengths(wrapped);
  const [hours, rest] = lengthParts(total, state.lang);
  const day = busiestWeekday(wrapped);
  const hour = busiestHour(wrapped);
  const song = hasSong(wrapped) ? wrapped.song : null;
  const first = wrapped.firstTrack;
  // The places as the page numbers them: shared in a tie.
  const trackPlaces = ranks(wrapped.topTracks.map((entry) => entry.plays));
  const peoplePlaces = ranks(wrapped.topPeople.map((entry) => entry.plays));
  return {
    lang: state.lang,
    server: { name: guild.name, icon: guildIconUrl(guild.id, guild.icon, 128) },
    big,
    sub,
    title: words.wrappedTitle(time),
    range: dayRangeText(wrapped.period.from, wrapped.period.to, state.lang, true),
    // The song of the time on its record; with no song (every track played once), the time's first track in its
    // place, as the page has it: its cover lights the picture as the song's would.
    song: song
      ? {
          label: words.wrappedSong(time),
          title: song.track.title,
          artist: song.track.uploader,
          facts: words.songFacts(song.days, song.plays),
          factsApart: words.songFactsApart(song.days, song.plays),
          cover: coverUrl(guild.id, song.track),
        }
      : first
        ? {
            label: words.firstTrack,
            title: first.track.title,
            artist: first.track.uploader,
            facts: `${firstWhen(first.playedAt, wrapped.period)} · ${firstBy(first)}`,
            factsApart: [firstWhen(first.playedAt, wrapped.period), firstBy(first)],
            cover: coverUrl(guild.id, first.track),
          }
        : null,
    // The page's four totals, the same four (its fourth was the days with music, where the page shows the people who
    // added: two pictures of one time disagreed).
    numbers: [
      { label: words.tilePlays, value: count(wrapped.plays), unit: '' },
      { label: words.tileListened, value: hours, unit: rest },
      { label: words.tileTracks, value: count(wrapped.tracks), unit: '' },
      { label: words.tilePeople, value: count(wrapped.people), unit: '' },
    ],
    tracksLabel: words.mostPlayed,
    // Each with its unit and its place, as on the page.
    tracks: wrapped.topTracks.map((entry, index) => ({
      title: entry.track.title,
      plays: words.playsCount(entry.plays),
      rank: trackPlaces[index] ?? index + 1,
      cover: coverUrl(guild.id, entry.track),
    })),
    momentsLabel: words.momentsLabel,
    // Each on one line in the card of moments, and as the page's tile says it for a moment alone: its fact, and its
    // plays (the longest day's length first) under it.
    moments: [
      ...(day >= 0
        ? [
            {
              label: words.busiestDay,
              value: words.weekdaysMany[day] ?? '',
              main: words.weekdaysMany[day] ?? '',
              sub: words.playsCount(wrapped.weekdays[day] ?? 0),
            },
          ]
        : []),
      ...(hour >= 0
        ? [
            {
              label: words.busiestHour,
              value: hourSpanText(hour, state.lang),
              main: hourSpanText(hour, state.lang),
              sub: words.playsCount(wrapped.hours[hour] ?? 0),
            },
          ]
        : []),
      ...(wrapped.longestDay
        ? [
            {
              label: words.longestDay,
              // Without its year, as the page has it: the days at the foot give it, and twelve months hold each
              // date once.
              value: `${dayName(wrapped.longestDay.day)} · ${lengthText(longest, state.lang)}`,
              main: dayName(wrapped.longestDay.day),
              sub: `${lengthText(longest, state.lang)} · ${words.playsCount(wrapped.longestDay.plays)}`,
            },
          ]
        : []),
    ],
    peopleLabel: words.picksPlayed,
    people: wrapped.topPeople.slice(0, 3).map((entry, index) => ({
      // The host has no picture and no Discord name: "Host" in the panel's words, a person for a face.
      name: entry.name ?? words.theHost,
      picture: avatarUrl(entry.userId, entry.avatar, 128),
      plays: words.playsCount(entry.plays),
      rank: peoplePlaces[index] ?? index + 1,
      role: entry.userId === null,
    })),
  };
}
