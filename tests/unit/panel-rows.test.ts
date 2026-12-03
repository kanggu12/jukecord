/**
 * The queue's rows put in their new order with as few moves as the page allows (panel/src/rows.ts). The list drew all
 * of its hundred rows again at every change of the queue: three changes a second kept a laptop's main thread busy all
 * of the time.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { longestRun, placeRows } from '../../panel/src/rows.ts';

// A list as placeRows uses it: its children in order, each able to leave it, and a way to put one before another.
// Every move is counted: a row taken out of the page and put back is styled and laid out again.
class FakeList {
  children: FakeRow[] = [];
  moves = 0;
  insertBefore(row: FakeRow, before: FakeRow | null): void {
    const at = this.children.indexOf(row);
    if (at >= 0) this.children.splice(at, 1);
    row.list = this;
    this.moves += 1;
    const to = before ? this.children.indexOf(before) : -1;
    if (to < 0) this.children.push(row);
    else this.children.splice(to, 0, row);
  }
}
class FakeRow {
  list: FakeList | null = null;
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
  remove(): void {
    if (!this.list) return;
    this.list.children.splice(this.list.children.indexOf(this), 1);
    this.list = null;
  }
}
// A list of rows named by letters, in that order.
function listOf(names: string): { list: FakeList; rows: Map<string, FakeRow> } {
  const list = new FakeList();
  const rows = new Map<string, FakeRow>();
  for (const name of names) {
    const row = new FakeRow(name);
    row.list = list;
    list.children.push(row);
    rows.set(name, row);
  }
  return { list, rows };
}
// Puts the list in the order of `names`, making rows for the letters it does not have; returns the moves it took.
function reorder(list: FakeList, rows: Map<string, FakeRow>, names: string): number {
  const wanted = [...names].map((name) => rows.get(name) ?? new FakeRow(name));
  for (const row of wanted) rows.set(row.name, row);
  list.moves = 0;
  placeRows(list, wanted);
  assert.equal(list.children.map((row) => row.name).join(''), names);
  return list.moves;
}

describe("the rows' longest run in order", () => {
  it('is every row when nothing moved, and leaves out the rows not in the list yet', () => {
    assert.deepEqual([...longestRun([0, 1, 2, 3])], [3, 2, 1, 0]);
    assert.deepEqual([...longestRun([-1, 0, 1, -1, 2])].sort(), [1, 2, 4]);
    assert.deepEqual([...longestRun([])], []);
    assert.deepEqual([...longestRun([-1, -1])], []);
  });

  it('is every row but the one moved, to the front or to the end', () => {
    assert.deepEqual([...longestRun([3, 0, 1, 2])].sort(), [1, 2, 3]);
    assert.deepEqual([...longestRun([1, 2, 3, 0])].sort(), [0, 1, 2]);
  });
});

describe('the rows put in order', () => {
  it('moves nothing when nothing changed', () => {
    const { list, rows } = listOf('abcdef');
    assert.equal(reorder(list, rows, 'abcdef'), 0);
  });

  it('moves one row for a track moved to the front, from far down or from past the rows drawn', () => {
    const { list, rows } = listOf('abcdef');
    // From the fifth place: the other rows stay where they are.
    assert.equal(reorder(list, rows, 'eabcdf'), 1);
    // From past the rows drawn: it comes in at the front, and the last row drawn goes.
    assert.equal(reorder(list, rows, 'xeabcd'), 1);
  });

  it('moves one row for a track sent to the end, and puts a new one in without moving the rest', () => {
    const { list, rows } = listOf('abcdef');
    assert.equal(reorder(list, rows, 'bcdefa'), 1);
    assert.equal(reorder(list, rows, 'bcdyefa'), 1);
  });

  it('takes out the rows not wanted any more and keeps the order of the rest', () => {
    const { list, rows } = listOf('abcdef');
    assert.equal(reorder(list, rows, 'acf'), 0);
  });
});
