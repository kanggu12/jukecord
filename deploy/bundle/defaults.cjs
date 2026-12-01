// The Windows launcher's values for the settings it gives a default (jukecord.cmd, :default), put in place by Node.js
// itself once it has read .env: a setting that neither the environment nor .env gives a value takes the launcher's.
// A value of nothing or only spaces is none, as jukecord itself counts it: JUKECORD_DATA_DIR="" in .env was taken for
// a folder given, and jukecord kept its data under the folder it was started from (./data), where the next release
// did not find it. jukecord.cmd hands each value over as jukecord.default.<NAME> and runs every jukecord with
// --require of this file; the variables that carried them are taken out, so jukecord and the programs it runs never
// see them. scripts/bundle.ts puts this file in each Windows program's lib folder.
'use strict';

const fs = require('node:fs');
const util = require('node:util');

// The start of the names of the variables that carry the launcher's values. Windows compares names without case.
const carrier = 'jukecord.default.';

// A byte-order mark at the start of .env (an editor's UTF-8 with one, Windows PowerShell 5.1's Set-Content -Encoding
// utf8): Node.js read it as part of the first name. Read as Compose reads it, first: the value under the name without
// the mark, unless the environment gives that name (it wins over .env), the marked name gone (as jukecord's own
// src/env-mark.ts does, for the launcher for Linux and macOS).
const mark = '\uFEFF';
for (const key of Object.keys(process.env)) {
  if (!key.startsWith(mark)) continue;
  const name = key.slice(mark.length);
  if (process.env[name] === undefined) process.env[name] = process.env[key];
  delete process.env[key];
}

// Whether a value is none: missing, empty, or only spaces.
const blank = (value) => (value ?? '').trim() === '';

// .env's values as Node.js read them, from the files it was named (--env-file=, a later one winning), read again only
// for a setting the environment gives a blank value: Node.js keeps any value the environment has, a blank one too, so
// the file's never reached jukecord. Read once, and only when needed; a file it cannot read gives nothing.
let files = null;
const fromFiles = (name) => {
  if (files === null) {
    files = {};
    for (const option of process.execArgv) {
      if (!option.startsWith('--env-file=')) continue;
      try {
        // Without a byte-order mark at its start, which would hide the first name (see above).
        const text = fs.readFileSync(option.slice('--env-file='.length), 'utf8').replace(/^\uFEFF/, '');
        Object.assign(files, util.parseEnv(text));
      } catch {
        // Gone or unreadable since Node.js read it: nothing from it.
      }
    }
  }
  return files[name];
};

for (const key of Object.keys(process.env)) {
  if (!key.toLowerCase().startsWith(carrier)) continue;
  // The setting it is for: jukecord.default.JUKECORD_DATA_DIR carries JUKECORD_DATA_DIR's.
  const name = key.slice(carrier.length);
  // The environment's value, or .env's as Node.js put it in place, unless it is blank: then .env's own (which a blank
  // value of the environment hid), or else the launcher's.
  if (blank(process.env[name])) process.env[name] = blank(fromFiles(name)) ? process.env[key] : fromFiles(name);
  delete process.env[key];
}
