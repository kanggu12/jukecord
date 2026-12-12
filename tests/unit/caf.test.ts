/**
 * The copy of a track for Safari (src/media/caf.ts): the packets of an Ogg Opus file in Apple's container, with the
 * table Safari finds a place by. The Ogg file here is written by hand, packet by packet, so the copy can be read back
 * against it; tests/integration/media.test.ts does the same with FFmpeg's own.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { oggOpusToCaf, opusSamples } from '../../src/media/caf.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-caf-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

// A page of an Ogg file, its packets' lengths in segments of 255; `open` leaves its last packet to go on.
function page(granule: bigint, body: Buffer, segments: number[]): Buffer {
  const head = Buffer.alloc(27);
  head.write('OggS', 'latin1');
  head.writeBigUInt64LE(granule, 6);
  head.writeUInt8(segments.length, 26);
  return Buffer.concat([head, Buffer.from(segments), body]);
}
const lacing = (size: number) => [...Array<number>(Math.floor(size / 255)).fill(255), size % 255];

// An Opus packet of 20 ms of stereo music (its first byte says so), `size` bytes long, told apart by `mark`.
const packet = (size: number, mark: number) => Buffer.concat([Buffer.from([0xfc]), Buffer.alloc(size - 1, mark)]);

// Ogg Opus as jukecord writes it: the head, the tags over two pages, and the sound.
function ogg(sound: Buffer[]): Buffer {
  const head = Buffer.alloc(19);
  head.write('OpusHead', 'latin1');
  head.writeUInt8(1, 8);
  head.writeUInt8(2, 9);
  head.writeUInt16LE(312, 10);
  const tags = Buffer.alloc(300, 0x20);
  tags.write('OpusTags', 'latin1');
  return Buffer.concat([
    page(0n, head, [19]),
    page(0xffff_ffff_ffff_ffffn, tags.subarray(0, 255), [255]),
    page(0n, tags.subarray(255), [45]),
    ...sound,
  ]);
}

// The chunks of a CAF file by name, as the specification lays them out.
function chunks(file: Buffer): Map<string, Buffer> {
  assert.equal(file.toString('latin1', 0, 4), 'caff');
  const found = new Map<string, Buffer>();
  for (let at = 8; at < file.length; ) {
    const size = Number(file.readBigInt64BE(at + 4));
    found.set(file.toString('latin1', at, at + 4), file.subarray(at + 12, at + 12 + size));
    at += 12 + size;
  }
  return found;
}

// The sizes in the table of packets.
function sizes(table: Buffer): number[] {
  const all: number[] = [];
  let value = 0;
  for (const byte of table) {
    value = value * 128 + (byte & 0x7f);
    if (byte & 0x80) continue;
    all.push(value);
    value = 0;
  }
  return all;
}

const write = async (bytes: Buffer, signal = new AbortController().signal) => {
  const from = path.join(dir, 'in.opus');
  const to = path.join(dir, 'out.caf');
  fs.writeFileSync(from, bytes);
  await oggOpusToCaf(from, to, signal);
  return fs.readFileSync(to);
};

describe('the copy of a track for Safari', () => {
  it('holds the same packets, and a table of them before the sound', async () => {
    // Lengths at the edges of what a page and the table write in one byte: 127 and 128, 255, and one over two pages.
    const all = [packet(127, 1), packet(128, 2), packet(255, 3), packet(700, 4), packet(20, 5)];
    const [a, b, c, d, e] = all as [Buffer, Buffer, Buffer, Buffer, Buffer];
    const first = Buffer.concat([a, b, c, d.subarray(0, 510)]);
    const file = await write(
      ogg([
        page(960n * 3n, first, [...lacing(127), ...lacing(128), ...lacing(255), 255, 255]),
        // Heard: five packets less the encoder's 312 samples and 400 that only fill the last packet.
        page(960n * 5n - 400n, Buffer.concat([d.subarray(510), e]), [190, 20]),
      ]),
    );
    const found = chunks(file);
    assert.deepEqual([...found.keys()], ['desc', 'chan', 'pakt', 'data']);
    const desc = found.get('desc') ?? Buffer.alloc(32);
    assert.equal(desc.readDoubleBE(0), 48_000);
    assert.equal(desc.toString('latin1', 8, 12), 'opus');
    assert.deepEqual([desc.readUInt32BE(16), desc.readUInt32BE(20), desc.readUInt32BE(24)], [0, 960, 2]);
    const table = found.get('pakt') ?? Buffer.alloc(24);
    assert.equal(Number(table.readBigInt64BE(0)), 5);
    assert.deepEqual(
      [Number(table.readBigInt64BE(8)), table.readInt32BE(16), table.readInt32BE(20)],
      [960 * 5 - 400 - 312, 312, 400],
    );
    assert.deepEqual(sizes(table.subarray(24)), [127, 128, 255, 700, 20]);
    const data = found.get('data') ?? Buffer.alloc(4);
    assert.equal(data.readUInt32BE(0), 0);
    assert.ok(data.subarray(4).equals(Buffer.concat(all)));
  });

  it('goes on past what is read and written at once', async () => {
    // Some four megabytes: pages cut by every megabyte read.
    const sound: Buffer[] = [];
    const body: Buffer[] = [];
    for (let i = 0; i < 1200; i += 1) {
      const ten = Array.from({ length: 10 }, (_, at) => packet(301 + ((i + at) % 50), (i * 10 + at) % 251));
      body.push(...ten);
      sound.push(
        page(
          960n * BigInt((i + 1) * 10),
          Buffer.concat(ten),
          ten.flatMap((one) => lacing(one.length)),
        ),
      );
    }
    const found = chunks(await write(ogg(sound)));
    assert.ok(found.get('data')?.subarray(4).equals(Buffer.concat(body)));
    assert.deepEqual(
      sizes((found.get('pakt') ?? Buffer.alloc(24)).subarray(24)),
      body.map((one) => one.length),
    );
  });

  it('refuses what it cannot say in its table, and stops when jukecord does', async () => {
    const whole = page(960n, packet(50, 1), [50]);
    await assert.rejects(write(Buffer.from('ID3 something else entirely, long enough')), /not an Ogg file/);
    await assert.rejects(write(ogg([whole, whole.subarray(0, 40)])), /ends in the middle/);
    await assert.rejects(write(ogg([])), /no whole Opus sound/);
    // 10 ms packets (0xf4), where the table says 20.
    const short = Buffer.concat([Buffer.from([0xf4]), Buffer.alloc(49)]);
    await assert.rejects(write(ogg([page(480n, short, [50])])), /not 20 ms/);
    await assert.rejects(write(ogg([whole]), AbortSignal.abort()), { name: 'AbortError' });
  });

  it('reads a packet’s length from its first bytes', () => {
    for (const [bytes, samples] of [
      // Music, 20 ms: one frame, two, and three by the second byte's count.
      [[0xfc], 960],
      [[0xfd], 1920],
      [[0xff, 3], 2880],
      // Music of 2.5 ms, speech of 60 ms, both of 10 ms.
      [[0xe0], 120],
      [[0x18], 2880],
      [[0x60], 480],
    ] as const)
      assert.equal(opusSamples(Buffer.from(bytes)), samples, bytes.join(' '));
  });
});
