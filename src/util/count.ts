/**
 * A count with its word, in English, as the command line, the bot and the log say it: "1 track", "3 tracks". Every
 * count was said with the plural ("1 tracks", "1 plays").
 */

/** `count` and the word for it: `one` for exactly one, `more` for any other number (none included: "0 tracks"). */
export function counted(count: number, one: string, more: string): string {
  return `${count} ${count === 1 ? one : more}`;
}
