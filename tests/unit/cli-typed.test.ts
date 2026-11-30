/**
 * What the jukecord command takes from what is typed, before it asks jukecord: each usage line names what its command
 * takes, and what cannot be taken is said as a typing mistake.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { COMMANDS, UsageError } from '../../src/cli/commands.ts';
import { groupHelp, groupOf } from '../../src/cli/main.ts';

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

  it('no empty file to import, and says it is empty', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-empty-'));
    try {
      const empty = path.join(dir, 'empty.pem');
      fs.writeFileSync(empty, '');
      // Each says the file is empty, before jukecord is asked (the API said "content is the file's text (up to 1 MiB)"
      // for a playlist, and nothing at all for a test's --ca, which went on as if none were given).
      for (const [operation, typed] of [
        ['settings-authorities-import', words([empty])],
        ['playlist-import', words(['Mix', empty])],
        ['settings-test-database', words(['sqlite:other.db'], [['ca', empty]])],
        ['auth-test-oidc', words([], [['ca', empty]])],
      ] as const) {
        assert.throws(
          () => COMMANDS[operation].request(typed, lookups),
          (error: unknown) => error instanceof UsageError && error.message === `${empty} is empty`,
          operation,
        );
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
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

describe("a group's help", () => {
  it('names each choice once', () => {
    // "settings ca", "settings ca import" and "settings ca remove" made "ca|ca|ca" in the group's usage line.
    const first = groupHelp(['settings'], groupOf(['settings'])).split('\n')[0] ?? '';
    const choices = /<([^>]+)>/.exec(first)?.[1]?.split('|') ?? [];
    assert.ok(choices.includes('ca') && choices.includes('list'), first);
    assert.equal(new Set(choices).size, choices.length, first);
  });
});
