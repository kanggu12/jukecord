/**
 * The word of a list nearest to one written wrong, for a hint beside what jukecord does not know: a misspelt setting
 * ("JUKECORD_LOGLEVEL", meant JUKECORD_LOG_LEVEL) or time zone ("Asia/Seol"). Near is a letter or two away: one left
 * out, one too many, one changed, or two side by side swapped (each counts once), whatever their case.
 */

// The number of such changes from one word to the other, cut short once it is past `most` (only near ones count).
function distance(a: string, b: string, most: number): number {
  // Words whose lengths differ by more than that are further than that.
  if (Math.abs(a.length - b.length) > most) return most + 1;
  // Three rows of the table: the one before the last, the last, and this one (a swap looks two rows back).
  let before: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    let smallest = i;
    for (let j = 1; j <= b.length; j += 1) {
      const changed = a[i - 1] === b[j - 1] ? 0 : 1;
      // A letter left out, one too many, or one changed (or kept).
      let cost = Math.min((last[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (last[j - 1] ?? 0) + changed);
      // Two letters side by side swapped.
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        cost = Math.min(cost, (before[j - 2] ?? 0) + 1);
      row.push(cost);
      smallest = Math.min(smallest, cost);
    }
    // Every way through this row is past the most already: the rest can only be further.
    if (smallest > most) return most + 1;
    before = last;
    last = row;
  }
  return last[b.length] ?? most + 1;
}

/**
 * The candidate nearest to `word`, at most `most` changes away (two by default), whatever the case; the first of the
 * nearest when several are as near, and null when none is near enough (or the word is one of them).
 */
export function nearest(word: string, candidates: Iterable<string>, most = 2): string | null {
  const wanted = word.toLowerCase();
  let best: string | null = null;
  let bestDistance = most + 1;
  for (const candidate of candidates) {
    const away = distance(wanted, candidate.toLowerCase(), most);
    // The word itself is no hint.
    if (away === 0) return null;
    if (away < bestDistance) {
      best = candidate;
      bestDistance = away;
    }
  }
  return best;
}
