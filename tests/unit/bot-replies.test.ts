/**
 * What the bot answers, with made-up interactions (nothing reaches Discord): the words, where they show (in the channel
 * or to the person alone), and the now-playing card's keys.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Events } from 'discord.js';
import { fakeBot, handlers, interaction } from '../support/discord.ts';
import { flush } from '../support/fakes.ts';
import { addTracks } from '../support/store.ts';

// The words keep a no-break space where a wrapped line must not break (core/say.ts together()): an expected text
// writes it as "⍽", so it can be seen.
const kept = (text: string) => text.replaceAll('⍽', String.fromCharCode(0xa0));

describe('the bot answers', () => {
  it('draws an old card again from what plays now when its key would do nothing, instead of refusing', async () => {
    const { store, queue, players, media, bot } = await fakeBot();
    const [track] = await addTracks(store, 1);
    assert.ok(track);
    await queue.add('100000000000000001', [track.id], 'end', null);
    await players.get('100000000000000001').play();
    media.finish(180_000);
    await flush();
    await players.get('100000000000000001').pause();
    // A card made while it played still shows Pause; someone presses it now that the music is paused.
    const press = interaction('button', 'jukecord:pause:en');
    await handlers(bot).onButton(press.interaction);
    assert.equal(press.shown.length, 1);
    assert.equal(press.shown[0]?.kind, 'update');
    assert.match(press.shown[0]?.text ?? '', /^Paused \| /);
    assert.match(press.shown[0]?.text ?? '', /\[Resume jukecord:resume:en\]/);
    // Someone without the DJ role is still told why, privately, and the card is left as it is.
    await store.settings.setDjRole('100000000000000001', '500000000000000001');
    const refused = interaction('button', 'jukecord:resume:en');
    await handlers(bot).onButton(refused.interaction);
    assert.equal(refused.shown[0]?.kind, 'reply');
    assert.equal(refused.shown[0]?.ephemeral, true);
    assert.match(refused.shown[0]?.text ?? '', /DJ role/);
    await bot.client.destroy();
  });
});

describe('the bot answers commands', () => {
  // A bot with two tracks to find, one of them playing.
  async function playing() {
    const made = await fakeBot();
    const tracks = await addTracks(made.store, 3);
    await made.queue.add(
      '100000000000000001',
      tracks.map((track) => track.id),
      'end',
      null,
    );
    await made.players.get('100000000000000001').play();
    made.media.finish(180_000);
    await flush();
    return made;
  }

  it('says a playlist saved over one of the same name replaced it', async () => {
    const { bot } = await playing();
    const first = interaction('command', 'playlist', { sub: 'save', name: 'Mix' });
    await handlers(bot).onCommand(first.interaction);
    assert.equal(first.shown[0]?.text, 'Saved "Mix" (3)');
    const again = interaction('command', 'playlist', { sub: 'save', name: 'Mix' });
    await handlers(bot).onCommand(again.interaction);
    assert.equal(again.shown[0]?.text, 'Replaced "Mix" (3)');
    const korean = interaction('command', 'playlist', { sub: 'save', name: 'Mix' }, { locale: 'ko' });
    await handlers(bot).onCommand(korean.interaction);
    assert.equal(korean.shown[0]?.text, '"Mix" 덮어씀(3곡)');
    await bot.client.destroy();
  });

  it('says "Replaced" exactly when the store replaced a list, by its match of names', async () => {
    const { bot, store } = await playing();
    const save = async (name: string) => {
      const asked = interaction('command', 'playlist', { sub: 'save', name });
      await handlers(bot).onCommand(asked.interaction);
      return asked.shown[0]?.text;
    };
    assert.equal(await save('Mix'), 'Saved "Mix" (3)');
    // The store keeps a name's case: "mix" is a list of its own, saved beside "Mix", and said so.
    assert.equal(await save('mix'), 'Saved "mix" (3)');
    // Spaces around a name are not part of it, there as here.
    assert.equal(await save('  Mix  '), 'Replaced "Mix" (3)');
    assert.deepEqual((await store.playlists.list('100000000000000001')).map((playlist) => playlist.name).sort(), [
      'Mix',
      'mix',
    ]);
    // A name the database keeps otherwise than typed (half of a UTF-16 pair, kept as U+FFFD): the second save
    // replaced the first, which a comparison of the names as typed said was "Saved".
    assert.equal(await save('Mix \uD83C'), 'Saved "Mix �" (3)');
    assert.equal(await save('Mix \uD83C'), 'Replaced "Mix �" (3)');
    assert.equal((await store.playlists.list('100000000000000001')).length, 3);
    await bot.client.destroy();
  });

  it('says a page past the end of the queue is not there, and shows the last one', async () => {
    const { bot } = await playing();
    const past = interaction('command', 'queue', { page: 9 });
    await handlers(bot).onCommand(past.interaction);
    assert.match(past.shown[0]?.text ?? '', /^Queue \(2\) \| There is no page 9: the queue has 1 page\n/);
    const korean = interaction('command', 'queue', { page: 9 }, { locale: 'ko' });
    await handlers(bot).onCommand(korean.interaction);
    assert.match(korean.shown[0]?.text ?? '', /\| 9페이지는 없음: 대기열은 1페이지까지 있음\n/);
    await bot.client.destroy();
  });

  it('says a page past the end of your likes is not there, as for the queue, and shows the last one', async () => {
    const { bot } = await playing();
    // The track playing, liked with /like.
    await handlers(bot).onCommand(interaction('command', 'like').interaction);
    const past = interaction('command', 'likes', { sub: 'show', page: 9 });
    await handlers(bot).onCommand(past.interaction);
    assert.match(
      past.shown[0]?.text ?? '',
      /^Liked \(1\) \| There is no page 9: your likes have 1 page\n1\. \[Track 1\]/,
    );
    assert.match(past.shown[0]?.text ?? '', /\| page 1\/1$/);
    const korean = interaction('command', 'likes', { sub: 'show', page: 9 }, { locale: 'ko' });
    await handlers(bot).onCommand(korean.interaction);
    assert.match(korean.shown[0]?.text ?? '', /\| 9페이지는 없음: 좋아요 목록은 1페이지까지 있음\n1\. /);
    // The page there is, as it was: no word before it.
    const first = interaction('command', 'likes', { sub: 'show', page: 1 });
    await handlers(bot).onCommand(first.interaction);
    assert.match(first.shown[0]?.text ?? '', /^Liked \(1\) \| 1\. \[Track 1\]/);
    await bot.client.destroy();
  });

  it('answers look-ups to the person alone, the history and the statistics too, and a command gone from this version', async () => {
    const { bot } = await playing();
    for (const name of ['history', 'stats', 'queue', 'version', 'karaoke']) {
      const asked = interaction('command', name);
      await handlers(bot).onCommand(asked.interaction);
      assert.equal(asked.shown[0]?.ephemeral, true, name);
    }
    // What changes the music, and the now-playing card, stay in the channel for everyone.
    for (const name of ['np', 'shuffle']) {
      const asked = interaction('command', name);
      await handlers(bot).onCommand(asked.interaction);
      assert.equal(asked.shown[0]?.ephemeral, false, name);
    }
    await bot.client.destroy();
  });

  it("counts the statistics' days in the host's time zone for everyone but Korean", async () => {
    const { bot, actions } = await playing();
    const offsets: number[] = [];
    const stats = actions.stats.bind(actions);
    actions.stats = (context, days, offsetMinutes, now) => {
      offsets.push(offsetMinutes ?? 0);
      return stats(context, days, offsetMinutes, now);
    };
    const zone = process.env.TZ;
    try {
      // The host in India (UTC+5:30); an English reader there, and a Korean one (in Korea, almost always).
      process.env.TZ = 'Asia/Kolkata';
      await handlers(bot).onCommand(interaction('command', 'stats').interaction);
      await handlers(bot).onCommand(interaction('command', 'stats', {}, { locale: 'ko' }).interaction);
      assert.deepEqual(offsets, [330, 540]);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
      await bot.client.destroy();
    }
  });

  it('loads a playlist next when asked, as the panel, the API and the command line can', async () => {
    const { bot, queue } = await playing();
    // The two queued tracks saved with the one playing, then the queue as it was.
    await handlers(bot).onCommand(interaction('command', 'playlist', { sub: 'save', name: 'Mix' }).interaction);
    const before = (await queue.list('100000000000000001')).map((item) => item.track.title);
    const next = interaction('command', 'playlist', { sub: 'load', name: 'Mix', where: 'next' });
    await handlers(bot).onCommand(next.interaction);
    // The list's three go before what was queued (/playlist load had no choice of where, and went to the end).
    const titles = (await queue.list('100000000000000001')).map((item) => item.track.title);
    assert.deepEqual(titles, ['Track 1', 'Track 2', 'Track 3', ...before]);
    await bot.client.destroy();
  });

  it('refuses a move to a place past the end of the queue, as the command line and the API do', async () => {
    const { bot, queue } = await playing();
    const before = (await queue.list('100000000000000001')).map((item) => item.track.title);
    const far = interaction('command', 'move', { from: 1, to: 9 });
    await handlers(bot).onCommand(far.interaction);
    // Said to the person alone, nothing moved (it went to the end, saying "Moved to 2").
    assert.equal(far.shown.at(-1)?.ephemeral, true);
    assert.equal(far.shown.at(-1)?.text, kept('There is no number 9⍽in the queue (it has 2)'));
    assert.deepEqual(
      (await queue.list('100000000000000001')).map((item) => item.track.title),
      before,
    );
    const korean = interaction('command', 'move', { from: 1, to: 9 }, { locale: 'ko' });
    await handlers(bot).onCommand(korean.interaction);
    assert.equal(korean.shown.at(-1)?.text, '대기열에 9번 자리가 없음(2곡 있음)');
    // A place there is moves as before.
    const near = interaction('command', 'move', { from: 1, to: 2 });
    await handlers(bot).onCommand(near.interaction);
    assert.equal(near.shown[0]?.text, 'Moved "Track 2" to 2');
    await bot.client.destroy();
  });

  it('keeps the card of /stop after-track current, as every now-playing card is', async () => {
    const made = await playing();
    const asked = interaction('command', 'stop', { 'after-track': true });
    await handlers(made.bot).onCommand(asked.interaction);
    assert.match(asked.shown.at(-1)?.text ?? '', /Stops after this track/);
    // Paused from the panel: the card says so (it stayed "Playing now" with Pause, a key that would do nothing).
    await made.players.get('100000000000000001').pause();
    await made.clock.advance(0);
    assert.match(asked.shown.at(-1)?.text ?? '', /^Paused \| /);
    assert.match(asked.shown.at(-1)?.text ?? '', /\[Resume jukecord:resume:en\]/);
    await made.bot.client.destroy();
  });

  it("says a stop in the panel's words: 정지됨, and 이 곡이 끝나면 정지됨 for a stop after the track", async () => {
    const { bot } = await playing();
    const after = interaction('command', 'stop', { 'after-track': true }, { locale: 'ko' });
    await handlers(bot).onCommand(after.interaction);
    assert.match(after.shown.at(-1)?.text ?? '', /이 곡이 끝나면 정지됨/);
    const now = interaction('command', 'stop', {}, { locale: 'ko' });
    await handlers(bot).onCommand(now.interaction);
    // 멈춤 beside the panel's 정지 read as two things.
    assert.equal(now.shown.at(-1)?.text, '정지됨(대기열은 그대로)');
    await bot.client.destroy();
  });

  it('says a limit of one track per person in the singular', async () => {
    const { bot } = await playing();
    const one = interaction('command', 'limit', { tracks: 1 }, { manage: true });
    await handlers(bot).onCommand(one.interaction);
    // "Each person may have 1 tracks in the queue" was the plural of every limit.
    assert.equal(one.shown[0]?.text, 'Each person may have 1 track in the queue');
    const three = interaction('command', 'limit', { tracks: 3 }, { manage: true });
    await handlers(bot).onCommand(three.interaction);
    assert.equal(three.shown[0]?.text, 'Each person may have 3 tracks in the queue');
    await bot.client.destroy();
  });

  it('counts what /clear took out in words, one track and none too', async () => {
    const { bot, queue } = await playing();
    // The two queued after the one playing: one is taken out first, so one is left for /clear.
    const [first] = await queue.list('100000000000000001');
    assert.ok(first);
    await queue.remove('100000000000000001', first.id);
    const one = interaction('command', 'clear');
    await handlers(bot).onCommand(one.interaction);
    assert.equal(one.shown[0]?.text, 'Removed 1 track');
    const none = interaction('command', 'clear');
    await handlers(bot).onCommand(none.interaction);
    assert.equal(none.shown[0]?.text, 'The queue is empty already');
    const korean = interaction('command', 'clear', {}, { locale: 'ko' });
    await handlers(bot).onCommand(korean.interaction);
    assert.equal(korean.shown[0]?.text, '대기열이 이미 비어 있음');
    await bot.client.destroy();
  });
});

describe('the now-playing card in the channel', () => {
  it('is drawn again as the player changes, wherever the change came from', async () => {
    const made = await fakeBot();
    const tracks = await addTracks(made.store, 2);
    await made.queue.add(
      '100000000000000001',
      tracks.map((track) => track.id),
      'end',
      null,
    );
    await made.players.get('100000000000000001').play();
    made.media.finish(180_000);
    await flush();
    const asked = interaction('command', 'np');
    await handlers(made.bot).onCommand(asked.interaction);
    assert.match(asked.shown.at(-1)?.text ?? '', /^Playing now \| /);
    // Paused from the panel (or the API, the command line): the card in the channel says so, with Resume.
    await made.players.get('100000000000000001').pause();
    await made.clock.advance(0);
    assert.match(asked.shown.at(-1)?.text ?? '', /^Paused \| /);
    assert.match(asked.shown.at(-1)?.text ?? '', /\[Resume jukecord:resume:en\]/);
    // Skipped there too: once more, five seconds after the last edit, with the next track.
    await made.players.get('100000000000000001').resume();
    await made.players.get('100000000000000001').skip();
    await made.clock.advance(5000);
    assert.match(asked.shown.at(-1)?.text ?? '', /^Getting it ready \| \[Track 2\]/);
    await made.bot.client.destroy();
  });

  it('catches up with a change made while its answer was on its way to Discord', async () => {
    const made = await fakeBot();
    const tracks = await addTracks(made.store, 2);
    await made.queue.add(
      '100000000000000001',
      tracks.map((track) => track.id),
      'end',
      null,
    );
    await made.players.get('100000000000000001').play();
    made.media.finish(180_000);
    await flush();
    // /skip answers "Getting it ready"; Discord takes its time to show the answer, and meanwhile the next track (in the
    // cache, the usual case with the prefetch) starts.
    const asked = interaction('command', 'skip');
    const answer = asked.interaction.editReply;
    let arrive = (): void => {};
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    let first = true;
    asked.interaction.editReply = async (payload: unknown) => {
      if (first) {
        first = false;
        await arrived;
      }
      return answer(payload);
    };
    const answering = handlers(made.bot).onCommand(asked.interaction);
    await flush();
    made.media.finish(180_000, true);
    await flush();
    arrive();
    await answering;
    assert.match(asked.shown.at(-1)?.text ?? '', /^Getting it ready \| \[Track 2\]/);
    // The card says what plays now, with Pause, rather than "Getting it ready" until the track ends.
    await made.clock.advance(0);
    assert.match(asked.shown.at(-1)?.text ?? '', /^Playing now \| \[Track 2\]/);
    assert.match(asked.shown.at(-1)?.text ?? '', /\[Pause jukecord:pause:en\]/);
    await made.bot.client.destroy();
  });
});

describe('the alerts channel in Discord', () => {
  it('shows it to the person alone, and lets only managers choose it', async () => {
    const { bot } = await fakeBot();
    const shown = interaction('command', 'alerts', { sub: 'show' }, { manage: true });
    await handlers(bot).onCommand(shown.interaction);
    assert.equal(shown.shown[0]?.ephemeral, true);
    assert.equal(shown.shown[0]?.text, 'Alerts channel | jukecord does not tell this server about trouble');
    const refused = interaction('command', 'alerts', { sub: 'clear' }, { locale: 'ko' });
    await handlers(bot).onCommand(refused.interaction);
    assert.equal(refused.shown.at(-1)?.ephemeral, true);
    assert.equal(refused.shown.at(-1)?.text, kept('서버 관리 권한이 있어야 알림 채널을 정할⍽수⍽있음'));
    await bot.client.destroy();
  });

  it("posts an alert in the server's language once Discord is there, trouble in a problem's colour", async () => {
    const { bot } = await fakeBot();
    const sent: { embeds: { toJSON(): { description?: string; color?: number } }[] }[] = [];
    const channel = { isSendable: () => true, send: async (payload: (typeof sent)[number]) => sent.push(payload) };
    (bot.client.guilds.cache as unknown as Map<string, unknown>).set('100000000000000001', {
      id: '100000000000000001',
      preferredLocale: 'ko',
      channels: { cache: new Map([['600000000000000001', channel]]) },
    });
    // Just started: it waits for Discord before posting.
    const posting = bot.post('100000000000000001', '600000000000000001', {
      kind: 'disk',
      guildId: null,
      en: "The disk of jukecord's data has 812 MiB free",
      ko: 'jukecord 데이터 디스크에 남은 공간: 812 MiB',
    });
    await flush();
    assert.equal(sent.length, 0);
    bot.client.emit(Events.ClientReady as never, bot.client as never);
    await posting;
    const embed = sent[0]?.embeds[0]?.toJSON();
    assert.equal(embed?.description, 'jukecord 데이터 디스크에 남은 공간: 812 MiB');
    assert.equal(embed?.color, 0xd0473f);
    await bot.client.destroy();
  });

  it('waits for Discord with one listener, however many alerts wait (a full disk at the start, in every server)', async () => {
    const { bot } = await fakeBot();
    const sent: unknown[] = [];
    const channel = { isSendable: () => true, send: async (payload: unknown) => sent.push(payload) };
    const servers = Array.from({ length: 12 }, (_, index) => `1000000000000000${String(index + 10)}`);
    for (const id of servers)
      (bot.client.guilds.cache as unknown as Map<string, unknown>).set(id, {
        id,
        preferredLocale: 'en-US',
        channels: { cache: new Map([['600000000000000001', channel]]) },
      });
    const alert = { kind: 'disk' as const, guildId: null, en: 'The disk is nearly full', ko: '디스크가 거의 꽉 참' };
    const posting = servers.map((id) => bot.post(id, '600000000000000001', alert));
    await flush();
    // Twelve servers' alerts, one wait for Discord: Node warns from eleven listeners on (MaxListenersExceededWarning).
    assert.equal(bot.client.listenerCount(Events.ClientReady), 1);
    bot.client.emit(Events.ClientReady as never, bot.client as never);
    await Promise.all(posting);
    assert.equal(sent.length, 12);
    await bot.client.destroy();
  });
});
