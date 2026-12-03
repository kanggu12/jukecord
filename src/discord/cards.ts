/**
 * What the bot writes back: short cards in the person's own language (Korean or English, from Discord's locale).
 *
 * One card per answer, with only what the action changed or showed. The colour on the left edge carries the state
 * (playing, paused, added, a problem), the one place colour means something in Discord's layout.
 */
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, escapeMarkdown } from 'discord.js';
import type { AddResult, SettingsView, StatsView, WrappedView } from '../app/actions.ts';
import { busiestHour, busiestWeekday, hasSong, hourSpan, ranks } from '../core/facts.ts';
import { type Length, withLongest } from '../core/lengths.ts';
import type { PlayerSnapshot } from '../core/player.ts';
import { sayNotice } from '../core/say.ts';
import type { Sound } from '../core/sound.ts';
import {
  AUTOPLAY,
  discordUserId,
  type HistoryEntry,
  type LikedTrack,
  type Playlist,
  type QueueItem,
} from '../core/types.ts';
import type { LyricsAnswer } from '../media/lyrics.ts';
import type { ListenLinkRow } from '../store/store.ts';
import { formatDuration } from '../util/time.ts';

/** The two languages the bot answers in; anything else gets English. */
export type Lang = 'en' | 'ko';

/** Picks the reply language from the locale Discord reports for the person ("ko", "en-US", ...). */
export function langOf(locale: string | null | undefined): Lang {
  return locale?.toLowerCase().startsWith('ko') ? 'ko' : 'en';
}

// State colours, matched to the panel's: playing green, paused amber, added blue, problem red, neutral grey.
const COLOUR = { playing: 0x2fa66a, paused: 0xd49a2a, added: 0x3d7be0, problem: 0xd0473f, neutral: 0x6b7078 } as const;

// The texts, side by side so a missing translation shows up in review.
const TEXT = {
  added: {
    en: (n: number) => (n === 1 ? 'Added' : `Added ${n} tracks`),
    ko: (n: number) => (n === 1 ? '추가함' : `${n}곡 추가함`),
  },
  playingNow: { en: 'Playing now', ko: '지금 재생' },
  paused: { en: 'Paused', ko: '일시정지' },
  loading: { en: 'Getting it ready', ko: '준비 중' },
  // A fetch waiting for its place among every server's downloads (not a person's turn: that is Take turns).
  waiting: { en: 'Waiting to download', ko: '다운로드 대기 중' },
  nothing: { en: 'Nothing is playing', ko: '재생 중인 곡 없음' },
  queue: { en: 'Queue', ko: '대기열' },
  empty: { en: 'The queue is empty', ko: '대기열이 비어 있음' },
  history: { en: 'Recently played', ko: '최근에 들은 곡' },
  noHistory: { en: 'Nothing has been played yet', ko: '아직 들은 곡 없음' },
  playlists: { en: 'Playlists', ko: '플레이리스트' },
  noPlaylists: { en: 'No saved playlists', ko: '저장한 플레이리스트 없음' },
  addedBy: { en: 'added by', ko: '추가한 사람' },
  page: { en: 'page', ko: '페이지' },
  total: { en: 'total', ko: '총' },
  pause: { en: 'Pause', ko: '일시정지' },
  resume: { en: 'Resume', ko: '이어서 재생' },
  skip: { en: 'Skip', ko: '건너뛰기' },
  panel: { en: 'Open the panel', ko: '패널 열기' },
  repeatTrack: { en: 'Repeating this track', ko: '지금 곡 반복' },
  repeatQueue: { en: 'Repeating the queue', ko: '대기열 반복' },
  statsTitle: {
    en: (days: number) => (days === 1 ? 'The last day' : `The last ${days} days`),
    ko: (days: number) => `최근 ${days}일`,
  },
  plays: { en: 'plays', ko: '재생' },
  listened: { en: 'listened', ko: '들은 시간' },
  distinct: { en: 'tracks', ko: '곡' },
  topTracks: { en: 'Most played', ko: '많이 들은 곡' },
  // Whose tracks were played most (the counts are plays of what each one added, not tracks added), as the panel says.
  topPeople: { en: 'Whose picks played most', ko: '선곡이 많이 재생된 사람' },
  nobody: { en: 'the host', ko: '호스트' },
  // Someone who logged in through the host's identity provider or directory: no Discord user to mention (the panel
  // names them).
  member: { en: 'a member', ko: '멤버' },
  noStats: { en: 'Nothing was played in this period', ko: '이 기간에 들은 곡 없음' },
  djRole: { en: 'DJ role', ko: 'DJ 역할' },
  everyone: { en: 'Everyone in the server may change the music', ko: '서버의 누구나 음악을 바꿀 수 있음' },
  onlyRole: { en: 'Only members with this role may change the music', ko: '이 역할이 있는 사람만 음악을 바꿀 수 있음' },
  alerts: { en: 'Alerts channel', ko: '알림 채널' },
  alertsHere: { en: 'jukecord tells this server about trouble here', ko: 'jukecord가 이 서버의 문제를 여기에 알림' },
  noAlerts: { en: 'jukecord does not tell this server about trouble', ko: 'jukecord가 이 서버에 문제를 알리지 않음' },
  lyrics: { en: 'Lyrics', ko: '가사' },
  noLyrics: { en: 'No lyrics found for this track', ko: '이 곡의 가사를 찾지 못함' },
  instrumental: { en: 'Instrumental: no words', ko: '연주곡: 가사 없음' },
  lyricsFrom: { en: 'Lyrics from LRCLIB', ko: '가사 출처: LRCLIB' },
  // The panel's words: 정지 for the player's stop, 정지됨 for the state.
  stopsAfter: { en: 'Stops after this track', ko: '이 곡이 끝나면 정지됨' },
  listenLink: { en: 'A link to listen along', ko: '같이 듣는 링크' },
  listenLinkHint: {
    en: 'Anyone with it listens along in a browser without a Discord account and changes nothing. It is shown once.',
    ko: '이 링크가 있으면 디스코드 계정 없이 브라우저에서 같이 듣고, 아무것도 바꿀 수 없음. 이번 한 번만 보임.',
  },
  worksUntil: {
    en: (time: string, guests: number) =>
      `Works until ${time}, for up to ${guests} ${guests === 1 ? 'guest' : 'guests'}`,
    ko: (time: string, guests: number) => `${time}까지 손님 ${guests}명까지 들을 수 있음`,
  },
  listenLinks: { en: 'Listening links', ko: '듣기 링크' },
  noListenLinks: { en: 'No listening links', ko: '듣기 링크 없음' },
  until: { en: 'until', ko: '만료' },
  guests: { en: 'guests', ko: '손님' },
  on: { en: 'on', ko: '켬' },
  off: { en: 'off', ko: '끔' },
  voteSkip: { en: 'Vote to skip', ko: '건너뛰기 투표' },
  takeTurns: { en: 'Take turns', ko: '번갈아 재생' },
  personLimit: { en: 'Tracks per person', ko: '한 사람당 곡 수' },
  noLimit: { en: 'no limit', ko: '제한 없음' },
  stay: { en: 'Stay in voice', ko: '음성 채널에 머물기' },
  volume: { en: 'Voice volume', ko: '음성 채널 음량' },
  // The panel's words: the sound, and the plain one is the track as it is ("off" read as the sound being off; Korean
  // 원음, where 효과 없음 read as a lack).
  sound: { en: 'Sound', ko: '음향' },
  presets: {
    en: { off: 'original', bass: 'more bass', voices: 'clearer voices', bright: 'brighter', night: 'night mode' },
    ko: { off: '원음', bass: '저음 강조', voices: '목소리 또렷하게', bright: '밝게', night: '밤 모드' },
  },
  // The Skip button while a vote is under way: what the count is of, as a count ("1/2표" read as a half).
  skipVotes: {
    en: (votes: number, needed: number) => `Skip (votes ${votes}/${needed})`,
    ko: (votes: number, needed: number) => `건너뛰기 (투표 ${votes}/${needed})`,
  },
  // Told to the person whose press of Skip was a vote, alone: the card is everyone's and cannot say whose vote it was.
  voted: {
    en: (votes: number, needed: number) => `Voted to skip: ${votes} of ${needed}`,
    ko: (votes: number, needed: number) => `건너뛰기 투표 완료: ${needed}표 중 ${votes}표`,
  },
  votesLine: {
    en: (votes: number, needed: number) => `Votes to skip: ${votes} of ${needed}`,
    ko: (votes: number, needed: number) => `건너뛰기 투표: ${needed}표 중 ${votes}표`,
  },
  likes: { en: 'Liked', ko: '좋아요 한 곡' },
  noLikes: { en: 'No liked tracks yet', ko: '아직 좋아요 한 곡 없음' },
  autoplay: { en: 'Autoplay', ko: '자동 재생' },
  autoplayHistory: { en: 'Autoplay: past plays', ko: '자동 재생: 들은 곡' },
  autoplayRelated: { en: 'Autoplay: related to the last track', ko: '자동 재생: 마지막 곡과 비슷한 곡' },
} as const;

