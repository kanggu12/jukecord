// .env as Node.js will read it, checked by the Windows launcher (jukecord.cmd) before anything reads it. A line Node.js
// would read otherwise than written puts the data in a folder nobody named, or loses a setting without a word: a #
// inside a value (Node.js ends the value there, a secret cut short), a ~ or a $HOME in a path (nothing expands them),
// spaces alone after the = (the next line becomes the value), a file saved as UTF-16 (Windows PowerShell 5 writes one
// with >) or with a byte-order mark before its first setting (an editor's "UTF-8 with BOM"). Each such line is said by
// its number with what to change, and the launcher stops (exit 2). A line read as written that may not be what was
// meant (a Windows path in double quotes, where \n is a line break) is said the same way, and nothing stops. This is
// the reader of the launcher for Linux and macOS (envfile in deploy/bundle/jukecord, in awk) line for line, in the same
// words; a test runs both on the same files. scripts/bundle.ts puts this file in each Windows program's lib folder.
//
//   node envfile.cjs <.env>
'use strict';

const fs = require('node:fs');

const file = process.argv[2] ?? '.env';

/** Each line of a .env file's bytes that Node.js would read otherwise than written, as "line N: why". */
function misread(bytes) {
  // One character a byte, as awk reads the file in the C locale: a byte-order mark and UTF-16 are found by their bytes.
  const lines = bytes.toString('latin1').split('\n');
  // A line break at the end starts no line of its own, for awk.
  if (lines.at(-1) === '') lines.pop();
  const said = [];
  const problem = (at, why) => said.push(`line ${at}: ${why}`);
  // A line read as written that may not be what was meant, said the same way but marked with ~: nothing stops.
  const note = (at, why) => said.push(`~ line ${at}: ${why}`);
  // Whether a value looks like a Windows path, also after sqlite: in a database address: a drive letter (D:\), a share
  // (\\nas), or a backslash Node.js keeps as it is (any but the one of \n).
  const windowsish = (value) => {
    const place = value.replace(/^sqlite:/, '');
    return /^[A-Za-z]:[\\/]/.test(place) || place.startsWith('\\\\') || /\\[^n]/.test(place) || place.endsWith('\\');
  };
  // Spaces and tabs off both ends.
  const trim = (text) => text.replace(/^[ \t]+/, '').replace(/[ \t]+$/, '');
  // What Node.js does not expand in a path (a value that starts with ~, $, / or ., also after sqlite: in a database
  // address): ~ for the home folder, and $NAME or ${NAME}. jukecord would make folders of those names instead.
  const unexpanded = (at, key, value) => {
    const place = value.replace(/^sqlite:/, '');
    if (place.startsWith('~')) {
      problem(
        at,
        `~ is not expanded in ${key}: write the whole path, or put the value in single quotes when the ~ is part of it`,
      );
    } else if (/^[$/.]/.test(place) && /\$[{A-Za-z_]/.test(place)) {
      problem(
        at,
        `$ is not expanded in ${key}: write the whole path, or put the value in single quotes when the $ is part of it`,
      );
    }
  };
  // The line a value in double quotes opened when it runs over several lines (0: none), and the setting's name.
  let opened = 0;
  let name = '';
  // Whether the first line began with a byte-order mark.
  let marked = false;
  for (const [index, whole] of lines.entries()) {
    const at = index + 1;
    // A carriage return before the line break (a file saved on Windows) is not part of the line.
    let line = whole.replace(/\r$/, '');
    // The rest of a value in double quotes that runs over several lines, up to the closing quote.
    if (opened) {
      if (line.includes('"')) opened = 0;
      continue;
    }
    if (at === 1) {
      // UTF-16, as Windows PowerShell 5 writes a file with >: Node.js does not read it, and nothing after it is read.
      if (line.startsWith('\xff\xfe') || line.startsWith('\xfe\xff')) {
        problem(at, 'the file is saved as UTF-16: save it as UTF-8');
        return said;
      }
      // A byte-order mark: Node.js reads it as part of the first name, which then names nothing.
      if (line.startsWith('\xef\xbb\xbf')) {
        line = line.slice(3);
        marked = true;
      }
    }
    // Blank lines and comments.
    if (/^[ \t]*$/.test(line) || /^[ \t]*#/.test(line)) continue;
    let rest = line.replace(/^[ \t]+/, '');
    // export before the name, as a shell script has it.
    if (/^export[ \t]+[A-Za-z_]/.test(rest)) rest = rest.replace(/^export[ \t]+/, '');
    const named = /^[A-Za-z_][A-Za-z0-9_.-]*/.exec(rest);
    if (!named) {
      problem(at, 'it is not NAME=value');
      continue;
    }
    name = named[0];
    rest = rest.slice(name.length).replace(/^[ \t]+/, '');
    // NAME=value only: Node.js leaves NAME: value out (Compose takes it).
    const sign = rest.charAt(0);
    if (sign === ':') {
      problem(at, `jukecord reads NAME=value only: write ${name}= in place of ${name}:`);
      continue;
    }
    if (sign !== '=') {
      problem(at, 'it is not NAME=value');
      continue;
    }
    if (marked && at === 1) {
      problem(
        at,
        `the file starts with a byte-order mark, which hides ${name} from jukecord: save it as UTF-8 without one`,
      );
    }
    const raw = rest.slice(1);
    const text = raw.replace(/^[ \t]+/, '');
    // Nothing after the =: empty, which counts as unset. Spaces alone: Node.js reads the next line as the value.
    if (text === '') {
      if (raw !== '') {
        problem(
          at,
          `${name}= has only spaces after it, which makes jukecord read the next line as its value: remove them`,
        );
      }
      continue;
    }
    const first = text.charAt(0);
    // In single quotes: as written.
    if (first === "'") {
      if (!text.slice(1).includes("'")) problem(at, `the quote that opens the value of ${name} is not closed`);
      continue;
    }
    // In double quotes, perhaps over several lines.
    if (first === '"') {
      const body = text.slice(1);
      const end = body.indexOf('"');
      if (end === -1) {
        opened = at;
        continue;
      }
      const value = body.slice(0, end);
      // A quote inside the value written \", as Compose takes it, with the closing quote of the value further on:
      // Node.js ends the value at it. A value that only ends with a backslash ("D:\music\", a Windows folder) is read
      // as written.
      if (value.endsWith('\\') && body.slice(end + 1).includes('"')) {
        problem(at, `jukecord would end the value of ${name} at the \\": put the value in single quotes`);
      }
      // \n in double quotes is a line break to Node.js, which a Windows folder may hold ("D:\new folder"): said of a
      // value that looks like a path, without stopping, since a value over two lines can be meant.
      if (value.includes('\\n') && windowsish(value)) {
        note(
          at,
          `jukecord reads \\n in the value of ${name} as a line break: write a Windows path unquoted or in single quotes`,
        );
      }
      unexpanded(at, name, value);
      continue;
    }
    // In backticks: Node.js reads them as quotes.
    if (first === '`') {
      problem(at, `jukecord would read the value of ${name} without its backticks: put it in single quotes`);
      continue;
    }
    // Not quoted. Node.js ends the value at any #; a # after a space is the comment the guide means.
    const spaced = text.indexOf(' #');
    const meant = trim(spaced === -1 ? text : text.slice(0, spaced));
    const hashed = text.indexOf('#');
    const read = trim(hashed === -1 ? text : text.slice(0, hashed));
    if (read !== meant) {
      problem(
        at,
        `jukecord would end the value of ${name} at the #: put a space before a comment, or the value in single quotes when the # is part of it`,
      );
    }
    unexpanded(at, name, read);
  }
  // A double quote never closed: Node.js takes it as written, from the quote on.
  if (opened) problem(opened, `the quote that opens the value of ${name} is not closed`);
  return said;
}

// The bytes, as Node.js's --env-file gets them: no decoding that would take a mark away.
const said = misread(fs.readFileSync(file));
// The lines that stop the launcher, and the ones it only says (marked with ~), each under its own heading.
const problems = said.filter((line) => !line.startsWith('~ '));
const notes = said.filter((line) => line.startsWith('~ ')).map((line) => line.slice(2));
if (problems.length > 0) {
  process.stderr.write(`jukecord: some lines of ${file} would not be read as written:\n`);
  for (const problem of problems) process.stderr.write(`- ${problem}\n`);
  process.exitCode = 2;
}
if (notes.length > 0) {
  process.stderr.write(`jukecord: some lines of ${file} may not be read as meant:\n`);
  for (const line of notes) process.stderr.write(`- ${line}\n`);
}
