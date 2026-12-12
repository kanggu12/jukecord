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

/** What the track's audio is asked for as (the server's src/web/files.ts, AudioFormat). */
export type AudioFormat = 'opus' | 'caf' | 'mp3';

/**
 * The format this browser plays best, by what it says it plays (`can`, the audio element's canPlayType). Safari gets its
 * own container first: the newer versions play Ogg Opus too, and say they do, but find a place in it by guessing from
 * the file's size, so what was heard was seconds away from where the element said it was. The rest play the file as it
 * is (Ogg Opus), and the Safari versions without Opus get MP3.
 */
export function formatFor(can: (type: string) => string): AudioFormat {
  if (can('audio/x-caf; codecs="opus"')) return 'caf';
  return can('audio/ogg; codecs="opus"') ? 'opus' : 'mp3';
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

/**
 * Whether the playing card offers this browser's Listen key: to someone with no keys of the transport (a guest, a
 * login that may only look) while a track plays or gets ready and this browser does not listen yet. Their card said
 * "Playing" over an empty row with no sound, the only way to hear it the bar's key in the window's far corner.
 */
export function listenInCard(
  transport: boolean,
  listening: boolean,
  player: Pick<Player, 'status' | 'track'> | null,
): boolean {
  // Gone once this browser listens (the bar says how it plays along then), and for whoever has the transport's keys.
  if (transport || listening || !player?.track) return false;
  // Getting ready counts as playing: between two tracks the key would go and come back a moment later.
  return player.status === 'playing' || player.status === 'loading';
}

/** The key of the player's page that stands out, in the main keys' blue: Add, the playing card's Play, or Listen here. */
export type MainKey = 'add' | 'play' | 'listen';

/**
 * Which of the player's page's keys is its main one, as it stands: one at a time, what there is to do next. Pause, Add
 * and Listen here were blue all at once, and none of them stood out.
 *
 * - Words in the add field, or nothing queued at all: Add.
 * - The music paused, or stopped with tracks waiting: Play (Resume).
 * - Playing, and not heard in this browser: Listen here. Someone who may not change the music has this one alone,
 *   whatever the player does.
 * - Playing and heard here: none, as nothing asks for a press.
 *
 * None before the player's state has come: which one it is would change a moment later. And none on another page, which
 * has a main key of its own: the listening bar's was a second blue one under the settings'.
 */
export function mainKey(now: {
  onPlayer: boolean;
  player: Pick<Player, 'status' | 'track'> | null;
  queued: number;
  control: boolean;
  typed: boolean;
  listening: boolean;
}): MainKey | null {
  if (!now.player || !now.onPlayer) return null;
  const music = Boolean(now.player.track) || now.queued > 0;
  if (now.control) {
    if (now.typed || !music) return 'add';
    if (now.player.status === 'paused' || now.player.status === 'idle') return 'play';
  }
  return music && !now.listening ? 'listen' : null;
}

// The listening bar's own press of its Listen key, set once the bar is made (views/listen.ts): the playing card's key
// makes the same press, inside the person's tap, which is what lets a phone's browser start the sound.
let listenPress: () => void = () => {};

/** Says what a press of the bar's Listen key does (the bar, once it is made). */
export function onListenPress(press: () => void): void {
  listenPress = press;
}

/** Presses the bar's Listen key from elsewhere (the playing card's own Listen key). */
export function pressListen(): void {
  listenPress();
}