/**
 * Words of someone's own (a title, a name, a lyric) as they are written: Discord's marks in them show, where "f**k this
 * s**t" lost its stars and turned bold, and a lyric's "# chorus" was a heading.
 */
export function plain(text: string): string {
  return escapeMarkdown(text, { heading: true, bulletedList: true, numberedList: true, maskedLink: true });
}

// A text cut to a length, an ellipsis saying so, never inside a character of two halves (an emoji ended in "\ufffd").
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max - 1;
  if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? '')) end -= 1;
  return `${text.slice(0, end).trimEnd()}…`;
}

/** A short confirmation ("Done", "Removed 3 duplicates") in the person's language. */
export function note(lang: Lang, en: string, ko: string): EmbedBuilder {
  return new EmbedBuilder().setColor(COLOUR.neutral).setDescription(lang === 'ko' ? ko : en);
}

/** A problem, shown only to the person who asked. */
export function problem(message: string): EmbedBuilder {
  return new EmbedBuilder().setColor(COLOUR.problem).setDescription(message);
}

/** That a press of Skip was the presser's vote, and how the vote stands, for them alone. */
export function votedNote(votes: number, needed: number, lang: Lang): EmbedBuilder {
  return note(lang, TEXT.voted.en(votes, needed), TEXT.voted.ko(votes, needed));
}

// The most text a card holds: Discord refuses an embed whose description is longer, and the whole answer with it.
const CARD_TEXT_MAX = 4096;

// The longest title a line shows: YouTube's own limit. A title read from a file or a page may be three times that.
const TITLE_MAX = 100;

// The longest address a line links: ten lines with addresses this long still fit in a card. A longer one (a signed
// link to a file runs to a thousand characters) leaves the title as plain text, so the page shows every track.
const LINK_MAX = 200;

// A person as a card says them: a Discord user mentioned (Discord shows their name in the reader's server), a member
// of the host's identity provider as a member, nobody (the host) as the host.
function person(id: string | null, lang: Lang): string {
  if (id === null) return TEXT.nobody[lang];
  return discordUserId(id) ? `<@${id}>` : TEXT.member[lang];
}

