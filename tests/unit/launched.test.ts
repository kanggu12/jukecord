/**
 * jukecord stops when the programs' launcher that started it is gone (src/launched.ts): its channel to the launcher
 * closes, whether before jukecord can stop or after. Without a channel nothing changes.
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { watchLauncher } from '../../src/launched.ts';

// A process as watchLauncher sees it: a channel (or none), whose closing is the 'disconnect' event.
function processWith(channel: boolean) {
  const proc = new EventEmitter() as EventEmitter & { channel?: { unref: () => void }; unrefs: number };
  proc.unrefs = 0;
  if (channel) proc.channel = { unref: () => (proc.unrefs += 1) };
  return proc;
}

describe('a jukecord the launcher started', () => {
  it('stops when the launcher is gone, after its stop is set up', () => {
    const proc = processWith(true);
    const watch = watchLauncher(proc);
    let stops = 0;
    watch.onGone(() => (stops += 1));
    assert.equal(stops, 0);
    proc.emit('disconnect');
    assert.equal(stops, 1);
    // The channel does not keep jukecord running by itself.
    assert.equal(proc.unrefs, 1);
  });

  it('stops once it can, when the launcher went while it started', () => {
    // A launcher killed a moment into the start, before jukecord could stop: remembered, and the stop runs at once.
    const proc = processWith(true);
    const watch = watchLauncher(proc);
    proc.emit('disconnect');
    let stops = 0;
    watch.onGone(() => (stops += 1));
    assert.equal(stops, 1);
  });

  it('ends a wait at once when the launcher goes, or went before it', () => {
    const proc = processWith(true);
    const watch = watchLauncher(proc);
    let ends = 0;
    const waited = watch.whileWaiting(() => (ends += 1));
    proc.emit('disconnect');
    assert.equal(ends, 1);
    waited();
    watch.whileWaiting(() => (ends += 1));
    assert.equal(ends, 2);
  });

  it('is not ended between a wait and the moment it can stop: it stops then', () => {
    const proc = processWith(true);
    const watch = watchLauncher(proc);
    let ends = 0;
    let stops = 0;
    watch.whileWaiting(() => (ends += 1))();
    // The launcher goes while the database is brought up to date, say.
    proc.emit('disconnect');
    assert.deepEqual([ends, stops], [0, 0]);
    watch.onGone(() => (stops += 1));
    assert.deepEqual([ends, stops], [0, 1]);
  });

  it('changes nothing for a jukecord with no launcher channel', () => {
    // By hand, in a container, under a service manager, or the Windows launcher's loop.
    const proc = processWith(false);
    const watch = watchLauncher(proc);
    let stops = 0;
    watch.onGone(() => (stops += 1));
    proc.emit('disconnect');
    assert.equal(stops, 0);
  });
});
