/**
 * How a server's settings for sharing the music show in the menu, decided apart from the menu (which needs a browser)
 * so that tests/unit/panel-sharing.test.ts can run it as it is.
 */
import type { Settings } from './api.ts';

/**
 * The vote to skip's switch: with no DJ role chosen everyone may skip, so there is nothing to vote on, and the switch
 * shows off and takes no presses (its hint says it works once a role is chosen). It showed the saved "on", dimmed,
 * which read as a vote that works. The saved value is kept, and shown again once a role is chosen.
 */
export function voteSwitch(settings: Pick<Settings, 'djRoleId' | 'voteSkip'>): { on: boolean; idle: boolean } {
  const idle = settings.djRoleId === null;
  return { on: !idle && settings.voteSkip, idle };
}