// "Title" linked to its page, with length and who added it.
function line(title: string, url: string, durationMs: number | null, addedBy: string | null, lang: Lang): string {
  const length = durationMs === null ? '' : ` · ${formatDuration(durationMs)}`;
  // Autoplay is named; a person is mentioned (Discord shows their name in the reader's server).
  const who =
    addedBy === AUTOPLAY
      ? ` · ${TEXT.addedBy[lang]} ${TEXT.autoplay[lang]}`
      : addedBy
        ? ` · ${TEXT.addedBy[lang]} ${person(addedBy, lang)}`
        : '';
  // A title past the limit is cut short, and the ellipsis says so.
  const shortened = cut(title, TITLE_MAX);
  // Square brackets in titles would break Discord's link syntax; its other marks (bold, strikethrough, spoilers) show
  // as written, not as formatting the title never had.
  const text = escapeMarkdown(shortened.replace(/[[\]]/g, ''));
  return `${url.length <= LINK_MAX ? `[${text}](${url})` : text}${length}${who}`;
}

// Lines in one card's text: as many as fit, then how many more there are ("+12 more", "+12개 더").
function fit(lines: readonly string[], lang: Lang, max = CARD_TEXT_MAX): string {
  let text = '';
  for (const [index, next] of lines.entries()) {
    const joined = text ? `${text}\n${next}` : next;
    // Room is left for the count of the lines that do not fit (it is short: "+9999 more").
    const rest = lines.length - index - 1;
    if (joined.length > (rest > 0 ? max - 16 : max)) {
      const more = lines.length - index;
      const count = lang === 'ko' ? `+${more}개 더` : `+${more} more`;
      return text ? `${text}\n${count}` : count;
    }
    text = joined;
  }
  return text;
}

/**
 * What was added, and where it landed in the queue. A first track that plays at once (nothing was playing, or /play) is
 * said to be playing, with no place: it is in no queue, and the others stand one place nearer the front.
 */
export function addedCard(result: AddResult, lang: Lang): EmbedBuilder {
  const items = result.items;
  const first = items[0];
  const started = result.started;
  const embed = new EmbedBuilder()
    .setColor(COLOUR.added)
    .setTitle(started && items.length === 1 ? TEXT.playingNow[lang] : TEXT.added[lang](items.length));
  if (items.length === 1 && first) {
    const shown = line(first.track.title, first.track.url, first.track.durationMs, first.addedBy, lang);
    embed.setDescription(started ? shown : `${first.position + 1}. ${shown}`);
    if (first.track.thumbnail) embed.setThumbnail(first.track.thumbnail);
  } else {
    // A playlist: the first five, then how many more; the one playing first, the rest by their places now (the answer
    // gives them as they are after the start, which took the first off the queue).
    const shown = items.slice(0, 5).map((item, index) => {
      const text = line(item.track.title, item.track.url, item.track.durationMs, null, lang);
      if (started && index === 0) return `${TEXT.playingNow[lang]}: ${text}`;
      return `${item.position + 1}. ${text}`;
    });
    if (items.length > 5) shown.push(lang === 'ko' ? `+${items.length - 5}개 더` : `+${items.length - 5} more`);
    embed.setDescription(shown.join('\n'));
  }
  // What was left out, and why, so a short count is not a mystery.
  const left: string[] = [];
  if (result.skippedTooLong > 0)
    left.push(
      lang === 'ko'
        ? `너무 긴 곡 ${result.skippedTooLong}곡은 추가하지 않음`
        : `${result.skippedTooLong} too long, left out`,
    );
  if (result.skippedFull > 0)
    left.push(
      lang === 'ko'
        ? `대기열이 차서 ${result.skippedFull}곡은 추가하지 못함`
        : `${result.skippedFull} did not fit, the queue is full`,
    );
  if (result.skippedLimit > 0)
    left.push(
      lang === 'ko'
        ? `한 사람당 곡 수 제한으로 ${result.skippedLimit}곡 추가하지 못함`
        : `${result.skippedLimit} did not fit, the limit per person`,
    );
  if (result.skippedNotFound > 0)
    left.push(
      lang === 'ko'
        ? `YouTube에서 못 찾은 ${result.skippedNotFound}곡 뺌`
        : `${result.skippedNotFound} not found on YouTube, left out`,
    );
  if (left.length > 0) embed.setFooter({ text: left.join(' · ') });
  return embed;
}

// A text progress bar for the card: 20 cells, the played part filled. With no length known (a file from a site that
// does not say), where it is alone while it plays, and nothing while it gets ready (an empty line stood there).
function bar(position: number, duration: number | null, loading: boolean): string {
  if (!duration) return loading ? '' : formatDuration(position);
  const cells = 20;
  const filled = Math.min(cells, Math.round((position / duration) * cells));
  return `\`${'━'.repeat(filled)}${'─'.repeat(cells - filled)}\` ${formatDuration(position)} / ${formatDuration(duration)}`;
}

/**
 * The current track with a progress bar, and buttons to pause or skip. With a vote to skip it under way, the Skip
 * button and the line under the bar say how the vote stands.
 */
