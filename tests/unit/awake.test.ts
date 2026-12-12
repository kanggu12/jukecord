/**
 * A Mac stays awake while a server plays (src/app/awake.ts): one hold for all of them, from the first that plays to the
 * last that stops, and none anywhere but on macOS.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Awake } from '../../src/app/awake.ts';
import { Bus } from '../../src/core/bus.ts';
import type { PlayerSnapshot, PlayerStatus } from '../../src/core/player.ts';
import { createLogger } from '../../src/log.ts';

const log = createLogger({ level: 'error', sinks: [] });

// The watch on a bus of its own, with the holds counted instead of taken.
function setup(platform: NodeJS.Platform) {
  const bus = new Bus();
  const held = { now: 0, ever: 0 };
  const awake = new Awake({
    bus,
    log,
    platform,
    hold: () => {
      held.now += 1;
      held.ever += 1;
      return () => {
        held.now -= 1;
      };
    },
  });
  awake.start();
  // Only what is read of a snapshot.
  const says = (guildId: string, status: PlayerStatus) => bus.emit('player', { guildId, status } as PlayerSnapshot);
  return { awake, bus, held, says };
}

describe('a Mac while music plays', () => {
  it('is kept awake from the first server that plays to the last that stops, with one hold', () => {
    const { held, says } = setup('darwin');
    says('1', 'idle');
    assert.equal(held.now, 0);
    // A track getting ready counts: nothing lets the Mac sleep between two tracks.
    says('1', 'loading');
    says('1', 'playing');
    says('2', 'playing');
    says('1', 'loading');
    assert.deepEqual(held, { now: 1, ever: 1 });
    says('1', 'paused');
    assert.equal(held.now, 1);
    says('2', 'idle');
    assert.equal(held.now, 0);
    // Playing on takes a new one.
    says('1', 'playing');
    assert.deepEqual(held, { now: 1, ever: 2 });
  });

  it('may sleep once jukecord stops, whatever the players say after', () => {
    const { awake, held, says } = setup('darwin');
    says('1', 'playing');
    awake.stop();
    assert.equal(held.now, 0);
    says('1', 'playing');
    assert.deepEqual(held, { now: 0, ever: 1 });
  });
});

describe('any other system while music plays', () => {
  it('is left to its own settings', () => {
    for (const platform of ['linux', 'win32'] as const) {
      const { bus, held, says } = setup(platform);
      says('1', 'playing');
      assert.equal(held.ever, 0, platform);
      assert.equal(bus.listenerCount('player'), 0, platform);
    }
  });
});
