/**
 * The programs jukecord runs (media/process.ts) as jukecord stops: every one still running is ended with its whole
 * process group (what it started too, which ignores a polite stop), the stop waits until each has exited, and one
 * started while jukecord stops is ended at once. Each runs in a group of its own, which jukecord's own end does not
 * reach: a yt-dlp left running went on writing into the cache of a jukecord that was gone. A file of its own: once
 * jukecord stops here, every program started after is ended.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';
import { endPrograms, watch } from '../../src/media/process.ts';

// A program as yt-dlp downloading is: in a process group of its own, deaf to SIGTERM, with a child of its own (as
// yt-dlp starts ffmpeg) that waits as long; both wait for a minute, far longer than the test.
function stubborn() {
  const script = [
    "process.on('SIGTERM', () => {});",
    "require('node:child_process').spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); setTimeout(() => {}, 60000)\"], { stdio: 'ignore' });",
    'setTimeout(() => {}, 60000);',
  ].join(' ');
  return spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
}

// Whether a process group still has a process in it.
function groupLives(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Whether a group is gone within a while: a process killed with its group is gone at once, but the system takes a moment
// to clear the entry of one whose parent went first (a busy machine, a longer one).
async function groupGone(pid: number): Promise<boolean> {
  const until = Date.now() + 10_000;
  while (groupLives(pid)) {
    if (Date.now() > until) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return true;
}

describe('the programs as jukecord stops', () => {
  it('ends every one still running with its whole group, waits for them, and ends one started after at once', {
    skip: process.platform === 'win32' && 'Windows has no process groups',
  }, async () => {
    const child = stubborn();
    const pid = child.pid;
    assert.ok(pid !== undefined);
    const watched = watch(child, 'yt-dlp');
    // Its own child started, as yt-dlp's ffmpeg is by the time a download runs.
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(groupLives(pid), true);
    await endPrograms();
    // Ended as a cancel is, and nothing of its group is left.
    await assert.rejects(watched, /yt-dlp cancelled/);
    assert.equal(await groupGone(pid), true);
    // One started while jukecord stops (a lookup that got its place just now) is ended at once.
    const late = stubborn();
    const latePid = late.pid;
    assert.ok(latePid !== undefined);
    await assert.rejects(watch(late, 'yt-dlp'), /yt-dlp cancelled/);
    assert.equal(await groupGone(latePid), true);
  });
});
