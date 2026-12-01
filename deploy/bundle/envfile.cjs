// .env as Node.js reads it, checked by the Windows launcher (jukecord.cmd) before anything reads it: a file saved as
// UTF-16 (Windows PowerShell 5 writes one with >) or with a byte-order mark (an editor's "UTF-8 with BOM") hides
// settings from Node.js, which reads neither, and jukecord would run without them, its data perhaps elsewhere. Said
// with what to change, in the words the launcher for Linux and macOS uses (envfile in deploy/bundle/jukecord), and the
// launcher stops (exit 2). scripts/bundle.ts puts this file in each Windows program's lib folder.
//
//   node envfile.cjs <.env>
'use strict';

const fs = require('node:fs');

const file = process.argv[2] ?? '.env';
// The bytes, as Node.js's --env-file gets them: no decoding that would take a mark away.
const bytes = fs.readFileSync(file);
const problems = [];
if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
  problems.push('line 1: the file is saved as UTF-16: save it as UTF-8');
} else if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
  // The mark hurts only a setting on the first line, whose name it becomes part of: a comment there is no setting.
  const first = bytes.subarray(3).toString('utf8').split(/\r?\n/)[0] ?? '';
  const setting = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_.-]*)[ \t]*=/.exec(first);
  if (setting) {
    problems.push(
      `line 1: the file starts with a byte-order mark, which hides ${setting[1]} from jukecord: save it as UTF-8 without one`,
    );
  }
}
if (problems.length > 0) {
  process.stderr.write(`jukecord: some lines of ${file} would not be read as written:\n`);
  for (const problem of problems) process.stderr.write(`- ${problem}\n`);
  process.exitCode = 2;
}
