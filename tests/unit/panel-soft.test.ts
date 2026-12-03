/**
 * The light behind the glass drawn by hand (panel/src/soft.ts), where the browser's canvas has no filter: the same blur
 * and tone as the browsers that have one draw.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { blurAndTone, blurReach, boxWidths, toneOf } from '../../panel/src/soft.ts';

// The dark theme's tone, as the stylesheet says it.
const DARK = toneOf('saturate(1.25) brightness(0.24)');
// The blur main.ts asks for: 0.11 of a layer 64 points wide.
const SIGMA = 64 * 0.11;

// A picture of one colour, opaque.
function plain(width: number, height: number, colour: readonly [number, number, number]): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let at = 0; at < data.length; at += 4) data.set([...colour, 255], at);
  return data;
}

describe('the light behind the glass, drawn by hand', () => {
  it('reads the stylesheet’s tone, and leaves alone what it does not say', () => {
    assert.deepEqual(DARK, { saturate: 1.25, brightness: 0.24 });
    assert.deepEqual(toneOf('saturate(1) brightness(1.08)'), { saturate: 1, brightness: 1.08 });
    assert.deepEqual(toneOf(''), { saturate: 1, brightness: 1 });
  });

  it('tones a colour as Chromium and Firefox do', () => {
    // Their canvas makes (61, 31 or 32, 0) of this orange with the dark theme's filter: a bare cover was (255, 136, 0).
    const side = 2 * blurReach(SIGMA) + 1;
    const data = plain(side, side, [255, 136, 0]);
    blurAndTone(data, side, side, SIGMA, DARK);
    const middle = ((side * side - 1) / 2) * 4;
    assert.deepEqual([...data.subarray(middle, middle + 4)], [61, 32, 0, 255]);
  });

  it('spreads a point as a blur of that strength does, and no further than its reach', () => {
    for (const sigma of [1, 3, SIGMA, 12]) {
      const reach = blurReach(sigma);
      const side = 2 * reach + 1;
      // Each average alone moves light by what its width says; the three together by the blur's own spread.
      const spread = Math.sqrt(boxWidths(sigma).reduce((sum, width) => sum + (width * width - 1) / 12, 0));
      assert.ok(Math.abs(spread - sigma) < 0.35, `${sigma}: ${spread}`);
      for (const width of boxWidths(sigma)) assert.equal(width % 2, 1);
      // A white point on clear ground: one point past the reach nothing has come of it.
      const data = new Uint8ClampedArray((side + 2) * (side + 2) * 4);
      const middle = ((side + 2) * (reach + 1) + reach + 1) * 4;
      data.set([255, 255, 255, 255], middle);
      blurAndTone(data, side + 2, side + 2, sigma, { saturate: 1, brightness: 1 });
      assert.equal(data[3], 0);
    }
  });

  it('fades a picture’s edge into the clear around it, never into black', () => {
    const reach = blurReach(SIGMA);
    const inside = 20;
    const side = inside + 2 * reach;
    const data = new Uint8ClampedArray(side * side * 4);
    // A white square in the middle of clear ground.
    for (let y = reach; y < reach + inside; y += 1)
      for (let x = reach; x < reach + inside; x += 1) data.set([255, 255, 255, 255], (y * side + x) * 4);
    blurAndTone(data, side, side, SIGMA, { saturate: 1, brightness: 1 });
    // On the square's edge and just outside it: half clear, or more, and still white.
    for (const x of [reach, reach - 4]) {
      const at = ((side >> 1) * side + x) * 4;
      const alpha = data[at + 3] ?? 0;
      assert.ok(alpha > 10 && alpha < 200, `${x}: ${alpha}`);
      for (const channel of [0, 1, 2]) assert.ok((data[at + channel] ?? 0) >= 254, `${x}`);
    }
  });

  it('averages two halves of a picture where they meet, and leaves them alone away from there', () => {
    const height = 2 * blurReach(SIGMA) + 1;
    const width = 4 * blurReach(SIGMA) + 2;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1)
      for (let x = 0; x < width; x += 1)
        data.set(x < width / 2 ? [200, 0, 0, 255] : [0, 0, 200, 255], (y * width + x) * 4);
    blurAndTone(data, width, height, SIGMA, { saturate: 1, brightness: 1 });
    const row = (height >> 1) * width;
    const colour = (x: number) => [...data.subarray((row + x) * 4, (row + x) * 4 + 3)];
    // Half and half at the seam.
    const [red = 0, , blue = 0] = colour(width / 2);
    assert.ok(Math.abs(red - 100) < 8 && Math.abs(blue - 100) < 8, `${red} ${blue}`);
    // Far enough from the seam and from the picture's own edge: the half's own colour.
    assert.ok((colour(blurReach(SIGMA))[0] ?? 0) > 190);
  });
});
