#!/usr/bin/env node
// A stand-in for yt-dlp in tests: answers --version, -J lookups and audio downloads (-o -) from files named in the
// environment, so the media code can be run end to end without reaching any site.
//
//   FAKE_YTDLP_INFO   a JSON file printed for -J
//   FAKE_YTDLP_AUDIO  an audio file streamed to stdout for -o -, or copied for --output <file>
//   FAKE_YTDLP_FAIL   when set, print it as an error and exit 1 (a removed video, say)
//   FAKE_YTDLP_ARGS   when set, append the received arguments to this file, one run per line (to check the flags)
//   FAKE_YTDLP_VERSION  the version it says it is (2026.10.26 by default); one older than 2025.11.12 refuses
//                     --js-runtimes as such a yt-dlp does, with its usage and "no such option" (exit 2)
//   FAKE_YTDLP_HANG   when set, hang as yt-dlp does on a site that stops answering, deaf to SIGTERM and with a child of
//                     its own (as yt-dlp's ffmpeg), appending its process ID to this file; on a download, or with
//                     FAKE_YTDLP_HANG_ON=lookup on a lookup (-J). Both give up by themselves after a minute.
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const args = process.argv.slice(2);
if (process.env.FAKE_YTDLP_ARGS) fs.appendFileSync(process.env.FAKE_YTDLP_ARGS, `${JSON.stringify(args)}\n`);

const version = process.env.FAKE_YTDLP_VERSION ?? '2026.10.26';
if (args.includes('--version')) {
  process.stdout.write(`${version}\n`);
  process.exit(0);
}
// A yt-dlp from before --js-runtimes, as Debian's 2025.04.30 answers a run that names it.
if (version < '2025.11.12' && args.includes('--js-runtimes')) {
  process.stderr.write('Usage: yt-dlp [OPTIONS] URL [URL...]\n\nyt-dlp: error: no such option: --js-runtimes\n');
  process.exit(2);
}
// FAKE_YTDLP_FAIL_ONCE: fail the first run with this message (a marker file remembers the run), then work.
if (
  process.env.FAKE_YTDLP_FAIL_ONCE &&
  process.env.FAKE_YTDLP_MARKER &&
  !fs.existsSync(process.env.FAKE_YTDLP_MARKER)
) {
  fs.writeFileSync(process.env.FAKE_YTDLP_MARKER, 'failed once');
  process.stderr.write(`ERROR: ${process.env.FAKE_YTDLP_FAIL_ONCE}\n`);
  process.exit(1);
}
if (process.env.FAKE_YTDLP_FAIL) {
  // yt-dlp's errors start with "ERROR:" on stderr.
  process.stderr.write(`ERROR: ${process.env.FAKE_YTDLP_FAIL}\n`);
  process.exit(1);
}
// Hanging where it is told to: its ID written for the test, SIGTERM ignored, a child left waiting as long, and nothing
// else done until it gives up.
if (
  process.env.FAKE_YTDLP_HANG &&
  (process.env.FAKE_YTDLP_HANG_ON === 'lookup' ? args.includes('-J') : args.includes('--output'))
) {
  process.on('SIGTERM', () => {});
  spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setTimeout(() => {}, 60000)"], { stdio: 'ignore' });
  fs.appendFileSync(process.env.FAKE_YTDLP_HANG, `${process.pid}\n`);
  await new Promise((resolve) => setTimeout(resolve, 60_000));
  process.exit(1);
}
if (args.includes('-J')) {
  process.stdout.write(fs.readFileSync(process.env.FAKE_YTDLP_INFO ?? '', 'utf8'));
  process.exit(0);
}
const output = args.indexOf('--output');
if (output !== -1 && args[output + 1] === '-') {
  // Progress lines in the template's shape when one was asked for, the way yt-dlp prints them on stderr.
  const template = args.indexOf('--progress-template');
  if (template !== -1) {
    const total = fs.statSync(process.env.FAKE_YTDLP_AUDIO ?? '').size;
    for (const part of [0.25, 0.5, 1]) {
      process.stderr.write(`[jukecord-progress] ${Math.round(total * part)} ${total} NA\n`);
    }
  }
  // Stream the file like a download, and exit 0 once it is all written.
  fs.createReadStream(process.env.FAKE_YTDLP_AUDIO ?? '')
    .on('error', (error) => {
      process.stderr.write(`ERROR: ${error.message}\n`);
      process.exit(1);
    })
    .pipe(process.stdout);
} else if (output !== -1) {
  // A download into a file (--output <file>): the same audio, copied whole.
  fs.copyFileSync(process.env.FAKE_YTDLP_AUDIO ?? '', args[output + 1] ?? '');
} else {
  process.stderr.write(`ERROR: the fake yt-dlp does not know these arguments: ${args.join(' ')}\n`);
  process.exit(2);
}
