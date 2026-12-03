/**
 * The bot's cards where they say how people share the music: the vote to skip on the playing card, and the server's
 * settings on the DJ card, in both languages.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SettingsView } from '../../src/app/actions.ts';
import type { PlayerSnapshot } from '../../src/core/player.ts';
import type { Playlist, QueueItem } from '../../src/core/types.ts';
import {
  addedCard,
  djCard,
  listenLinkCard,
  nowCard,
  plain,
  playlistsCard,
  queueCard,
  soundCard,
  statsCard,
} from '../../src/discord/cards.ts';
import { COMMUNITY_DEFAULTS } from '../../src/store/store.ts';

// A track playing, as the player says it.
const playing: PlayerSnapshot = {
  guildId: '100000000000000001',
  status: 'playing',
  track: {
    id: 1,
    source: 'https://example.com/watch?v=a',
    url: 'https://example.com/watch?v=a',
    title: 'Neon Rain',
    uploader: 'Example',
    durationMs: 180_000,
    thumbnail: null,
    loudness: null,
  },
  addedBy: null,
  positionMs: 60_000,
  at: 0,
  durationMs: 180_000,
  error: null,
  repeat: 'off',
  progress: null,
  version: 3,
  notice: null,
  waiting: false,
  stopAfter: false,
  autoplay: 'off',
};

// The labels of a card's buttons.
function labels(card: ReturnType<typeof nowCard>): string[] {
  return card.components.flatMap((row) =>
    row.toJSON().components.map((button) => String('label' in button ? button.label : '')),
  );
}

describe('the playing card', () => {
  it('puts a vote under way on its Skip button and under the bar, and nothing when there is none', () => {
    const voting = nowCard(playing, 'en', null, { votes: 1, needed: 3 });
    assert.deepEqual(labels(voting), ['Pause', 'Skip (votes 1/3)']);
    assert.equal(voting.embeds[0]?.toJSON().footer?.text, 'Votes to skip: 1 of 3');
    const korean = nowCard({ ...playing, repeat: 'queue' }, 'ko', null, { votes: 2, needed: 3 });
    // A count of votes, said as one: "2/3표" read as two thirds.
    assert.deepEqual(labels(korean), ['일시정지', '건너뛰기 (투표 2/3)']);
    assert.equal(korean.embeds[0]?.toJSON().footer?.text, '대기열 반복 · 건너뛰기 투표: 3표 중 2표');
    const plain = nowCard(playing, 'en', null);
    assert.deepEqual(labels(plain), ['Pause', 'Skip']);
    // Skip carries the track the card shows, so a press after it has gone skips nothing more.
    const ids = plain.components.flatMap((row) =>
      row.toJSON().components.map((button) => ('custom_id' in button ? button.custom_id : '')),
    );
    assert.deepEqual(ids, ['jukecord:pause:en', 'jukecord:skip:en:1']);
    assert.equal(plain.embeds[0]?.toJSON().footer, undefined);
  });

  it('shows the place alone for a track whose length is not known, and no empty line while it gets ready', () => {
    const unknown = {
      ...playing,
      durationMs: null,
      track: playing.track ? { ...playing.track, durationMs: null } : null,
    };
    // Playing: where it is, with no bar to fill (an empty line stood under the title).
    const description = nowCard(unknown, 'en', null).embeds[0]?.toJSON().description ?? '';
    assert.equal(description.split('\n').at(-1), '1:00');
    // Getting ready: the title alone.
    const loading = nowCard({ ...unknown, status: 'loading', positionMs: 0 }, 'en', null);
    assert.doesNotMatch(loading.embeds[0]?.toJSON().description ?? '', /\n/);
  });
});

describe('the DJ card', () => {
  it("shows the server's settings under the DJ role", () => {
    const settings: SettingsView = {
      djRoleId: null,
      roles: [],
      alertsChannelId: null,
      channels: [],
      ...COMMUNITY_DEFAULTS,
      personLimit: 3,
      stay: true,
      volume: 80,
      sound: 'night',
    };
    const text = djCard(settings, 'en').toJSON().description ?? '';
    assert.match(text, /^Everyone in the server may change the music\n\n/);
    assert.match(text, /Vote to skip: on\nTake turns: off\nTracks per person: 3\nStay in voice: on/);
    assert.match(text, /Voice volume: 80%\nSound: night mode$/);
    const korean = djCard({ ...settings, personLimit: 0 }, 'ko').toJSON().description ?? '';
    assert.match(korean, /한 사람당 곡 수: 제한 없음/);
    // The panel's words: 음향, and 원음 for the track as it is (음향 효과 and 효과 없음 before).
    assert.match(korean, /음향: 밤 모드$/);
    const original = djCard({ ...settings, sound: 'off' }, 'ko').toJSON().description ?? '';
    assert.match(original, /음향: 원음$/);
    assert.equal(
      soundCard({ volume: 100, preset: 'off' }, 'ko').toJSON().description,
      '음성 채널 음량 100%, 음향: 원음',
    );
  });
});

describe('the cards with lists', () => {
  // A queued track from a file of addresses: a long title and a long address (a signed link to a file, say).
  const item = (id: number) => ({
    id,
    position: id - 1,
    addedBy: '300000000000000001',
    track: {
      ...playing.track,
      id,
      title: `${'A very long title of a recording read from a file '.repeat(6)}${id}`,
      url: `https://files.example.com/audio/${'x'.repeat(600)}.mp3?signature=${id}`,
    },
  });

  it('fit in a card whatever the titles and addresses: every track of the page is there', () => {
    const items = Array.from({ length: 12 }, (_, at) => item(at + 1)) as unknown as QueueItem[];
    const text = queueCard(items, 1, 'en').toJSON().description ?? '';
    assert.ok(text.length <= 4096, `${text.length} characters`);
    // The ten of the first page, each by its number; the title cut short, the address too long to be a link.
    for (let number = 1; number <= 10; number += 1) assert.match(text, new RegExp(`^${number}\\. `, 'm'));
    assert.doesNotMatch(text, /files\.example\.com/);
    // A short address is still a link.
    const short = queueCard(
      [{ ...item(1), track: { ...item(1).track, url: 'https://example.com/a' } }] as never,
      1,
      'en',
    );
    assert.match(short.toJSON().description ?? '', /\]\(https:\/\/example\.com\/a\)/);
  });

  it('show as many playlists as a card holds, and say how many more there are', () => {
    const playlists = Array.from({ length: 80 }, (_, at) => ({
      id: at + 1,
      name: `${'Playlist with a name as long as a name may be '.repeat(2).slice(0, 95)}${at}`,
      size: 12,
    })) as unknown as Playlist[];
    const text = playlistsCard(playlists, 'en').toJSON().description ?? '';
    assert.ok(text.length <= 4096, `${text.length} characters`);
    assert.match(text, /\n\+\d+ more$/);
    // A name with Discord's marks in it reads as written, not as bold or struck through.
    const marked = playlistsCard([{ id: 1, name: 'Mix **2** ~~old~~', size: 3 }] as unknown as Playlist[], 'en');
    assert.equal(marked.toJSON().description, '**Mix \\*\\*2\\*\\* \\~\\~old\\~\\~** · 3');
  });
});

describe('the statistics card', () => {
  it('says one play and one track in the singular', () => {
    const stats = {
      span: 30,
      from: '2026-11-01',
      plays: 1,
      playedMs: 180_000,
      tracks: 1,
      days: [{ day: '2026-11-30', plays: 1, playedMs: 180_000 }],
      topTracks: [],
      topPeople: [],
    } as unknown as Parameters<typeof statsCard>[0];
    // "**1** plays · listened **3 min** · **1** tracks" was the plural of every count.
    const totals = statsCard(stats, 'en').toJSON().description?.split('\n')[0];
    assert.equal(totals, '**1** play · listened **3 min** · **1** track');
  });
});

describe('the card of what was added', () => {
  // A queue item as an add answers it.
  const item = (id: number, position: number): QueueItem => ({
    id,
    guildId: '100000000000000001',
    position,
    track: { ...(playing.track as NonNullable<PlayerSnapshot['track']>), id, title: `Track ${id}` },
    addedBy: null,
    addedAt: 0,
  });
  const none = { skippedTooLong: 0, skippedFull: 0, skippedLimit: 0, skippedNotFound: 0 };

  it('says a track that plays at once is playing, without a place in the queue it is not in', () => {
    const card = addedCard({ items: [item(1, 0)], started: true, ...none }, 'en').toJSON();
    // "Added" with "1. Track 1" was a track already playing, in no queue.
    assert.equal(card.title, 'Playing now');
    assert.doesNotMatch(card.description ?? '', /^1\. /);
    // Added behind what plays: its place, as before.
    const waiting = addedCard({ items: [item(1, 2)], started: false, ...none }, 'en').toJSON();
    assert.equal(waiting.title, 'Added');
    assert.match(waiting.description ?? '', /^3\. \[Track 1\]/);
  });

  it('numbers the rest of a list by their places once the first plays', () => {
    // The places the answer gives, after the start took the first off the queue: the others at 0 and 1.
    const card = addedCard({ items: [item(1, 0), item(2, 0), item(3, 1)], started: true, ...none }, 'en').toJSON();
    const lines = (card.description ?? '').split('\n');
    // The first is playing; the others are 1 and 2 in the queue now, not 2 and 3.
    assert.match(lines[0] ?? '', /^Playing now: \[Track 1\]/);
    assert.match(lines[1] ?? '', /^1\. \[Track 2\]/);
    assert.match(lines[2] ?? '', /^2\. \[Track 3\]/);
  });

  it('says how many more there are of a list longer than the card, as the other cards do', () => {
    const items = Array.from({ length: 7 }, (_, index) => item(index + 1, index));
    const last = (lang: 'en' | 'ko') =>
      (addedCard({ items, started: false, ...none }, lang).toJSON().description ?? '').split('\n').at(-1);
    assert.equal(last('en'), '+2 more');
    assert.equal(last('ko'), '+2개 더');
  });

  it('cuts a long title between characters, never inside an emoji', () => {
    const long = { ...item(1, 2), track: { ...item(1, 2).track, title: `${'x'.repeat(98)}😀😀` } };
    const said = addedCard({ items: [long], started: false, ...none }, 'en').toJSON().description ?? '';
    assert.ok(said.includes(`[${'x'.repeat(98)}…]`), said);
  });
});

describe('a title in a note', () => {
  it("is shown as written, not as Discord's marks", () => {
    assert.equal(plain('f**k this s**t'), 'f\\*\\*k this s\\*\\*t');
    assert.equal(plain('밤하늘의 별'), '밤하늘의 별');
  });
});

describe('the statistics card', () => {
  it('names one day as a day', () => {
    const stats = { span: 1, plays: 0, playedMs: 0, tracks: 0, people: 0, days: [], topTracks: [], topPeople: [] };
    const title = (span: number, lang: 'en' | 'ko') =>
      statsCard({ ...stats, span } as unknown as Parameters<typeof statsCard>[0], lang).toJSON().title;
    assert.equal(title(1, 'en'), 'The last day');
    assert.equal(title(7, 'en'), 'The last 7 days');
    assert.equal(title(1, 'ko'), '최근 1일');
  });
});

describe('the card of a listening link just made', () => {
  it('says until when and for how many it works, in words', () => {
    const link = { id: 3, createdBy: null, createdAt: 0, expiresAt: 1_800_000_000_000, guests: 0, maxGuests: 25 };
    const card = (lang: 'en' | 'ko') =>
      listenLinkCard(
        'https://music.example.com/listen#abc',
        link as Parameters<typeof listenLinkCard>[1],
        lang,
      ).toJSON();
    assert.match(card('en').description ?? '', /\nWorks until <t:1800000000:f>, for up to 25 guests$/);
    assert.match(card('ko').description ?? '', /\n<t:1800000000:f>까지 손님 25명까지 들을 수 있음$/);
    // A bare time in the footer read as when the card was posted.
    assert.equal(card('en').timestamp, undefined);
    assert.equal(card('en').footer?.text, '#3');
  });
});
