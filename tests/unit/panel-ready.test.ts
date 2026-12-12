/**
 * The player's keys and the playing card's head as the live connection comes and goes (panel/src/ready.ts). With the
 * connection gone the card said "Playing" with its clock running while the bar said "Reconnecting", and its keys took
 * presses that went nowhere; before the first state half the keys were off and half looked ready.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { Player } from '../../panel/src/api.ts';
import { commandKey, composing, headOf, liveAway, moveKey, playerReady, safariEngine } from '../../panel/src/ready.ts';

// A player's state as the snapshots carry it, with only what these rules read.
const player = (status: Player['status']) => ({ status });
// The live connection's states (panel/src/live.ts).
const statuses = ['connecting', 'open', 'closed', 'refused'];

describe('the playing card while the live connection is away', () => {
  it('says it reconnects, in the colour of a wait, never the state it last had', () => {
    for (const status of ['playing', 'paused', 'loading', 'idle'] as const) {
      for (const live of ['connecting', 'closed'] as const) {
        assert.deepEqual(headOf(player(status), live), { says: 'reconnecting', tone: 'pause' }, `${status} ${live}`);
      }
    }
    // Back, it says the player's state again, in its colour.
    assert.deepEqual(headOf(player('playing'), 'open'), { says: 'player', tone: 'play' });
    assert.deepEqual(headOf(player('paused'), 'open'), { says: 'player', tone: 'pause' });
    assert.deepEqual(headOf(player('loading'), 'open'), { says: 'player', tone: 'load' });
    assert.deepEqual(headOf(player('idle'), 'open'), { says: 'stopped', tone: 'idle' });
  });

  it('says it connects before the first state, and the refusal once refused for good', () => {
    assert.deepEqual(headOf(null, 'connecting'), { says: 'connecting', tone: 'pause' });
    assert.deepEqual(headOf(null, 'closed'), { says: 'connecting', tone: 'pause' });
    assert.deepEqual(headOf(null, 'refused'), { says: 'refused', tone: 'bad' });
    assert.deepEqual(headOf(player('playing'), 'refused'), { says: 'refused', tone: 'bad' });
  });

  it('is away only with a state shown and the connection not open', () => {
    for (const live of statuses) {
      assert.equal(liveAway(null, live), false, live);
      assert.equal(liveAway(player('playing'), live), live !== 'open', live);
    }
  });
});

describe('the keys that act on the player', () => {
  it('are on only once its state has come, and while the connection is up', () => {
    for (const live of statuses) {
      // Before the first state nothing is known to act on (Sound, Invite and the hearts looked ready then).
      assert.equal(playerReady(null, live), false, live);
      // After it, off while the connection is away (a press went to a jukecord that did not answer).
      assert.equal(playerReady(player('playing'), live), live === 'open', live);
    }
  });
});

describe("Play now's key in the add field", () => {
  it('is Cmd+Enter on a Mac, an iPad and an iPhone, by any name the browser gives them, and Ctrl+Enter elsewhere', () => {
    for (const platform of ['macOS', 'MacIntel', 'Macintosh', 'iPad', 'iPhone', ' macOS '])
      assert.equal(commandKey(platform), 'Cmd', platform);
    for (const platform of ['Windows', 'Win32', 'Linux x86_64', 'Android', 'Chrome OS', ''])
      assert.equal(commandKey(platform), 'Ctrl', platform);
  });
});

describe('the key that moves a queue row', () => {
  it('is named as the keyboard names it: Option on a Mac, Alt elsewhere', () => {
    for (const platform of ['macOS', 'MacIntel', 'iPad']) assert.equal(moveKey(platform), 'Option', platform);
    for (const platform of ['Windows', 'Linux x86_64', '']) assert.equal(moveKey(platform), 'Alt', platform);
  });
});

describe('a key that an input method took', () => {
  it('is the word it makes, by what either kind of browser says of it', () => {
    // Chrome and Firefox, while the word is being made.
    assert.equal(composing({ isComposing: true, keyCode: 229 }), true);
    // Safari, which has ended the word before it says the key.
    assert.equal(composing({ isComposing: false, keyCode: 229 }), true);
    // The same key once the word is made, and any other press.
    assert.equal(composing({ isComposing: false, keyCode: 13 }), false);
    assert.equal(composing({}), false);
  });

  it('is asked of the one function, by every file that reads Enter in a field', () => {
    const root = new URL('../../panel/src/', import.meta.url);
    for (const name of fs.readdirSync(root, { recursive: true }) as string[]) {
      if (!name.endsWith('.ts')) continue;
      const text = fs.readFileSync(new URL(name.split(path.sep).join('/'), root), 'utf8');
      // A test of its own misses what Safari says.
      if (name !== 'ready.ts') assert.doesNotMatch(text, /\.isComposing\b/, name);
      if (/\.key (===|!==) 'Enter'/.test(text)) assert.match(text, /\bcomposing\(/, name);
    }
  });
});

describe('Safari’s engine', () => {
  it('is told by the vendor the browser names', () => {
    assert.equal(safariEngine('Apple Computer, Inc.'), true);
    // Chrome and Edge, on a Mac too; Firefox names none.
    assert.equal(safariEngine('Google Inc.'), false);
    assert.equal(safariEngine(''), false);
  });
});
