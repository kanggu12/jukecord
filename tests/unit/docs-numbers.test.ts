/**
 * The numbers the architecture's guides give are the code's: how long a core goes without renewing its lease before it
 * steps down (as the core itself says when it does, bus/beat.ts), and how many repositories the store has
 * (store/store.ts). An operator sizing a failover from the guide got 15 s where the core stepped down after 13.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CoreBeat } from '../../src/bus/beat.ts';
import { serviceId } from '../../src/bus/commands.ts';
import { createLogger, MemorySink } from '../../src/log.ts';
import { eventually, memoryBus } from '../support/bus.ts';

// A guide's text with its lines joined, as a sentence reads across them.
function guide(name: string): string {
  return fs.readFileSync(fileURLToPath(new URL(`../../docs/${name}`, import.meta.url)), 'utf8').replace(/\s+/g, ' ');
}

// Numbers as the guides write them in words.
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven'];
const TEENS = ['twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
function inWords(count: number): string {
  return count < 12 ? (WORDS[count] ?? String(count)) : (TEENS[count - 12] ?? String(count));
}

describe('the guides’ numbers', () => {
  it('say how long a core goes without renewing its lease, as the core says it when it steps down', async () => {
    const bus = memoryBus();
    const sink = new MemorySink();
    let now = 1_000_000;
    const lost: string[] = [];
    // A core with the lease every core takes, whose steady clock the test moves past any deadline at once.
    const beat = await CoreBeat.start({
      transport: await bus.connect(),
      names: bus.names,
      instance: serviceId('core'),
      version: '0.0.0',
      facts: () => ({ discordMode: false, discordReady: false, self: null, behind: false }),
      log: createLogger({ level: 'debug', sinks: [sink] }),
      lost: () => lost.push('lost'),
      everyMs: 20,
      now: () => now,
    });
    now += 120_000;
    await eventually(() => lost.length === 1, 'the core stepping down');
    await beat.release();
    await bus.close();
    const said = sink.records.find((record) => record.msg.includes('it steps down'));
    const seconds = Number(said?.fields.seconds);
    assert.ok(Number.isInteger(seconds) && seconds > 0, JSON.stringify(said));
    assert.match(guide('ARCHITECTURE.md'), new RegExp(`cannot renew its lease for ${seconds} seconds steps down`));
    assert.match(guide('DECISIONS.md'), new RegExp(`could not renew its lease for ${seconds} seconds steps down`));
  });

  it('say how many repositories the store has', () => {
    const source = fs.readFileSync(fileURLToPath(new URL('../../src/store/store.ts', import.meta.url)), 'utf8');
    // The store's own fields, one per repository (a checkout on Windows may end its lines with a carriage return).
    const repositories = [...source.matchAll(/^ {2}readonly \w+: \w+Repository;\r?$/gm)].length;
    assert.ok(repositories > 10, `${repositories} repositories found`);
    const word = inWords(repositories);
    assert.match(
      guide('ARCHITECTURE.md'),
      new RegExp(`\\*\\*The store\\.\\*\\* ${word[0]?.toUpperCase()}${word.slice(1)} repositories`),
    );
  });
});
