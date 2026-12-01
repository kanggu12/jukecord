/**
 * The database not answering, as the work timers start meets it (src/store/outage.ts): said once for the whole outage,
 * asked again every few seconds, and the work waiting let go on once it answers, each piece once.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createLogger, MemorySink } from '../../src/log.ts';
import { ConnectionError, DATABASE_RETRY_MS } from '../../src/store/network.ts';
import { DatabaseOutage } from '../../src/store/outage.ts';
import { FakeClock } from '../support/fakes.ts';

// An outage over a database that answers when the test says, with what it logged and how often it was asked.
function setup() {
  const clock = new FakeClock();
  const sink = new MemorySink();
  const state = { answers: false, probes: 0 };
  const outage = new DatabaseOutage({
    log: createLogger({ level: 'debug', sinks: [sink] }),
    clock,
    probe: async () => {
      state.probes += 1;
      return state.answers;
    },
  });
  // The lines it logged, as their messages.
  const said = () => sink.records.map((record) => `${record.level} ${record.msg}`);
  return { clock, outage, state, said };
}

const DOWN = () => new ConnectionError('db.example.internal:5432 did not answer in time', true);

describe('DatabaseOutage', () => {
  it('says the outage once, asks every few seconds, and lets each piece of work go on once when it answers', async () => {
    const { clock, outage, state, said } = setup();
    const ran: string[] = [];
    // Three pieces of work meet it; one of them twice (its newest wish is what runs).
    assert.equal(
      outage.met(DOWN(), 'player 1', () => ran.push('player 1, first')),
      true,
    );
    assert.equal(
      outage.met(DOWN(), 'card 1', () => ran.push('card 1')),
      true,
    );
    assert.equal(
      outage.met(DOWN(), 'player 1', () => ran.push('player 1, newest')),
      true,
    );
    assert.equal(outage.down, true);
    // Said once, with the reason, whatever met it.
    assert.deepEqual(said(), ['warn the database does not answer; what needs it waits, and goes on once it answers']);
    // Asked after a while, and again while it does not answer; nothing runs meanwhile.
    await clock.advance(DATABASE_RETRY_MS);
    assert.equal(state.probes, 1);
    await clock.advance(DATABASE_RETRY_MS);
    assert.equal(state.probes, 2);
    assert.deepEqual(ran, []);
    // It answers: said, and each piece goes on once.
    state.answers = true;
    await clock.advance(DATABASE_RETRY_MS);
    assert.deepEqual(ran, ['player 1, newest', 'card 1']);
    assert.equal(outage.down, false);
    assert.equal(said().at(-1), 'info the database answers again; what waited for it goes on');
    // Nothing waits any more: no more asking.
    await clock.advance(DATABASE_RETRY_MS * 3);
    assert.equal(state.probes, 3);
    assert.equal(clock.pending(), 0);
  });

  it('takes only a database that does not answer: any other failure is not its own', () => {
    const { clock, outage, said } = setup();
    assert.equal(
      outage.met(new Error('a bug'), 'player 1', () => {}),
      false,
    );
    assert.equal(outage.down, false);
    assert.deepEqual(said(), []);
    assert.equal(clock.pending(), 0);
  });

  it('says a new outage again after the database answered', async () => {
    const { clock, outage, state, said } = setup();
    outage.met(DOWN(), 'player 1', () => {});
    state.answers = true;
    await clock.advance(DATABASE_RETRY_MS);
    state.answers = false;
    outage.met(DOWN(), 'player 1', () => {});
    assert.deepEqual(said(), [
      'warn the database does not answer; what needs it waits, and goes on once it answers',
      'info the database answers again; what waited for it goes on',
      'warn the database does not answer; what needs it waits, and goes on once it answers',
    ]);
  });

  it('stops asking at the stop, and lets nothing go on afterwards', async () => {
    const { clock, outage, state, said } = setup();
    const ran: string[] = [];
    outage.met(DOWN(), 'player 1', () => ran.push('player 1'));
    outage.stop();
    state.answers = true;
    await clock.advance(DATABASE_RETRY_MS * 2);
    assert.equal(state.probes, 0);
    assert.deepEqual(ran, []);
    // Met while stopping (a position that could not be saved): still taken, and said, but nothing waits.
    const stopping = setup();
    stopping.outage.stop();
    const late: string[] = [];
    assert.equal(
      stopping.outage.met(DOWN(), 'player 1', () => late.push('late')),
      true,
    );
    assert.deepEqual(stopping.said(), [
      'warn the database does not answer; what needs it waits, and goes on once it answers',
    ]);
    assert.equal(stopping.clock.pending(), 0);
    assert.equal(late.length, 0);
    assert.equal(said().length, 1);
  });

  it('counts a probe that throws as no answer, and keeps asking', async () => {
    const clock = new FakeClock();
    let calls = 0;
    const outage = new DatabaseOutage({
      log: createLogger({ level: 'error', sinks: [] }),
      clock,
      probe: async () => {
        calls += 1;
        if (calls < 3) throw new Error('no answer');
        return true;
      },
    });
    let ran = 0;
    outage.met(DOWN(), 'votes 1', () => {
      ran += 1;
    });
    await clock.advance(DATABASE_RETRY_MS * 3);
    assert.equal(calls, 3);
    assert.equal(ran, 1);
  });
});
