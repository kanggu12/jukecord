/**
 * A .env saved with a byte-order mark (an editor's "UTF-8 with BOM", Windows PowerShell 5.1's Set-Content -Encoding
 * utf8), as the release's launchers hand it to Node.js (--env-file): Node.js reads the mark as part of the first name,
 * so "﻿JUKECORD_PORT" was set and JUKECORD_PORT was not, and the launchers refused such a file that Compose reads
 * as it is. Read here as Compose reads it: the value goes under the name without the mark, before anything reads the
 * environment. The server (src/main.ts) and the command (src/cli/main.ts) import this file right after the check of
 * Node's version; the Windows launcher's preload (deploy/bundle/defaults.cjs) does the same before its defaults.
 *
 * It imports nothing, so that importing it runs it before every module after it.
 */

/** The byte-order mark, as a character at the start of the first name Node.js read from the file. */
const MARK = '﻿';

/**
 * Puts each value whose name starts with the mark under the name without it, and takes the marked name away. A name
 * the environment already gives keeps its value: the environment wins over .env, as Node.js has it for every name.
 */
export function unmarkEnvironment(env: NodeJS.ProcessEnv = process.env): void {
  for (const key of Object.keys(env)) {
    // Only names Node.js read with the mark before them (one at most: the file's first).
    if (!key.startsWith(MARK)) continue;
    const name = key.slice(MARK.length);
    // The environment's own value stays, as it would over a line without the mark (an empty one too).
    if (env[name] === undefined) env[name] = env[key];
    // Gone, so nothing jukecord runs (yt-dlp, FFmpeg) is handed a name no one set.
    delete env[key];
  }
}

// This process's own environment, as soon as the file is imported.
unmarkEnvironment();
