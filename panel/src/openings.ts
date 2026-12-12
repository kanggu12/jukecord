/**
 * Where a text opens a bracket or a quotation, for the words that wrap in Safari (dom.ts, held). Apart from the page's
 * own helpers, so it is read without a page.
 */

// What follows an opening mark is one of these, and no more than one: what is held cannot wrap inside.
const FIRST = [
  // A letter that stands alone, with its accents. Arabic and others join their letters, and Safari does not join them
  // across a box: they are left as they are.
  String.raw`[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{N}\uAC00-\uD7A3]\p{M}*`,
  // A Korean syllable written as its letters, as in the names of files from a Mac.
  String.raw`[\u1100-\u115F][\u1160-\u11A7]*[\u11A8-\u11FF]*`,
  // A flag; or a sign or an emoji, with the parts that make it one.
  String.raw`\p{RI}{2}`,
  String.raw`[^\s\p{L}\p{N}](?:[\p{M}\p{Emoji_Modifier}\u{E0020}-\u{E007F}]|\u200D[^\s\p{L}\p{N}])*`,
].join('|');

// The mark that opens (or several in a row), with what stands right after it.
const OPENED = new RegExp(String.raw`([(\[{“‘「『《〈【（［]+(?:${FIRST}))`, 'u');

/** A text in parts, every second one an opening bracket with the letter after it (see held); joined, they are the text. */
export function openings(text: string): string[] {
  // Split by a pattern with one group, every second part is the group's.
  return text.split(OPENED);
}
