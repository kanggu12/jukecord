/**
 * Whether the keys that act on the player may be pressed, and what the playing card's head says of the live
 * connection. Kept apart from the views (which need a browser) so that tests/unit/panel-ready.test.ts can run it as it
 * is.
 *
 * The player's state comes over the live connection. Until it has come, nothing is known to act on: every key that
 * acts on the player is off (only the add card's were, and Sound, Invite, the history's hearts and Listen here looked
 * ready beside a card saying it was connecting). While the connection is away after it came (jukecord restarting, a
 * laptop's network gone), what the panel shows is the last state it had, which may be old: the card says it is
 * reconnecting, its clock and its rainbow stop where they are, and the keys are off again (the card said "Playing" with
 * its clock running while the bar said "Reconnecting", and a press went nowhere, its key busy with no word of why).
 */
import type { Player } from './api.ts';

// The live connection's state (live.ts, LiveStatus: connecting, open, closed, refused), read here by its words alone,
// so the server's own type check, which runs the tests that use this, need not take the browser's live.ts.
type Live = string;

/** Whether the live connection is away while the panel still shows the player's last state, which may be old. */
export function liveAway(player: unknown, live: Live): boolean {
  return player !== null && live !== 'open';
}

/** Whether keys that act on the player may be pressed: its state has come, and the live connection is up. */
export function playerReady(player: unknown, live: Live): boolean {
  return player !== null && live === 'open';
}

/** What the playing card's head says: the connection's state, or the player's (`player`, with its own words). */
export type HeadSays = 'refused' | 'connecting' | 'reconnecting' | 'stopped' | 'player';

/** The colours of the head's lamp, by what they mean (style.css's tones). */
export type HeadTone = 'bad' | 'pause' | 'play' | 'load' | 'idle';

/**
 * What the playing card's head says, and its lamp's colour. Refused for good, the connection's refusal (the colour of
 * a problem); before the first state, that it connects; with a state and the connection away, that it reconnects (both
 * the colour of a wait, as the bar's label says them): the state shown then may be old, so it is not said as now.
 * Otherwise the player's: stopped (unlit), or its state in its colour.
 */
export function headOf(player: Pick<Player, 'status'> | null, live: Live): { says: HeadSays; tone: HeadTone } {
  if (live === 'refused') return { says: 'refused', tone: 'bad' };
  if (player === null) return { says: 'connecting', tone: 'pause' };
  if (live !== 'open') return { says: 'reconnecting', tone: 'pause' };
  if (player.status === 'idle') return { says: 'stopped', tone: 'idle' };
  const tones = { playing: 'play', paused: 'pause', loading: 'load' } as const;
  return { says: 'player', tone: tones[player.status] };
}

/**
 * The key a keyboard's shortcut is pressed with beside Enter to play now, by the platform the browser says it runs on:
 * Cmd on a Mac (and an iPad or iPhone with a keyboard), where Ctrl+Enter is not the key; Ctrl elsewhere.
 */
export function commandKey(platform: string): 'Cmd' | 'Ctrl' {
  return apple(platform) ? 'Cmd' : 'Ctrl';
}

/**
 * Whether the page runs in Safari's engine, by the vendor the browser names (navigator.vendor): on iPhones and iPads
 * that is every browser. For what no other question tells, as how its WebAudio takes an audio element (playhead.ts).
 */
export function safariEngine(vendor: string): boolean {
  return vendor.startsWith('Apple');
}

/** The key that moves a queue row with an arrow, as its keyboard names it: Option on a Mac, Alt elsewhere. */
export function moveKey(platform: string): 'Option' | 'Alt' {
  return apple(platform) ? 'Option' : 'Alt';
}

// Whether a platform's keyboard is Apple's (a Mac's, or one beside an iPad or iPhone).
function apple(platform: string): boolean {
  return /^(mac|iphone|ipad|ipod)/i.test(platform.trim());
}

/**
 * Whether a key pressed is an input method's, still making a word (Korean, Japanese, Chinese): it is the word's, not the
 * panel's. On a Mac such a key comes with its own name (Enter, ArrowDown, Escape), and once more after the word is made
 * when the input method passes it on: an arrow went past the first search result, and an Enter was taken twice. Safari
 * ends the word before it says the key, so isComposing is false by then, and only the key's code (229, which every
 * browser gives a key the input method took) tells.
 */
export function composing(press: { readonly isComposing?: boolean; readonly keyCode?: number }): boolean {
  return press.isComposing === true || press.keyCode === 229;
}

/** The platform this browser says it runs on ("macOS", "MacIntel", "Win32"), or '' where it says none. */
export function browserPlatform(): string {
  const said = navigator as Navigator & { userAgentData?: { platform?: string } };
  return said.userAgentData?.platform || navigator.platform || '';
}
