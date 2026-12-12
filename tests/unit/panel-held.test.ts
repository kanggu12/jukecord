/**
 * Titles that wrap in Safari (panel/src/dom.ts, held): the bracket that opens a song's last words stays on their line,
 * and the text is the same letters as before.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { openings } from '../../panel/src/openings.ts';

describe('a title with words in brackets', () => {
  it('keeps each opening bracket with the letter after it', () => {
    assert.deepEqual(openings('Slow Trains (Extended Mix)'), ['Slow Trains ', '(E', 'xtended Mix)']);
    assert.deepEqual(openings('[MV] 새벽 세 시 “가사” (Live)'), [
      '',
      '[M',
      'V] 새벽 세 시 ',
      '“가',
      '사” ',
      '(L',
      'ive)',
    ]);
    assert.deepEqual(openings('夜 【公式】'), ['夜 ', '【公', '式】']);
    // Two brackets in a row, and one with nothing after it, as a title cut short may end.
    assert.deepEqual(openings('Home ((Demo'), ['Home ', '((D', 'emo']);
    assert.deepEqual(openings('Home ('), ['Home (']);
    assert.deepEqual(openings('Home'), ['Home']);
  });

  it('never takes a letter or an emoji apart', () => {
    // An accent written on its own after its letter, and an emoji of several parts.
    assert.deepEqual(openings('(étoile)'), ['', '(é', 'toile)']);
    assert.deepEqual(openings('Pride (🏳️‍🌈 mix)'), ['Pride ', '(🏳️‍🌈', ' mix)']);
    assert.deepEqual(openings('Seoul (🇰🇷🇯🇵)'), ['Seoul ', '(🇰🇷', '🇯🇵)']);
    // A Korean syllable written as its letters (names of files from a Mac): drawn as loose letters when split.
    const loose = '(음악회)'.normalize('NFD');
    assert.deepEqual(openings(loose), ['', '(음'.normalize('NFD'), '악회)'.normalize('NFD')]);
    // Letters that join the ones beside them do not join across a box: the words are left whole.
    assert.deepEqual(openings('أغنية (حفلة)'), ['أغنية (حفلة)']);
  });

  it('holds one sign, not a row of them: a title of stars still wraps', () => {
    assert.deepEqual(openings('【★☆★☆★☆】 밤'), ['', '【★', '☆★☆★☆】 밤']);
  });

  it('gives back every letter, in order', () => {
    for (const title of ['a (b) [c] {d}', '“‘x’”', '(', '', '가(나)다'])
      assert.equal(openings(title).join(''), title, title);
  });

  it('is used wherever a track’s title may take a second line', () => {
    const read = (file: string) => fs.readFileSync(new URL(`../../panel/src/${file}`, import.meta.url), 'utf8');
    // The playing card, the queue, the history and the liked list share titleOf; the rest write their own.
    for (const [file, what] of [
      ['views/player.ts', 'held(track.title)'],
      ['views/add.ts', 'held(result.title)'],
      ['views/pages.ts', 'held(entry.track.title)'],
      ['views/wrapped.ts', 'held(song.track.title)'],
      ['ui/layers.ts', 'held(parts.title)'],
      ['ui/layers.ts', 'held(message)'],
    ] as const)
      assert.ok(read(file).includes(what), `${file}: ${what}`);
  });
});
