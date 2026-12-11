/**
 * Which parts of src load which at run time. The inner parts (the store, the player, the media, the bus, the
 * settings...) never load a way in (the web server, the bot, the command line, a split's roles) nor the actions,
 * which the ways in offer: a split's services each load only what they run, a test of the store needs no web server,
 * and a change to a way in cannot reach under the parts it stands on. A refusal is src/app/errors.ts, which the inner
 * parts may throw without the actions. Types are erased before Node runs the code, so an import of types alone loads
 * nothing and is not counted.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// The repository's folder, and its src.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = path.join(root, 'src');

// An import or a re-export from a relative path: whether it is of types alone, its names, and the path.
const IMPORT = /^(?:import|export)\s+(type\s+)?(?:(\{[^}]*\})|([\w*][^;]*?))\s+from\s+'(\.[^']+)'/gms;

// The files a module loads when it runs: its relative imports, less those of types alone.
function loads(file: string): string[] {
  const text = fs.readFileSync(file, 'utf8');
  const found: string[] = [];
  for (const match of text.matchAll(IMPORT)) {
    // "import type { ... }": erased.
    if (match[1]) continue;
    const names = match[2];
    if (names !== undefined) {
      // "import { type A, type B }": erased too, every name being a type's.
      const each = names
        .slice(1, -1)
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean);
      if (each.length > 0 && each.every((name) => name.startsWith('type '))) continue;
    }
    found.push(path.resolve(path.dirname(file), match[4] ?? ''));
  }
  return found;
}

// Every file under a folder of src, or the file itself.
function filesOf(part: string): string[] {
  const at = path.join(src, part);
  if (!fs.statSync(at).isDirectory()) return [at];
  return fs
    .readdirSync(at, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts'))
    .map((name) => path.join(at, name));
}

// What running a part loads, all the way down, each with the file that first led to it (for the message).
function loadedBy(part: string): Map<string, string> {
  const seen = new Map<string, string>();
  const waiting = filesOf(part).map((file) => [file, file] as const);
  while (waiting.length > 0) {
    const [file, from] = waiting.pop() ?? ['', ''];
    // Each file once; a path to something other than a .ts file of src (a package's) is not followed.
    if (seen.has(file) || !file.endsWith('.ts') || !fs.existsSync(file)) continue;
    seen.set(file, from);
    for (const next of loads(file)) waiting.push([next, file]);
  }
  return seen;
}

// The ways in, and the actions they offer: what no inner part loads.
const OUTER = ['app/actions.ts', 'web/', 'discord/', 'cli/', 'roles/', 'main.ts', 'launcher.ts'];

// The inner parts.
const INNER = ['util', 'core', 'store', 'media', 'cache', 'metrics', 'bus', 'settings', 'auth'];

describe('the parts of src', () => {
  for (const part of INNER) {
    it(`keeps ${part} from loading a way in or the actions`, () => {
      const loaded = loadedBy(part);
      // Each outer file it reaches, with the inner file that imports it.
      const reached = [...loaded]
        .map(([file, from]) => [path.relative(src, file).split(path.sep).join('/'), from] as const)
        .filter(([name]) => OUTER.some((outer) => (outer.endsWith('/') ? name.startsWith(outer) : name === outer)))
        .map(([name, from]) => `${name} (from ${path.relative(root, from)})`);
      assert.deepEqual(reached, []);
    });
  }

  it('reads an import of types alone as loading nothing, and a re-export as loading', () => {
    // The rule above holds only if the reading does: each kind of import, in a file of its own.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-layers-'));
    try {
      const file = path.join(dir, 'a.ts');
      fs.writeFileSync(
        file,
        [
          "import type { A } from './types-only.ts';",
          "import { type B, type C } from './types-inline.ts';",
          "import { type D, e } from './mixed.ts';",
          "import f from './default.ts';",
          "export { g } from './again.ts';",
        ].join('\n'),
      );
      assert.deepEqual(
        loads(file).map((name) => path.basename(name)),
        ['mixed.ts', 'default.ts', 'again.ts'],
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
