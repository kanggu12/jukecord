/**
 * The copy of a cached track that Safari plays: the same Opus packets, moved from Ogg into Apple's own container, the
 * Core Audio Format (https://developer.apple.com/library/archive/documentation/MusicAudio/Reference/CAFSpec/).
 *
 * Safari plays Ogg Opus, but has no table to find a place in it by and guesses from the file's size: put in the middle
 * of a track, what it played was 2 to 5 seconds from where it said it was. A CAF file lists its packets' sizes, so a
 * place is found to the packet (20 ms). Nothing is encoded again and no program is started (FFmpeg's newer versions
 * refuse to write Opus into CAF): a song takes a few milliseconds.
 *
 * The file: the description of the sound (`desc`), its channels (`chan`), the table of packets (`pakt`), then the packets
 * themselves (`data`), so a browser that reads from the front has the table before the sound.
 */
import fs from 'node:fs/promises';

// Every Ogg page starts with these four bytes, and has 27 bytes of header before its table of segments.
const CAPTURE = 'OggS';
const PAGE_HEADER = 27;
// Opus counts its samples at 48 kHz, and jukecord encodes 20 ms at a time.
const RATE = 48_000;
const PACKET_SAMPLES = 960;
// How much of a file is read or written at once.
const CHUNK = 1024 ** 2;
// kAudioChannelLayoutTag_Mono and _Stereo.
const LAYOUTS: Record<number, number> = { 1: 0x0064_0001, 2: 0x0065_0002 };

/** One page of an Ogg file. */
interface Page {
  /** Samples up to the end of the last packet ending on it (the encoder's own at the start included). */
  readonly granule: bigint;
  /** The lengths of its segments: a packet ends with the first one shorter than 255 bytes. */
  readonly segments: Buffer;
  readonly body: Buffer;
}

// The pages of an Ogg file, in order, read a megabyte at a time.
async function* pages(file: fs.FileHandle, signal: AbortSignal): AsyncGenerator<Page> {
  let held: Buffer = Buffer.alloc(0);
  let place = 0;
  let ended = false;
  // Reads on until `bytes` are held, or the file ends.
  const need = async (bytes: number): Promise<boolean> => {
    while (held.length < bytes && !ended) {
      signal.throwIfAborted();
      const more = Buffer.alloc(CHUNK);
      const { bytesRead } = await file.read(more, 0, CHUNK, place);
      place += bytesRead;
      ended = bytesRead === 0;
      held = Buffer.concat([held, more.subarray(0, bytesRead)]);
    }
    return held.length >= bytes;
  };
  while (await need(PAGE_HEADER)) {
    if (held.toString('latin1', 0, 4) !== CAPTURE) throw new Error('not an Ogg file, or a broken one');
    const granule = held.readBigUInt64LE(6);
    const count = held.readUInt8(26);
    if (!(await need(PAGE_HEADER + count))) break;
    const segments = held.subarray(PAGE_HEADER, PAGE_HEADER + count);
    const start = PAGE_HEADER + count;
    const end = start + segments.reduce((sum, size) => sum + size, 0);
    if (!(await need(end))) break;
    yield { granule, segments: held.subarray(PAGE_HEADER, start), body: held.subarray(start, end) };
    held = held.subarray(end);
  }
  if (held.length > 0) throw new Error('the Ogg file ends in the middle of a page');
}

/** How many samples an Opus packet holds, by its first byte or two (RFC 6716, 3.1). */
export function opusSamples(packet: Buffer): number {
  const first = packet[0] ?? 0;
  const config = first >> 3;
  // A frame's length in samples: 10 to 60 ms of speech, 10 or 20 ms of both, 2.5 to 20 ms of music.
  const frame =
    config < 12
      ? ([480, 960, 1920, 2880][config & 3] ?? 0)
      : config < 16
        ? ([480, 960][config & 1] ?? 0)
        : ([120, 240, 480, 960][config & 3] ?? 0);
  const frames = [1, 2, 2, (packet[1] ?? 0) & 63][first & 3] ?? 0;
  return frame * frames;
}

// A number in the table of packets: seven bits a byte, the first ones first, every byte but the last marked.
function packed(value: number): number[] {
  const bytes = [value & 0x7f];
  for (let rest = value >> 7; rest > 0; rest >>= 7) bytes.unshift((rest & 0x7f) | 0x80);
  return bytes;
}

