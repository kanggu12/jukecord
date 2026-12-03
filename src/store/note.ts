/**
 * The note a SQLite database keeps beside it once its data was copied to another database to be used there (jukecord
 * db copy of the database in use, the panel's move): where the data went, and when. A later start on the file (the
 * new address dropped from .env, or settings.json removed) went on with the data as it was then, without a word: the
 * start says so now, and so do db status and the panel's Database tile. The note is a small JSON file beside the
 * database (<file>.copied-to.json), the user's alone, with no password in it (the address in words, as the log says
 * it); a copy into the file makes it hold the data again, and takes the note away.
 *
 * A copy made before jukecord is set to use its target (the move by hand, as the panel gives it: the copy first, then
 * the new address) may be a move or just a copy kept somewhere, which only the next start can tell. It is remembered in
 * the data folder until then: a jukecord that starts on the target leaves the note beside the file it left, and one
 * that starts on the file itself forgets it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { type DatabaseAddress, describeAddress, realFile } from './address.ts';

/** Where a SQLite database's data was copied to, and when (milliseconds since the epoch). */
export interface CopiedOut {
  /** The database it went to, in words without a password ("PostgreSQL (db:5432, database jukecord, ...)"). */
  readonly to: string;
  readonly at: number;
}

/** The note's file beside a SQLite database (beside the file it really is, so a link to it finds the same note). */
export function noteOf(file: string): string {
  return `${realFile(file)}.copied-to.json`;
}

/** Leaves the note beside a SQLite database whose data went to `to`; a note that cannot be written is left unwritten. */
export function noteCopiedOut(file: string, to: string, at: number = Date.now()): void {
  try {
    fs.writeFileSync(noteOf(file), `${JSON.stringify({ to, at })}\n`, { mode: 0o600 });
  } catch {
    // A folder that cannot be written (a read-only backup's): the copy went through, which matters more than its note.
  }
}

/** The note beside a SQLite database, or null for none (or one that is not a note jukecord wrote). */
export function copiedOut(file: string): CopiedOut | null {
  let text: string;
  try {
    text = fs.readFileSync(noteOf(file), 'utf8');
  } catch {
    return null;
  }
  try {
    const note = JSON.parse(text) as { to?: unknown; at?: unknown };
    return typeof note.to === 'string' && typeof note.at === 'number' ? { to: note.to, at: note.at } : null;
  } catch {
    return null;
  }
}

/** Takes the note away from a SQLite database that holds the data again (a copy or a backup put into it). */
export function clearCopiedOut(file: string): void {
  try {
    fs.rmSync(noteOf(file), { force: true });
  } catch {
    // Not this user's to remove: it stays, and says what it said.
  }
}

/** The file in the data folder that remembers a copy whose target jukecord is not set to use yet. */
export const COPY_RECORD = 'copied-out.json';

/** Remembers that the SQLite database in use was copied into `to`, until a start tells what the copy was for. */
export function rememberCopy(dataDir: string, from: string, to: string, at: number = Date.now()): void {
  try {
    // The last copy alone: the one a move by hand ends with.
    fs.writeFileSync(path.join(dataDir, COPY_RECORD), `${JSON.stringify({ from: realFile(from), to, at })}\n`, {
      mode: 0o600,
    });
  } catch {
    // A data folder that cannot be written: the copy went through, which matters more than its note.
  }
}

/**
 * What a start on `used` makes of a copy remembered before it: on the copy's target, the file it was made from gets its
 * note (its data is used there now); on that file itself, the copy was no move, and is forgotten.
 */
export function settleCopy(dataDir: string, used: DatabaseAddress): void {
  const file = path.join(dataDir, COPY_RECORD);
  let kept: { from?: unknown; to?: unknown; at?: unknown };
  try {
    kept = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // None, as almost always, or not one jukecord wrote.
    return;
  }
  if (typeof kept?.from !== 'string' || typeof kept.to !== 'string' || typeof kept.at !== 'number') return;
  const stayed = used.kind === 'sqlite' && realFile(used.file) === realFile(kept.from);
  // A start on a third database says nothing of the copy: it stays remembered.
  if (!stayed && describeAddress(used) !== kept.to) return;
  // Its file may be gone by now: no note of a database that is not there.
  if (!stayed && fs.existsSync(kept.from)) noteCopiedOut(kept.from, kept.to, kept.at);
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // Not this user's to remove: the next start settles it the same way.
  }
}

/** The note in words, for the start's log, db status and the panel's words (a time as an ISO date, UTC). */
export function copiedOutWords(note: CopiedOut): string {
  return `its data was copied to ${note.to} on ${new Date(note.at).toISOString().replace('T', ' ').slice(0, 16)} UTC`;
}
