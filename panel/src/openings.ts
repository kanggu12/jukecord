/**
 * Where a text opens a bracket or a quotation, for the words that wrap in Safari (dom.ts, held). Apart from the page's
 * own helpers, so it is read without a page.
 */

// A bracket or quotation mark that opens, with what stands right after it: a letter or figure (with its accents), or a
// run of anything else up to the next space (an emoji of several parts stays one).
const OPENED = /([([{“‘「『《〈【（［]+(?:[\p{L}\p{N}]\p{M}*|[^\s\p{L}\p{N}]+))/u;

/** A text in parts, every second one an opening bracket with the letter after it (see held); joined, they are the text. */
export function openings(text: string): string[] {
  // Split by a pattern with one group, every second part is the group's.
  return text.split(OPENED);
}