export function nowCard(
  snapshot: PlayerSnapshot,
  lang: Lang,
  panelUrl: string | null,
  votes: { readonly votes: number; readonly needed: number } | null = null,
) {
  // What the player did by itself (a track taken out of the loop), in the card's language, on a line of its own.
  const notice = snapshot.notice ? `\n${sayNotice(snapshot.notice, lang)}` : '';
  if (!snapshot.track) {
    return {
      embeds: [new EmbedBuilder().setColor(COLOUR.neutral).setDescription(`${TEXT.nothing[lang]}${notice}`)],
      components: [],
    };
  }
  const state =
    snapshot.status === 'playing'
      ? TEXT.playingNow[lang]
      : snapshot.status === 'paused'
        ? TEXT.paused[lang]
        : snapshot.waiting
          ? TEXT.waiting[lang]
          : TEXT.loading[lang];
  const colour =
    snapshot.status === 'playing' ? COLOUR.playing : snapshot.status === 'paused' ? COLOUR.paused : COLOUR.neutral;
  // How far it is, or where it is alone (see bar).
  const progress = bar(snapshot.positionMs, snapshot.durationMs, snapshot.status === 'loading');
  const embed = new EmbedBuilder()
    .setColor(colour)
    .setAuthor({ name: state })
    .setDescription(
      // The bar on a line of its own under the title, when there is one to draw.
      `${line(snapshot.track.title, snapshot.track.url, null, snapshot.addedBy, lang)}${progress ? `\n${progress}` : ''}${notice}`,
    );
  if (snapshot.track.thumbnail) embed.setThumbnail(snapshot.track.thumbnail);
  // The repeat mode, when one is on, autoplay, when on, a stop asked for after this track, and a vote to skip under
  // way, under the bar.
  const footer: string[] = [];
  if (snapshot.repeat !== 'off')
    footer.push(snapshot.repeat === 'track' ? TEXT.repeatTrack[lang] : TEXT.repeatQueue[lang]);
  if (snapshot.autoplay === 'history') footer.push(TEXT.autoplayHistory[lang]);
  else if (snapshot.autoplay === 'related') footer.push(TEXT.autoplayRelated[lang]);
  if (snapshot.stopAfter) footer.push(TEXT.stopsAfter[lang]);
  if (votes) footer.push(TEXT.votesLine[lang](votes.votes, votes.needed));
  if (footer.length > 0) embed.setFooter({ text: footer.join(' · ') });
  // The card's language travels in the buttons, so a press redraws the card in the language it was made in, not the
  // presser's (a card in the channel is everyone's).
  const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`jukecord:${snapshot.status === 'paused' ? 'resume' : 'pause'}:${lang}`)
      .setLabel(snapshot.status === 'paused' ? TEXT.resume[lang] : TEXT.pause[lang])
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      // The track the card shows rides along: a press after it has gone skips nothing more (see Actions.skip).
      .setCustomId(`jukecord:skip:${lang}:${snapshot.track.id}`)
      .setLabel(votes ? TEXT.skipVotes[lang](votes.votes, votes.needed) : TEXT.skip[lang])
      .setStyle(ButtonStyle.Secondary),
  );
  // The panel link only when there is an address people can reach.
  if (panelUrl)
    buttons.addComponents(new ButtonBuilder().setLabel(TEXT.panel[lang]).setStyle(ButtonStyle.Link).setURL(panelUrl));
  return { embeds: [embed], components: [buttons] };
}

// A page asked for past the end of a card's list shows the last one, and this line says so first, the same on every
// paged card (shown without a word, the last page read as the one asked for). `whole` names the list with its verb.
function pastEnd(page: number, pages: number, lang: Lang, whole: { en: string; ko: string }): string {
  if (page <= pages) return '';
  return lang === 'ko'
    ? `${page}페이지는 없음: ${whole.ko} ${pages}페이지까지 있음\n`
    : `There is no page ${page}: ${whole.en} ${pages === 1 ? '1 page' : `${pages} pages`}\n`;
}

/** One page of the queue (10 per page) with the total length. */
export function queueCard(items: readonly QueueItem[], page: number, lang: Lang): EmbedBuilder {
  if (items.length === 0) return new EmbedBuilder().setColor(COLOUR.neutral).setDescription(TEXT.empty[lang]);
  const pages = Math.max(1, Math.ceil(items.length / 10));
  const current = Math.min(Math.max(1, page), pages);
  const shown = items.slice((current - 1) * 10, current * 10);
  const total = items.reduce((sum, item) => sum + (item.track.durationMs ?? 0), 0);
  // Before the first line, so the card's length counts it.
  const past = pastEnd(page, pages, lang, { en: 'the queue has', ko: '대기열은' });
  return new EmbedBuilder()
    .setColor(COLOUR.neutral)
    .setTitle(`${TEXT.queue[lang]} (${items.length})`)
    .setDescription(
      fit(
        shown.map(
          (item, index) =>
            `${index === 0 ? past : ''}${item.position + 1}. ${line(item.track.title, item.track.url, item.track.durationMs, item.addedBy, lang)}`,
        ),
        lang,
      ),
    )
    .setFooter({ text: `${TEXT.page[lang]} ${current}/${pages} · ${TEXT.total[lang]} ${formatDuration(total)}` });
}

/** The ten most recent plays. */
export function historyCard(entries: readonly HistoryEntry[], lang: Lang): EmbedBuilder {
  if (entries.length === 0) return new EmbedBuilder().setColor(COLOUR.neutral).setDescription(TEXT.noHistory[lang]);
  return new EmbedBuilder()
    .setColor(COLOUR.neutral)
    .setTitle(TEXT.history[lang])
    .setDescription(
      fit(
        entries.map(
          (entry) =>
            `<t:${Math.floor(entry.playedAt / 1000)}:R> ${line(entry.track.title, entry.track.url, entry.track.durationMs, entry.addedBy, lang)}`,
        ),
        lang,
      ),
    );
}

