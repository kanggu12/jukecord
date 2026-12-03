/**
 * A picture blurred and toned by hand, as CSS's blur(), saturate() and brightness() do it, for the browsers whose canvas
 * has no filter (Safari, on every iPhone and iPad): there the light behind the glass (main.ts, paintLight) was the bare
 * cover, sharp and at its full brightness. Kept apart from the page, so tests/unit/panel-soft.test.ts can run it as it
 * is.
 */

/** How a cover's colours are changed for the theme: the numbers of the stylesheet's --ambient-tone. */
export interface Tone {
  readonly saturate: number;
  readonly brightness: number;
}

/** The tone in a token's words ("saturate(1.25) brightness(0.24)"); what it does not say is left as it is (1). */
export function toneOf(words: string): Tone {
  const number = (name: string) => Number(new RegExp(`${name}\\(([\\d.]+)\\)`).exec(words)?.[1] ?? 1);
  return { saturate: number('saturate'), brightness: number('brightness') };
}

/**
 * Three widths whose plain averages, one after another, spread a point as a blur of this strength does (its standard
 * deviation): odd, so each average stays centred on its point, and as near to one another as odd numbers come.
 */
export function boxWidths(sigma: number): readonly [number, number, number] {
  // The width three equal averages would need, and the odd ones below and above it.
  const ideal = Math.sqrt(4 * sigma * sigma + 1);
  const below = Math.max(1, Math.floor(ideal) - (Math.floor(ideal) % 2 === 0 ? 1 : 0));
  const above = below + 2;
  // How many of the three take the lower width, so that their spreads add up to the blur's.
  const lower = Math.round((12 * sigma * sigma - 3 * below * below - 12 * below - 9) / (-4 * below - 4));
  const width = (at: number) => (at < lower ? below : above);
  return [width(0), width(1), width(2)];
}

/** How far from a point its light reaches, in points: what a picture needs around it so its edges blur as they should. */
export function blurReach(sigma: number): number {
  return boxWidths(sigma).reduce((sum, width) => sum + (width - 1) / 2, 0);
}

// One average of a line of points, each the mean of the `width` points around it; past the line's ends there is
// nothing (as a filter sees a picture's outside: clear).
function averageLine(from: Float32Array, to: Float32Array, start: number, step: number, length: number, width: number) {
  const half = (width - 1) / 2;
  // The sum of the points in the window, which moves along the line a point at a time.
  let sum = 0;
  for (let at = 0; at < Math.min(half, length); at += 1) sum += from[start + at * step] ?? 0;
  for (let at = 0; at < length; at += 1) {
    if (at + half < length) sum += from[start + (at + half) * step] ?? 0;
    if (at - half - 1 >= 0) sum -= from[start + (at - half - 1) * step] ?? 0;
    to[start + at * step] = sum / width;
  }
}

/**
 * Blurs the pixels (a canvas's ImageData: red, green, blue and alpha of each point) by `sigma` points and tones them, in
 * place. The colours are averaged by how solid each point is, so a picture's edge fades into the clear around it instead
 * of into black.
 */
export function blurAndTone(data: Uint8ClampedArray, width: number, height: number, sigma: number, tone: Tone): void {
  const points = width * height;
  // Each channel alone, the colours times their alpha.
  const channels = [0, 1, 2, 3].map((channel) => {
    const values = new Float32Array(points);
    for (let at = 0; at < points; at += 1) {
      const value = data[at * 4 + channel] ?? 0;
      values[at] = channel === 3 ? value : (value * (data[at * 4 + 3] ?? 0)) / 255;
    }
    return values;
  });
  const spare = new Float32Array(points);
  for (const values of channels) {
    let from = values;
    let to = spare;
    for (const box of boxWidths(sigma)) {
      // Along each row, then along each column: together, the average of a square.
      for (let y = 0; y < height; y += 1) averageLine(from, to, y * width, 1, width, box);
      [from, to] = [to, from];
      for (let x = 0; x < width; x += 1) averageLine(from, to, x, width, height, box);
      [from, to] = [to, from];
    }
    // Six turns: the result is back in the channel's own array.
  }
  const [red, green, blue, alpha] = channels as [Float32Array, Float32Array, Float32Array, Float32Array];
  const s = tone.saturate;
  // Within what a channel holds, after each step, as the browser's own filters keep it.
  const held = (value: number) => Math.max(0, Math.min(255, value));
  for (let at = 0; at < points; at += 1) {
    const solid = alpha[at] ?? 0;
    const over = solid > 0 ? 255 / solid : 0;
    const r = (red[at] ?? 0) * over;
    const g = (green[at] ?? 0) * over;
    const b = (blue[at] ?? 0) * over;
    // CSS's saturate(): each colour nearer to its own grey, or further from it.
    data[at * 4] = held((0.213 + 0.787 * s) * r + (0.715 - 0.715 * s) * g + (0.072 - 0.072 * s) * b) * tone.brightness;
    data[at * 4 + 1] =
      held((0.213 - 0.213 * s) * r + (0.715 + 0.285 * s) * g + (0.072 - 0.072 * s) * b) * tone.brightness;
    data[at * 4 + 2] =
      held((0.213 - 0.213 * s) * r + (0.715 - 0.715 * s) * g + (0.072 + 0.928 * s) * b) * tone.brightness;
    data[at * 4 + 3] = solid;
  }
}
