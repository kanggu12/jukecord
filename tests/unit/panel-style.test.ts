/** What the panel's stylesheet must not do, for the browsers that would draw it another way without a word. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

const css = fs.readFileSync(new URL('../../panel/style.css', import.meta.url), 'utf8');

describe('the panel’s stylesheet', () => {
  it('writes every blur behind a pane out, never as a variable, which Safari 18 does not draw', () => {
    const blurs = [...css.matchAll(/(-webkit-)?backdrop-filter:\s*([^;]+);/g)];
    // Some there are: a stylesheet read wrong would pass with none.
    assert.ok(blurs.length > 10, `${blurs.length} found`);
    for (const [line, , value] of blurs) assert.doesNotMatch(value ?? '', /var\(/, line);
  });

  it('gives each blur Safari’s older name too, with the same value', () => {
    const named = (name: string) =>
      [...css.matchAll(new RegExp(`(?:^|\\s)${name}:\\s*([^;]+);`, 'g'))].map((found) => found[1]);
    assert.deepEqual(named('-webkit-backdrop-filter'), named('backdrop-filter'));
  });
});