/** The saved playlists with their sizes. */
export function playlistsCard(playlists: readonly Playlist[], lang: Lang): EmbedBuilder {
  if (playlists.length === 0) return new EmbedBuilder().setColor(COLOUR.neutral).setDescription(TEXT.noPlaylists[lang]);
  return new EmbedBuilder()
    .setColor(COLOUR.neutral)
    .setTitle(TEXT.playlists[lang])
    .setDescription(
      // A name shows as written (its own asterisks do not end the bold), and a server with many shows what fits.
      fit(
        playlists.map(
          (playlist) =>
            `**${escapeMarkdown(playlist.name)}** · ${lang === 'ko' ? `${playlist.size}곡` : playlist.size}`,
        ),
        lang,
      ),
    );
}

// A count of plays with its word: "1 play", "1,807 plays", "1,807회" (a bare number beside a track read as anything).
function playsOf(count: number, lang: Lang): string {
  const number = count.toLocaleString(lang === 'ko' ? 'ko-KR' : 'en-US');
  if (lang === 'ko') return `${number}회`;
  return count === 1 ? '1 play' : `${number} plays`;
}

// A length as the panel rounds it (core/lengths.ts), in words: "3 h 12 min", "45 min", "45 s" ("3시간 12분").
function lengthWords(length: Length, lang: Lang): string {
  if (length.unit === 'second') return lang === 'ko' ? `${length.count}초` : `${length.count} s`;
  const hours = Math.floor(length.count / 60);
  const rest = length.count % 60;
  if (lang === 'ko') return hours > 0 ? `${hours}시간 ${rest}분` : `${rest}분`;
  return hours > 0 ? `${hours} h ${rest} min` : `${rest} min`;
}

