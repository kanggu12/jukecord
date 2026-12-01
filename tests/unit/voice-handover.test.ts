/**
 * A bot's voice connections as jukecord stops. One that stops because another jukecord acts now (a core whose lease
 * went unrenewed) closes them without telling Discord the bot left: the jukecord that acts shares the bot, and may be
 * in those channels with it already; a word of leaving would pull it out of them. One that stops as jukecord stops
 * leaves them as before. Discord's voice connections are stood in for by ones that record how they were closed, and
 * the bot never logs in (tests/support/discord.ts): nothing reaches Discord.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { VoiceConnectionStatus } from '@discordjs/voice';
import { fakeBot, GUILD } from '../support/discord.ts';

// A voice connection as the voice manager keeps one, recording whether each close told Discord: the library's
// destroy(adapterAvailable) sends the bot's leaving through the gateway unless it is told not to.
function connection() {
  const told: boolean[] = [];
  const kept = {
    state: { status: VoiceConnectionStatus.Ready as VoiceConnectionStatus },
    destroy(adapterAvailable = true): void {
      told.push(adapterAvailable);
      kept.state = { status: VoiceConnectionStatus.Destroyed };
    },
  };
  return { kept, told };
}

// An output as the voice manager keeps one, for the player it leaves (never attached here: nothing plays).
const OUTPUT = { name: 'voice', start: () => {}, pause: () => {}, resume: () => {}, stop: () => {} };

// A bot in a voice channel of the server, with a connection that records how it was closed.
async function inVoice() {
  const { bot } = await fakeBot();
  const { kept, told } = connection();
  (bot.voice as unknown as { joined: Map<string, unknown> }).joined.set(GUILD, {
    connection: kept,
    output: OUTPUT,
    channelId: '200000000000000001',
    name: 'Lounge',
  });
  return { bot, told };
}

describe('a bot’s voice connections as jukecord stops', () => {
  it('are closed without a word to Discord when another jukecord acts now', async () => {
    const { bot, told } = await inVoice();
    await bot.stop({ handOver: true });
    assert.deepEqual(told, [false]);
  });

  it('are left as before when jukecord stops', async () => {
    const { bot, told } = await inVoice();
    await bot.stop();
    assert.deepEqual(told, [true]);
  });
});