// A chunk's header: its four letters and its length.
function chunk(name: string, bytes: number): Buffer {
  const header = Buffer.alloc(12);
  header.write(name, 'latin1');
  header.writeBigInt64BE(BigInt(bytes), 4);
  return header;
}

/** Writes the Opus of an Ogg file into a CAF file; rejects for a file that is not jukecord's own kind of Ogg Opus. */
export async function oggOpusToCaf(inFile: string, outFile: string, signal: AbortSignal): Promise<void> {
  const from = await fs.open(inFile, 'r');
  try {
    // Once for the table: the packets' sizes, the sound's channels, and how many samples are the encoder's own.
    const table: number[] = [];
    let packets = 0;
    let bytes = 0;
    let channels = 0;
    let preSkip = 0;
    let granule = 0n;
    let at = 0;
    // A packet's bytes so far, where it goes on to the next page, and its first two bytes.
    let size = 0;
    let head = Buffer.alloc(0);
    // The file's first two packets say what it is (OpusHead) and what it is called (OpusTags); each has its own pages.
    let heads = 0;
    let soundFrom = 0;
    for await (const page of pages(from, signal)) {
      if (heads < 2) {
        if (heads === 0) {
          if (page.body.toString('latin1', 0, 8) !== 'OpusHead') throw new Error('not an Ogg Opus file');
          channels = page.body.readUInt8(9);
          preSkip = page.body.readUInt16LE(10);
        }
        if ((page.segments.at(-1) ?? 255) < 255) heads += 1;
        soundFrom += 1;
        continue;
      }
      at = 0;
      for (const segment of page.segments) {
        if (head.length < 2) head = Buffer.concat([head, page.body.subarray(at, at + Math.min(2, segment))]);
        size += segment;
        at += segment;
        if (segment === 255) continue;
        // Every packet of the table is the same length of sound: the file says it once.
        if (opusSamples(head) !== PACKET_SAMPLES) throw new Error('the Opus packets are not 20 ms each');
        for (const byte of packed(size)) table.push(byte);
        packets += 1;
        size = 0;
        head = Buffer.alloc(0);
      }
      bytes += page.body.length;
      // All ones: no packet ends on this page.
      if (page.granule !== 0xffff_ffff_ffff_ffffn) granule = page.granule;
    }
    const layout = LAYOUTS[channels];
    if (packets === 0 || size > 0 || layout === undefined) throw new Error('no whole Opus sound in the file');

    const file = Buffer.alloc(8);
    file.write('caff', 'latin1');
    file.writeUInt16BE(1, 4);
    const desc = Buffer.alloc(32);
    desc.writeDoubleBE(RATE, 0);
    desc.write('opus', 8, 'latin1');
    // Bytes a packet (0: they vary, see the table), samples a packet, channels; no bits a sample in Opus.
    desc.writeUInt32BE(PACKET_SAMPLES, 20);
    desc.writeUInt32BE(channels, 24);
    const chan = Buffer.alloc(12);
    chan.writeUInt32BE(layout, 0);
    // The samples to hear, and those to leave out: the encoder's own at the start, and what fills the last packet.
    const all = packets * PACKET_SAMPLES;
    const heard = Math.min(Math.max(Number(granule) - preSkip, 0), all - preSkip);
    const pakt = Buffer.alloc(24);
    pakt.writeBigInt64BE(BigInt(packets), 0);
    pakt.writeBigInt64BE(BigInt(heard), 8);
    pakt.writeInt32BE(preSkip, 16);
    pakt.writeInt32BE(all - preSkip - heard, 20);

    const to = await fs.open(outFile, 'w');
    try {
      const front = [
        file,
        chunk('desc', desc.length),
        desc,
        chunk('chan', chan.length),
        chan,
        chunk('pakt', pakt.length + table.length),
        pakt,
        Buffer.from(table),
        // The sound, after four bytes that count edits (none).
        chunk('data', 4 + bytes),
        Buffer.alloc(4),
      ];
      // Again for the sound: the pages' insides, one after the other, are the packets one after the other.
      let waiting: Buffer[] = front;
      let held = 0;
      let seen = 0;
      for await (const page of pages(from, signal)) {
        seen += 1;
        if (seen <= soundFrom) continue;
        waiting.push(page.body);
        held += page.body.length;
        if (held < CHUNK) continue;
        await to.appendFile(Buffer.concat(waiting));
        waiting = [];
        held = 0;
      }
      await to.appendFile(Buffer.concat(waiting));
    } finally {
      await to.close();
    }
  } finally {
    await from.close();
  }
}