// Listening time as people say it: "3 h 12 min", "45 min".
function hoursMinutes(ms: number, lang: Lang): string {
  const minutes = Math.round(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (lang === 'ko') return hours > 0 ? `${hours}시간 ${rest}분` : `${rest}분`;
  return hours > 0 ? `${hours} h ${rest} min` : `${rest} min`;
}

// Plays per day as a row of block characters (the tallest day is a full block), in a code span so it lines up.
function sparkline(days: StatsView['days']): string {
  const blocks = '▁▂▃▄▅▆▇█';
  const top = Math.max(1, ...days.map((day) => day.plays));
  // Zero days get a space, so a quiet week looks quiet instead of like a floor of low bars.
  return days
    .map((day) => (day.plays === 0 ? ' ' : blocks[Math.min(7, Math.floor((day.plays / top) * 7.999))]))
    .join('');
}

/** Listening figures: totals, plays per day, the most played tracks and whose picks played most. */
export function statsCard(stats: StatsView, lang: Lang): EmbedBuilder {
  const embed = new EmbedBuilder().setColor(COLOUR.neutral).setTitle(TEXT.statsTitle[lang](stats.span));
  if (stats.plays === 0) return embed.setDescription(TEXT.noStats[lang]);
  // The totals in each language's own order: "12 plays · listened 3 h · 9 tracks", "재생 12회 · 들은 시간 3시간 · 9곡".
  const totals =
    lang === 'ko'
      ? `재생 **${stats.plays}**회 · 들은 시간 **${hoursMinutes(stats.playedMs, lang)}** · **${stats.tracks}**곡`
      : `**${stats.plays}** ${stats.plays === 1 ? 'play' : TEXT.plays[lang]} · ${TEXT.listened[lang]} **${hoursMinutes(stats.playedMs, lang)}** · **${stats.tracks}** ${stats.tracks === 1 ? 'track' : TEXT.distinct[lang]}`;
  const lines = [
    totals,
    // The last 30 days at most: a card is narrow, and longer spans are what the panel's chart is for.
    `\`${sparkline(stats.days.slice(-30))}\``,
  ];
  if (stats.topTracks.length > 0) {
    lines.push('', `**${TEXT.topTracks[lang]}**`);
    // Tracks of the same plays share a place, as the panel numbers them (core/facts.ts).
    const places = ranks(stats.topTracks.map((entry) => entry.plays));
    for (const [index, entry] of stats.topTracks.slice(0, 5).entries()) {
      lines.push(
        `${places[index] ?? index + 1}. ${line(entry.track.title, entry.track.url, null, null, lang)} · ${playsOf(entry.plays, lang)}`,
      );
    }
  }
  if (stats.topPeople.length > 0) {
    lines.push('', `**${TEXT.topPeople[lang]}**`);
    for (const entry of stats.topPeople.slice(0, 3)) {
      lines.push(`${person(entry.userId, lang)} · ${playsOf(entry.plays, lang)}`);
    }
  }
  return embed.setDescription(lines.join('\n'));
}

/** The voice channel's sound after a change: its volume and preset. */
export function soundCard(sound: Sound, lang: Lang): EmbedBuilder {
  return note(
    lang,
    `Voice volume ${sound.volume}%, sound: ${TEXT.presets.en[sound.preset]}`,
    `음성 채널 음량 ${sound.volume}%, ${TEXT.sound.ko}: ${TEXT.presets.ko[sound.preset]}`,
  );
}

/** The DJ role, or that everyone may change the music, and the server's other settings under it. */
export function djCard(settings: SettingsView, lang: Lang): EmbedBuilder {
  const embed = new EmbedBuilder().setColor(COLOUR.neutral).setTitle(TEXT.djRole[lang]);
  const role = settings.djRoleId === null ? TEXT.everyone[lang] : `<@&${settings.djRoleId}>\n${TEXT.onlyRole[lang]}`;
  // How the server's people share the music and how its voice channel sounds, one line each.
  const onOff = (on: boolean) => (on ? TEXT.on[lang] : TEXT.off[lang]);
  const lines = [
    `${TEXT.voteSkip[lang]}: ${onOff(settings.voteSkip)}`,
    `${TEXT.takeTurns[lang]}: ${onOff(settings.takeTurns)}`,
    `${TEXT.personLimit[lang]}: ${settings.personLimit === 0 ? TEXT.noLimit[lang] : settings.personLimit}`,
    `${TEXT.stay[lang]}: ${onOff(settings.stay)}`,
    `${TEXT.volume[lang]}: ${settings.volume}%`,
    `${TEXT.sound[lang]}: ${TEXT.presets[lang][settings.sound]}`,
  ];
  return embed.setDescription(`${role}\n\n${lines.join('\n')}`);
}

/**
 * A /wrapped choice as the time it names, for a person `offsetMinutes` east of UTC: this year ("2026"), the last 12
 * months, this month or the last ("2026-11"), or last year.
 */
export function relativePeriod(choice: string | null, offsetMinutes: number, now = Date.now()): string {
  const date = new Date(now + offsetMinutes * 60_000);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const two = (value: number) => String(value).padStart(2, '0');
  if (choice === 'last-12-months') return choice;
  if (choice === 'this-month') return `${year}-${two(month)}`;
  // January's last month is the December before it.
  if (choice === 'last-month') return month === 1 ? `${year - 1}-12` : `${year}-${two(month - 1)}`;
  if (choice === 'last-year') return String(year - 1);
  return String(year);
}

// Wrapped's words, side by side as above.
const WRAPPED = {
  // The feature's name after the time, as the panel's page and the /wrapped command name it ("2026, wrapped").
  title: { en: (time: string) => `${time}, wrapped`, ko: (time: string) => `${time} 음악 결산` },
  song: { en: (time: string) => `Song of ${time}`, ko: (time: string) => `${time}의 노래` },
  songFacts: {
    en: (days: number, plays: number) =>
      `${days === 1 ? '' : `played on ${days} days, `}${plays === 1 ? 'once' : `${plays} times`}`,
    // Plays counted with 회, as the card's totals and lists count them ("재생 1,798회", "224회").
    ko: (days: number, plays: number) => (days === 1 ? `${plays}회 재생` : `${days}일에 걸쳐 ${plays}회 재생`),
  },
  lastYear: { en: 'the last 12 months', ko: '최근 12개월' },
  busiestDay: { en: 'Busiest day', ko: '가장 많이 들은 요일' },
  busiestHour: { en: 'Busiest hour', ko: '가장 많이 들은 시간' },
  longestDay: { en: 'Longest day', ko: '가장 오래 들은 날' },
  firstTrack: { en: 'First track', ko: '첫 곡' },
  weekdays: {
    en: ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'],
    ko: ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'],
  },
  kept: { en: (day: string) => `The history goes back to ${day}`, ko: (day: string) => `기록은 ${day}부터 남아 있음` },
} as const;

// A time's name in a sentence: "2026", "November 2026" or "the last 12 months" (Korean "2026년", "2026년 11월",
// "최근 12개월").
function timeName(period: WrappedView['period'], lang: Lang): string {
  if (period.kind === 'last-12-months') return WRAPPED.lastYear[lang];
  const [year, month] = period.key.split('-');
  if (!month) return lang === 'ko' ? `${year}년` : String(year);
  if (lang === 'ko') return `${year}년 ${Number(month)}월`;
  const name = new Date(Date.UTC(2000, Number(month) - 1, 1)).toLocaleString('en-US', {
    month: 'long',
    timeZone: 'UTC',
  });
  return `${name} ${year}`;
}

// A day of the time as people say it ("June 24", "6월 24일"), with its year when the time spans two.
// The months as the panel writes them in a day (panel/src/i18n.ts dayOf): the card says days as the page does.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// A day of the time, as the Wrapped page writes it: "Nov 22" ("11월 22일"), its year in the card's footer.
function dayName(day: string, lang: Lang): string {
  const [, month = 1, date = 1] = day.split('-').map(Number);
  return lang === 'ko' ? `${month}월 ${date}일` : `${MONTHS[month - 1] ?? ''} ${date}`;
}

// The time's span, as the Wrapped page writes it (panel/src/i18n.ts dayRange): the year once at the end, the month
// once when it does not change, each end with its year across a new year: "Jan 1 – Nov 13, 2026", "Nov 14, 2025 –
// Nov 13, 2026" ("2026년 1월 1일 ~ 11월 13일", "2025년 11월 14일 ~ 2026년 11월 13일"). It was the API's ISO days.
function spanName(from: string, to: string, lang: Lang): string {
  const [fromYear = 0, fromMonth = 1, fromDay = 1] = from.split('-').map(Number);
  const [toYear = 0, toMonth = 1, toDay = 1] = to.split('-').map(Number);
  if (lang === 'ko') {
    if (fromYear !== toYear) return `${fromYear}년 ${fromMonth}월 ${fromDay}일 ~ ${toYear}년 ${toMonth}월 ${toDay}일`;
    if (fromMonth !== toMonth) return `${fromYear}년 ${fromMonth}월 ${fromDay}일 ~ ${toMonth}월 ${toDay}일`;
    return `${fromYear}년 ${fromMonth}월 ${fromDay}일 ~ ${toDay}일`;
  }
  const month = (number: number) => MONTHS[number - 1] ?? '';
  if (fromYear !== toYear) return `${month(fromMonth)} ${fromDay}, ${fromYear} – ${month(toMonth)} ${toDay}, ${toYear}`;
  if (fromMonth !== toMonth) return `${month(fromMonth)} ${fromDay} – ${month(toMonth)} ${toDay}, ${toYear}`;
  return `${month(fromMonth)} ${fromDay} – ${toDay}, ${toYear}`;
}

/**
 * A server's time in music: the totals, the song of the time, the top five tracks and people, and its moments (the
 * busiest day and hour, the longest day, the first track), with a key to the panel's page of it.
 */
export function wrappedCard(
  view: WrappedView,
  lang: Lang,
  guildName: string,
  panelUrl: string | null,
  offsetMinutes: number,
) {
  const time = timeName(view.period, lang);
  // The title begins with a capital in English ("The last 12 months, wrapped").
  const title = WRAPPED.title[lang](lang === 'en' ? `${time.charAt(0).toUpperCase()}${time.slice(1)}` : time);
  const embed = new EmbedBuilder()
    .setColor(COLOUR.neutral)
    .setTitle(guildName ? `${guildName} · ${title}` : title)
    .setFooter({ text: spanName(view.period.from, view.period.to, lang) });
  // The panel's page of the same time, where it can be saved as a picture.
  const components = panelUrl
    ? [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setLabel(TEXT.panel[lang])
            .setStyle(ButtonStyle.Link)
            .setURL(`${panelUrl}/stats/wrapped?period=${encodeURIComponent(view.period.key)}`),
        ),
      ]
    : [];
  if (view.plays === 0) return { embeds: [embed.setDescription(TEXT.noStats[lang])], components };
  const count = (value: number) => value.toLocaleString(lang === 'ko' ? 'ko-KR' : 'en-US');
  // The time listened and the longest day, rounded so that they agree (two days of 2.4 minutes are 5 minutes, and the
  // longest of them 3, not 2), as the panel shows them.
  const { total, longest } = withLongest(view.playedMs, view.longestDay?.playedMs ?? 0, view.days);
  const totals =
    lang === 'ko'
      ? `재생 **${count(view.plays)}**회 · 들은 시간 **${lengthWords(total, lang)}** · **${count(view.tracks)}**곡 · **${count(view.people)}**명 · 음악을 들은 날수 **${count(view.days)}**`
      : `**${count(view.plays)}** ${view.plays === 1 ? 'play' : 'plays'} · listened **${lengthWords(total, lang)}** · **${count(view.tracks)}** ${view.tracks === 1 ? 'track' : 'tracks'} · **${count(view.people)}** ${view.people === 1 ? 'person' : 'people'} · music on **${count(view.days)}** ${view.days === 1 ? 'day' : 'days'}`;
  const lines = [totals];
  // A song of the time only when one played more than once (core/facts.ts): among tracks played once each, it was only
  // the longest of them.
  if (view.song && hasSong(view)) {
    const song = view.song;
    lines.push(
      '',
      `**${WRAPPED.song[lang](time)}**`,
      `${line(song.track.title, song.track.url, null, null, lang)} · ${WRAPPED.songFacts[lang](song.days, song.plays)}`,
    );
    // The song's picture as the card's: Discord fetches it from the site itself (it cannot reach jukecord's address).
    const picture = song.track.thumbnail;
    if (picture && /^https?:\/\//.test(picture)) embed.setThumbnail(picture);
  }
  // Entries of the same plays share a place, as the panel's page and picture number them (core/facts.ts).
  const trackPlaces = ranks(view.topTracks.map((entry) => entry.plays));
  const peoplePlaces = ranks(view.topPeople.map((entry) => entry.plays));
  lines.push('', `**${TEXT.topTracks[lang]}**`);
  for (const [index, entry] of view.topTracks.entries())
    lines.push(
      `${trackPlaces[index] ?? index + 1}. ${line(entry.track.title, entry.track.url, null, null, lang)} · ${playsOf(entry.plays, lang)}`,
    );
  lines.push('', `**${TEXT.topPeople[lang]}**`);
  for (const [index, entry] of view.topPeople.entries())
    lines.push(`${peoplePlaces[index] ?? index + 1}. ${person(entry.userId, lang)} · ${playsOf(entry.plays, lang)}`);
  if (view.keptFrom) lines.push('', WRAPPED.kept[lang](view.keptFrom));
  embed.setDescription(lines.join('\n'));
  // The moments, side by side: the busiest day of the week and hour of the day where they are true (core/facts.ts: never
  // from a tie, a habit only from a week of days with music, not one long day's), the longest day, the first track.
  const weekday = busiestWeekday(view);
  const hour = busiestHour(view);
  if (weekday >= 0)
    embed.addFields({ name: WRAPPED.busiestDay[lang], value: WRAPPED.weekdays[lang][weekday] ?? '', inline: true });
  if (hour >= 0)
    embed.addFields({
      name: WRAPPED.busiestHour[lang],
      // As the panel's page and picture write it ("20:00 – 21:00"): one way everywhere (core/facts.ts).
      value: hourSpan(hour, lang),
      inline: true,
    });
  if (view.longestDay) {
    const day = view.longestDay;
    embed.addFields({
      name: WRAPPED.longestDay[lang],
      value: `${dayName(day.day, lang)} · ${lengthWords(longest, lang)}`,
      inline: true,
    });
  }
  if (view.firstPlay) {
    const first = view.firstPlay;
    // Its day where the person is, as the time's days are counted.
    const day = new Date(first.playedAt + offsetMinutes * 60_000).toISOString().slice(0, 10);
    embed.addFields({
      name: WRAPPED.firstTrack[lang],
      value: `${line(first.track.title, first.track.url, null, null, lang)} · ${dayName(day, lang)}`,
    });
  }
  return { embeds: [embed], components };
}
/** Where jukecord tells the server about trouble (app/alerts.ts), or that it tells it nowhere. */
export function alertsCard(settings: SettingsView, lang: Lang): EmbedBuilder {
  const embed = new EmbedBuilder().setColor(COLOUR.neutral).setTitle(TEXT.alerts[lang]);
  if (settings.alertsChannelId === null) return embed.setDescription(TEXT.noAlerts[lang]);
  return embed.setDescription(`<#${settings.alertsChannelId}>\n${TEXT.alertsHere[lang]}`);
}

// How many characters of lyrics one page of the card holds: an embed takes 4096, and a page this long reads whole.
const LYRICS_PAGE = 1800;

/** One page of the lyrics of the track playing, the words only (no timings), with the source credited. */
export function lyricsCard(lyrics: LyricsAnswer, title: string, page: number, lang: Lang): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(COLOUR.neutral)
    .setTitle(`${TEXT.lyrics[lang]} · ${plain(cut(title, TITLE_MAX))}`);
  if (lyrics.kind === 'none') return embed.setDescription(TEXT.noLyrics[lang]);
  if (lyrics.kind === 'instrumental')
    return embed.setDescription(TEXT.instrumental[lang]).setFooter({ text: TEXT.lyricsFrom[lang] });
  // Pages of whole lines: each line goes on the page it starts on, unless that page is full.
  const pages: string[] = [];
  let current = '';
  for (const line of (lyrics.text ?? '').split('\n')) {
    // A line longer than a page (it happens with words written without line breaks) is cut into pieces of a page.
    for (let at = 0; at < Math.max(1, line.length); at += LYRICS_PAGE) {
      const piece = plain(line.slice(at, at + LYRICS_PAGE));
      if (current.length + piece.length + 1 > LYRICS_PAGE && current) {
        pages.push(current);
        current = '';
      }
      current = current ? `${current}\n${piece}` : piece;
    }
  }
  if (current.trim()) pages.push(current);
  const count = Math.max(1, pages.length);
  const shown = Math.min(Math.max(1, page), count);
  // Past the last page of words that are there, said first as on the queue's card (words with nothing in them read
  // as none, whatever the page).
  const past = pages.length > 0 ? pastEnd(page, count, lang, { en: 'the lyrics have', ko: '가사는' }) : '';
  return embed
    .setDescription(`${past}${pages[shown - 1]?.trim() || TEXT.noLyrics[lang]}`)
    .setFooter({ text: `${TEXT.page[lang]} ${shown}/${count} · ${TEXT.lyricsFrom[lang]}` });
}

