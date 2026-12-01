/**
 * What the bot answers when the database does not answer, or refuses a request, with made-up interactions (nothing
 * reaches Discord): the API's rule, in the person's language, to the person alone. Before, a command's failure there
 * was "Something went wrong", and a failure of reading who asked (outside the command's try) left Discord saying the
 * application did not respond.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ConnectionError } from '../../src/store/network.ts';
import { StoreError } from '../../src/store/sql.ts';
import { fakeBot, handlers, interaction } from '../support/discord.ts';
import { flush } from '../support/fakes.ts';
import { addTracks } from '../support/store.ts';

const GUILD = '100000000000000001';
// A card's text with its no-break spaces as plain ones (core/say.ts together() keeps "a moment" on one line).
const plain = (text: string | undefined) => text?.replaceAll(String.fromCharCode(0xa0), ' ');
// What a server out of reach gives, as the executors say it.
const down = () => new ConnectionError('db.example.internal:5432 did not answer in time', true);

describe('the bot, when the database does not answer or refuses', () => {
  it('says the database does not answer when who asks cannot be read, to the person alone', async () => {
    const { bot, store } = await fakeBot();
    // The server's DJ role, read for every command and key.
    store.settings.get = async () => {
      throw down();
    };
    const asked = interaction('command', 'queue');
    await handlers(bot).onCommand(asked.interaction);
    assert.equal(asked.shown.at(-1)?.ephemeral, true);
    assert.equal(plain(asked.shown.at(-1)?.text), 'The database does not answer; try again in a moment');
    const pressed = interaction('button', 'jukecord:pause:en');
    await handlers(bot).onButton(pressed.interaction);
    assert.deepEqual(
      pressed.shown.map((shown) => [shown.kind, shown.ephemeral, plain(shown.text)]),
      [['reply', true, 'The database does not answer; try again in a moment']],
    );
    // In Korean for a Korean Discord.
    const korean = interaction('command', 'queue', {}, { locale: 'ko' });
    await handlers(bot).onCommand(korean.interaction);
    assert.equal(plain(korean.shown.at(-1)?.text), '데이터베이스가 응답하지 않음: 잠시 뒤 다시 시도하세요');
    await bot.client.destroy();
  });

  it('says the database does not answer when a command meets it, and what is wrong for a refusal of the data', async () => {
    const { bot, store, queue, players, media, actions } = await fakeBot();
    const tracks = await addTracks(store, 2);
    await queue.add(
      GUILD,
      tracks.map((track) => track.id),
      'end',
      null,
    );
    await players.get(GUILD).play();
    media.finish(180_000);
    await flush();
    // The queue is read from the database, which does not answer.
    store.queue.list = async () => {
      throw down();
    };
    const asked = interaction('command', 'queue');
    await handlers(bot).onCommand(asked.interaction);
    assert.equal(plain(asked.shown.at(-1)?.text), 'The database does not answer; try again in a moment');
    // A request the data does not allow, said as the API says it (not as jukecord's own fault).
    actions.history = async () => {
      throw new StoreError('that history entry is gone');
    };
    const history = interaction('command', 'history');
    await handlers(bot).onCommand(history.interaction);
    assert.equal(plain(history.shown.at(-1)?.text), 'That history entry is gone');
    await bot.client.destroy();
  });
});
