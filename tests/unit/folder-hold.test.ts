/**
 * One jukecord per data folder (src/folder-hold.ts): a second one is refused, naming the folder and the one that runs
 * there; a jukecord that starts while a restore holds the folder waits for it; the hold goes with its holder.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { FolderHeld, HOLD_FILE, holdDataFolder } from '../../src/folder-hold.ts';

const folders: string[] = [];
after(() => {
  for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true });
});
function folder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-hold-'));
  folders.push(dir);
  return dir;
}

describe('a data folder’s hold', () => {
  it('refuses a second jukecord, naming the folder and the one that runs there, until the first lets go', async () => {
    const dir = folder();
    const first = await holdDataFolder(dir, { what: 'jukecord', listen: '127.0.0.1:8795' });
    try {
      await assert.rejects(
        holdDataFolder(dir, { what: 'jukecord', listen: '127.0.0.1:8797' }, { wait: true }),
        (error) =>
          error instanceof FolderHeld &&
          error.folder === dir &&
          error.holder?.pid === process.pid &&
          error.message ===
            `another jukecord (pid ${process.pid}, on 127.0.0.1:8795) runs on the data folder ${dir}: stop it, or give this one a data folder of its own (JUKECORD_DATA_DIR) and a port of its own (JUKECORD_PORT)`,
      );
    } finally {
      first.release();
    }
    // Let go: the next one takes it.
    const second = await holdDataFolder(dir, { what: 'jukecord' });
    second.release();
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, HOLD_FILE)).mode & 0o777, 0o600);
  });

  it('keeps a jukecord that starts during a restore waiting until the restore is over, and says so once', async () => {
    const dir = folder();
    const restore = await holdDataFolder(dir, { what: 'restore' });
    const said: unknown[] = [];
    let started = false;
    const starting = holdDataFolder(
      dir,
      { what: 'jukecord' },
      { wait: true, everyMs: 20, said: (who) => said.push(who) },
    ).then((hold) => {
      started = true;
      return hold;
    });
    // Still waiting while the restore holds the folder: a few tries' worth.
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(started, false);
    restore.release();
    const hold = await starting;
    hold.release();
    assert.equal(said.length, 1);
    // A restore is refused while a jukecord runs, not kept waiting.
    const running = await holdDataFolder(dir, { what: 'jukecord' });
    try {
      await assert.rejects(holdDataFolder(dir, { what: 'restore' }), FolderHeld);
    } finally {
      running.release();
    }
  });
});
