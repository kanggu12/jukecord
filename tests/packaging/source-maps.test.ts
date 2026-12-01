/**
 * The panel's source maps: left out of the build the image, the programs and a checkout's install serve (1.9 MB that
 * every jukecord carried and served to anyone), kept by the build for working on the panel (npm run build -- --maps).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

// Builds the panel into `folder` (with the words given before it), as a person runs the script.
function build(folder: string, ...words: string[]) {
  return spawnSync(process.execPath, ['scripts/build-panel.ts', ...words, folder], { encoding: 'utf8' });
}

// Every file under a folder, by its path inside it (with forward slashes, on every system).
function files(folder: string): string[] {
  return (fs.readdirSync(folder, { recursive: true }) as string[])
    .filter((name) => fs.statSync(path.join(folder, name)).isFile())
    .map((name) => name.split(path.sep).join('/'))
    .sort();
}

describe("the panel's source maps", () => {
  it('are left out of a build unless asked for, with no link to one, and kept with --maps', () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-panel-'));
    const mapped = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-panel-maps-'));
    try {
      const made = build(plain);
      assert.equal(made.status, 0, made.stderr);
      // No map, and nothing in the script or the stylesheet that sends a browser looking for one.
      assert.deepEqual(
        files(plain).filter((name) => name.endsWith('.map')),
        [],
      );
      for (const name of ['app.js', 'style.css'])
        assert.doesNotMatch(fs.readFileSync(path.join(plain, name), 'utf8'), /sourceMappingURL/, name);
      const withMaps = build(mapped, '--maps');
      assert.equal(withMaps.status, 0, withMaps.stderr);
      // Asked for: both maps, each linked from its file, and every other file the same as without them.
      assert.deepEqual(
        files(mapped).filter((name) => name.endsWith('.map')),
        ['app.js.map', 'style.css.map'],
      );
      assert.match(fs.readFileSync(path.join(mapped, 'app.js'), 'utf8'), /\/\/# sourceMappingURL=app\.js\.map\s*$/);
      assert.match(fs.readFileSync(path.join(mapped, 'style.css'), 'utf8'), /sourceMappingURL=style\.css\.map/);
      assert.deepEqual(
        files(mapped).filter((name) => !name.endsWith('.map')),
        files(plain),
      );
    } finally {
      fs.rmSync(plain, { recursive: true, force: true });
      fs.rmSync(mapped, { recursive: true, force: true });
    }
  });

  it('builds into a folder of its own only when it is empty, leaving one that is not as it was', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-panel-full-'));
    try {
      fs.writeFileSync(path.join(folder, 'keep.txt'), 'mine');
      const refused = build(folder);
      assert.equal(refused.status, 2);
      assert.match(refused.stderr, /is not empty/);
      assert.deepEqual(files(folder), ['keep.txt']);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  it('are not asked for by the image or the programs', () => {
    // The image's panel stage and the programs' build run the script with no words: no maps.
    const dockerfile = fs.readFileSync('deploy/docker/Dockerfile', 'utf8');
    assert.match(dockerfile, /&& node scripts\/build-panel\.ts\n/);
    assert.doesNotMatch(dockerfile, /--maps/);
    const bundle = fs.readFileSync('scripts/bundle.ts', 'utf8');
    assert.match(bundle, /run\(process\.execPath, \['scripts\/build-panel\.ts'\]\)/);
    assert.doesNotMatch(bundle, /--maps/);
  });
});
