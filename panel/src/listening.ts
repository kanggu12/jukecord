/**
 * What the listening bar says of this browser playing along, and what a guest is told while the music rests. Kept
 * apart from the bar (which needs a browser and its audio) so that tests/unit/panel-listening.test.ts can run it as it
 * is.
 *
 * The bar tells the truth about the server's player: paused there, it says paused here (it said "In sync" over no
 * sound, beside a card saying "Paused"). Only playing is played along with; a track getting ready, or none, is waited
 * for.
 */
import type { Me, Player } from './api.ts';
import type { Words } from './i18n.ts';

/** How this browser plays along: not at all, waiting for a track, resting with the paused player, catching up with
 * the server's place, in time with it, held back by the browser, or failed. */
export type Sync = 'off' | 'waiting' | 'paused' | 'catching' | 'in-sync' | 'blocked' | 'failed';

/**
 * The bar's state while the server's player plays nothing here, before the audio itself is asked: off when this
 * browser does not listen, waiting while there is no track or it is getting ready, paused while the player is. Null
 * while it plays: then the audio says (catching up, in time, held back, failed).
 */
export function restingSync(listening: boolean, player: Pick<Player, 'status' | 'track'> | null): Sync | null {
  if (!listening) return 'off';
  if (!player?.track || player.status === 'idle' || player.status === 'loading') return 'waiting';
  if (player.status === 'paused') return 'paused';
  return null;
}

/** The line under the title in the bar: how this browser plays along, in words (nothing while it does not listen). */
export function syncText(
  sync: Sync,
  words: Pick<Words, 'waiting' | 'paused' | 'catchingUp' | 'inSync' | 'blocked' | 'listenFailed'>,
): string {
  return {
    off: '',
    waiting: words.waiting,
    paused: words.paused,
    catching: words.catchingUp,
    'in-sync': words.inSync,
    blocked: words.blocked,
    failed: words.listenFailed,
  }[sync];
}

/**
 * Whether the playing card tells a guest that the music plays here again when it resumes: a guest of a paused player
 * has no key to resume it (whoever may change the music does), and was told only "Paused · Nobody was listening".
 */
export function resumesForGuest(me: Pick<Me, 'kind'> | null, player: Pick<Player, 'status' | 'track'> | null): boolean {
  return me?.kind === 'guest' && player?.status === 'paused' && Boolean(player.track);
}
