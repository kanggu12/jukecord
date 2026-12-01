import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatDuration, parseTimestamp } from '../../src/util/time.ts';

describe('formatDuration', () => {
  it('writes m:ss below an hour and h:mm:ss from an hour', () => {
    assert.equal(formatDuration(0), '0:00');
    assert.equal(formatDuration(187_000), '3:07');
    assert.equal(formatDuration(3_765_000), '1:02:45');
  });

  it('rounds to the nearest second, lengths and places alike, as the sites round their lengths', () => {
    // A file measured at 136.6 s is the 2:17 YouTube says (flooring said 2:16 in the player, 2:17 in the list).
    assert.equal(formatDuration(136_600), '2:17');
    assert.equal(formatDuration(136_400), '2:16');
    // The end of the bar reads as the length: 2:17 / 2:17.
    assert.equal(formatDuration(136_550), formatDuration(136_600));
    assert.equal(formatDuration(187_900), '3:08');
    // Rounding up across a minute and an hour carries over.
    assert.equal(formatDuration(59_500), '1:00');
    assert.equal(formatDuration(3_599_600), '1:00:00');
    assert.equal(formatDuration(400), '0:00');
  });
});

describe('parseTimestamp', () => {
  it('reads seconds, clock form and units', () => {
    assert.equal(parseTimestamp('83'), 83_000);
    assert.equal(parseTimestamp('12.5'), 12_500);
    assert.equal(parseTimestamp('1:23'), 83_000);
    assert.equal(parseTimestamp('1:02:45'), 3_765_000);
    assert.equal(parseTimestamp('1m23s'), 83_000);
    assert.equal(parseTimestamp('2h'), 7_200_000);
  });

  it('refuses what it cannot read, with examples', () => {
    assert.throws(() => parseTimestamp('soon'), /examples/);
    assert.throws(() => parseTimestamp(''), /examples/);
  });
});
