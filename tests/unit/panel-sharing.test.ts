/**
 * A server's settings for sharing the music as the menu shows them (panel/src/sharing.ts): the vote to skip's switch
 * with no DJ role chosen (everyone may skip, so there is nothing to vote on) is off and takes no presses. It showed the
 * saved "on", dimmed, which read as a vote that works.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { voteSwitch } from '../../panel/src/sharing.ts';

describe('the vote to skip’s switch', () => {
  it('shows off and rests while no DJ role is chosen, whatever was saved', () => {
    assert.deepEqual(voteSwitch({ djRoleId: null, voteSkip: true }), { on: false, idle: true });
    assert.deepEqual(voteSwitch({ djRoleId: null, voteSkip: false }), { on: false, idle: true });
  });

  it('shows what was saved, and takes presses, once a DJ role is chosen', () => {
    assert.deepEqual(voteSwitch({ djRoleId: '500000000000000001', voteSkip: true }), { on: true, idle: false });
    assert.deepEqual(voteSwitch({ djRoleId: '500000000000000001', voteSkip: false }), { on: false, idle: false });
  });
});
