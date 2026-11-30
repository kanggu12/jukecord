/**
 * What the jukecord command takes from what is typed, before it asks jukecord: each usage line names what its command
 * takes, and what cannot be taken is said as a typing mistake.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { COMMANDS, UsageError } from '../../src/cli/commands.ts';

// The words after a command, with its options, as the command line hands them over.
const words = (args: string[], flags: [string, string | true][] = []) => ({ args, flags: new Map(flags) });

// No command here looks anything up: a lookup asked for is a mistake of the test.
const lookups = {} as never;

describe('the jukecord command takes', () => {
  it('every scope a login link takes, as its usage line says', async () => {
    const link = COMMANDS['login-link'];
    // The usage names the three scopes the refusal of a wrong one names: admin was left out of it.
    assert.match(link.usage, /--scope read\|control\|admin/);
    assert.deepEqual(await link.request(words([], [['scope', 'admin']]), lookups), { query: { scope: 'admin' } });
    assert.throws(() => link.request(words([], [['scope', 'owner']]), lookups), /--scope read, control or admin/);
  });

  it('one value from the standard input in a change of settings, and says so for a second', async () => {
    const change = COMMANDS['host-settings-change'];
    // Both "-" would read the standard input: the first took all of it, and the second was saved empty, unsaid.
    assert.throws(
      () => change.request(words(['discord-token', '-', 'discord-client-secret', '-']), lookups),
      (error: unknown) =>
        error instanceof UsageError && /one value can come from the standard input/.test(error.message),
    );
  });
});
