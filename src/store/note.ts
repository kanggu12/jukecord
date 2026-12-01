/**
 * The note a SQLite database keeps beside it once its data was copied to another database to be used there (jukecord
 * db copy of the database in use, the panel's move): where the data went, and when. A later start on the file (the
 * new address dropped from .env, or settings.json removed) went on with the data as it was then, without a word: the
 * start says so now, and so do db status and the panel's Database tile. The note is a small JSON file beside the
 * database (<file>.copied-to.json), the user's alone, with no password in it (the address in words, as the log says
 * it); a copy into the file makes it hold the data again, and takes the note away.
 */
import fs from 'node:fs';

/** Where a SQLite database's data was copied to, and when (milliseconds since the epoch). */
export interface CopiedOut {
  /** The database it went to, in words without a password ("PostgreSQL (db:5432, database jukecord, ...)"). */
  readonly to: string;
  readonly at: number;
}

/** The note's file beside a SQLite database. */
export function noteOf(file: string): string {
  return `${file}.copied-to.json`;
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

/** The note in words, for the start's log, db status and the panel's words (a time as an ISO date, UTC). */
export function copiedOutWords(note: CopiedOut): string {
  return `its data was copied to ${note.to} on ${new Date(note.at).toISOString().replace('T', ' ').slice(0, 16)} UTC`;
}