/** A listening link just made, with when it stops working and how many guests it takes. */
export function listenLinkCard(url: string, link: ListenLinkRow, lang: Lang): EmbedBuilder {
  return (
    new EmbedBuilder()
      .setColor(COLOUR.added)
      .setTitle(TEXT.listenLink[lang])
      .setDescription(
        [
          url,
          '',
          TEXT.listenLinkHint[lang],
          // Until when and for how many, in words: the footer's bare time read as when it was posted, "guests 25" as 25
          // people there.
          TEXT.worksUntil[lang](`<t:${Math.floor(link.expiresAt / 1000)}:f>`, link.maxGuests),
        ].join('\n'),
      )
      // Its number, for /share revoke.
      .setFooter({ text: `#${link.id}` })
  );
}

/** The listening links that still work: their numbers (for /share revoke), until when, their guests, who made them. */
export function listenLinksCard(links: readonly ListenLinkRow[], lang: Lang): EmbedBuilder {
  if (links.length === 0) return new EmbedBuilder().setColor(COLOUR.neutral).setDescription(TEXT.noListenLinks[lang]);
  return new EmbedBuilder()
    .setColor(COLOUR.neutral)
    .setTitle(TEXT.listenLinks[lang])
    .setDescription(
      links
        .slice(0, 25)
        .map(
          (link) =>
            `**${link.id}** · ${TEXT.until[lang]} <t:${Math.floor(link.expiresAt / 1000)}:R> · ${TEXT.guests[lang]} ${link.guests}/${link.maxGuests} · ${person(link.createdBy, lang)}`,
        )
        .join('\n'),
    );
}

/** One page of the tracks a person liked (10 per page), newest first, numbered for /likes remove. */
export function likesCard(entries: readonly LikedTrack[], page: number, lang: Lang): EmbedBuilder {
  if (entries.length === 0) return new EmbedBuilder().setColor(COLOUR.neutral).setDescription(TEXT.noLikes[lang]);
  const pages = Math.max(1, Math.ceil(entries.length / 10));
  const current = Math.min(Math.max(1, page), pages);
  const first = (current - 1) * 10;
  // Before the first line, so the card's length counts it, as on the queue's card.
  const past = pastEnd(page, pages, lang, { en: 'your likes have', ko: '좋아요 목록은' });
  return new EmbedBuilder()
    .setColor(COLOUR.neutral)
    .setTitle(`${TEXT.likes[lang]} (${entries.length})`)
    .setDescription(
      fit(
        entries
          .slice(first, first + 10)
          .map(
            (entry, index) =>
              `${index === 0 ? past : ''}${first + index + 1}. ${line(entry.track.title, entry.track.url, entry.track.durationMs, null, lang)}`,
          ),
        lang,
      ),
    )
    .setFooter({ text: `${TEXT.page[lang]} ${current}/${pages}` });
}
