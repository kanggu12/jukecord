/**
 * The Node.js jukecord needs, checked before anything else runs: the server (src/main.ts) and the command
 * (src/cli/main.ts) import this file first, so an older Node.js is told so in one sentence and stops, instead of running
 * until something it lacks fails in a way nobody can tell from a bug (Node 22 strips the types too, and ran from source
 * without a word).
 *
 * It imports nothing: a module's own imports run before it, and this one must run before every other.
 */

/** The oldest Node.js jukecord runs on, as package.json's engines says (a test keeps the two the same). */
export const NODE_NEEDED = '24.11.0';

/** Whether a Node.js version ("22.23.4") is `needed` or newer, compared part by part as numbers. */
export function nodeIsEnough(version: string, needed: string = NODE_NEEDED): boolean {
  // "v24.11.1" and "24.11.1" alike; a part that is not a number (a nightly's suffix) counts as 0.
  const have = version
    .replace(/^v/, '')
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0);
  const want = needed.split('.').map((part) => Number.parseInt(part, 10) || 0);
  for (let index = 0; index < want.length; index += 1) {
    const a = have[index] ?? 0;
    const b = want[index] ?? 0;
    // The first part that differs decides.
    if (a !== b) return a > b;
  }
  return true;
}

/** The sentence for a Node.js that is too old: what jukecord needs, what this is, and where a newer one is. */
export function tooOld(version: string): string {
  // The needed version without its zero patch, as the guides write it ("24.11").
  const needed = NODE_NEEDED.replace(/\.0$/, '');
  return `jukecord needs Node.js ${needed} or newer; this is Node.js ${version.replace(/^v/, '')} (https://nodejs.org)`;
}

// Before anything else of jukecord runs: an older Node.js stops here, with code 1, the code of a start that failed.
if (!nodeIsEnough(process.versions.node)) {
  process.stderr.write(`${tooOld(process.versions.node)}\n`);
  process.exit(1);
}
