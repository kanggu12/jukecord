/**
 * Putting a list's rows in their new order with as few moves as the page allows. Kept apart from the views (which need
 * a browser) so that tests/unit/panel-rows.test.ts can run it as it is.
 *
 * A row taken out of the page and put back is styled and laid out again, with all it holds; one left where it is
 * costs nothing. The queue's list drew all of its hundred rows again at every change of the queue (three changes a
 * second kept a laptop's main thread busy all of the time, and a phone's for longer than that): now the rows that keep
 * their order among themselves stay where they are, and only the others are moved or put in.
 */

/**
 * The places in `order` of its longest run of numbers that only grow, read from the start: the rows (by where each
 * stands in the list now; -1 for a row not in it yet) that keep their order among themselves and need not move. One
 * row moved to the front leaves all the others in this run, and a row put in leaves every row there was.
 */
export function longestRun(order: readonly number[]): Set<number> {
  // The place of the run's last number for each length of run found so far (the smallest such number for its length),
  // and for each place, the place before it in its run.
  const ends: number[] = [];
  const before: number[] = order.map(() => -1);
  for (let at = 0; at < order.length; at += 1) {
    const value = order[at] ?? -1;
    // A row not in the list yet is put in wherever it goes: it is in no run.
    if (value < 0) continue;
    // The first length whose run ends at a number as large as this one or larger: this one ends it instead.
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((order[ends[middle] ?? 0] ?? 0) < value) low = middle + 1;
      else high = middle;
    }
    if (low > 0) before[at] = ends[low - 1] ?? -1;
    ends[low] = at;
  }
  // The longest run, read back from its last place.
  const run = new Set<number>();
  for (let at = ends.at(-1) ?? -1; at >= 0; at = before[at] ?? -1) run.add(at);
  return run;
}

/** What placeRows needs of a list (a page's element is one, its children the rows). */
export interface RowList<Row> {
  readonly children: Iterable<Row>;
  insertBefore(row: Row, before: Row | null): unknown;
}

/**
 * Makes `list` hold `wanted` in that order (each a row of the list already, or a new one), moving as few of its rows as
 * it can: what is there and not wanted goes, the longest run of those that keep their order stays where it is, and the
 * rest are moved into place or put in.
 */
export function placeRows<Row extends { remove(): void }>(list: RowList<Row>, wanted: readonly Row[]): void {
  const keep = new Set(wanted);
  for (const child of [...list.children]) if (!keep.has(child)) child.remove();
  // Where each row that stays in the list stands now.
  const now = new Map<Row, number>();
  for (const [at, child] of [...list.children].entries()) now.set(child, at);
  const stays = longestRun(wanted.map((row) => now.get(row) ?? -1));
  // From the end: each row that is not in the run goes right before the one after it, which is in place by then.
  let after: Row | null = null;
  for (let at = wanted.length - 1; at >= 0; at -= 1) {
    const row = wanted[at] as Row;
    if (!stays.has(at)) list.insertBefore(row, after);
    after = row;
  }
}
