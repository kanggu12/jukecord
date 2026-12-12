/**
 * What the listening bar says of this browser playing along, and what a guest of a paused player is told
 * (panel/src/listening.ts). A guest listening along to a paused player saw "Listening" and "In sync" with no sound, and
 * the card's "Paused · Nobody was listening", with no word of what brings the music back.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Player } from '../../panel/src/api.ts';
import { words } from '../../panel/src/i18n.ts';
import { formatFor, listenInCard, mainKey, restingSync, resumesForGuest, syncText } from '../../panel/src/listening.ts';

// A player's state as the snapshots carry it, with only what these rules read.
const track = { id: 7, title: 'Paper Boats on the River' } as Player['track'];
const player = (status: Player['status'], withTrack = true) => ({ status, track: withTrack ? track : null });

describe('the file a browser is given', () => {
  // What each says it plays (canPlayType), asked as the panel asks.
  const plays =
    (...types: string[]) =>
    (type: string) =>
      types.some((known) => type.startsWith(known)) ? 'probably' : '';

  it('is Apple’s container in Safari, which plays Ogg too but loses its place in it', () => {
    assert.equal(formatFor(plays('audio/x-caf', 'audio/ogg', 'audio/mpeg')), 'caf');
    // The older versions, which play Opus in nothing else.
    assert.equal(formatFor(plays('audio/x-caf', 'audio/mpeg')), 'caf');
  });

  it('is the Ogg Opus file itself in the others, and an MP3 where no Opus is played', () => {
    assert.equal(formatFor(plays('audio/ogg', 'audio/mpeg')), 'opus');
    assert.equal(formatFor(plays('audio/mpeg')), 'mp3');
  });
});

describe('the listening bar', () => {
  it('says paused while the server’s player is paused, never in sync over no sound', () => {
    assert.equal(restingSync(true, player('paused')), 'paused');
    for (const lang of ['en', 'ko'] as const) {
      const said = syncText(restingSync(true, player('paused')) ?? 'in-sync', words(lang));
      assert.equal(said, words(lang).paused, lang);
      assert.notEqual(said, words(lang).inSync, lang);
    }
  });

  it('waits with no track or one getting ready, says nothing while this browser does not listen, and leaves playing to the audio', () => {
    assert.equal(restingSync(true, player('idle', false)), 'waiting');
    assert.equal(restingSync(true, player('loading')), 'waiting');
    assert.equal(restingSync(true, null), 'waiting');
    assert.equal(restingSync(false, player('paused')), 'off');
    assert.equal(syncText('off', words('en')), '');
    assert.equal(restingSync(true, player('playing')), null);
  });
});

describe('a guest of a paused player', () => {
  it('is told the music plays here again when it resumes; whoever may resume it is not', () => {
    assert.equal(resumesForGuest({ kind: 'guest' }, player('paused')), true);
    assert.equal(resumesForGuest({ kind: 'host' }, player('paused')), false);
    assert.equal(resumesForGuest({ kind: 'user' }, player('paused')), false);
    assert.equal(resumesForGuest({ kind: 'guest' }, player('playing')), false);
    assert.equal(resumesForGuest({ kind: 'guest' }, player('paused', false)), false);
    assert.equal(resumesForGuest(null, player('paused')), false);
    for (const lang of ['en', 'ko'] as const) assert.ok(words(lang).resumesHere.trim(), lang);
  });
});

describe("the playing card's own Listen key", () => {
  it('is offered to whoever has no keys of the transport while a track plays here, until this browser listens', () => {
    // A guest's or a looking login's card said "Playing" over an empty row: the key is there while a track plays or
    // gets ready (between two tracks it would go and come back a moment later).
    assert.equal(listenInCard(false, false, player('playing')), true);
    assert.equal(listenInCard(false, false, player('loading')), true);
    // Listening already: the bar says how it plays along, and the card's key goes.
    assert.equal(listenInCard(false, true, player('playing')), false);
    // Whoever has the transport's keys has the bar's key beside them: no second one in the card.
    assert.equal(listenInCard(true, false, player('playing')), false);
    // Nothing to hear: paused, stopped, no track, no state yet.
    assert.equal(listenInCard(false, false, player('paused')), false);
    assert.equal(listenInCard(false, false, player('idle', false)), false);
    assert.equal(listenInCard(false, false, player('playing', false)), false);
    assert.equal(listenInCard(false, false, null), false);
    // Its words are the bar's key's, in both languages.
    for (const lang of ['en', 'ko'] as const) assert.ok(words(lang).listenHere.trim(), lang);
  });
});

describe("the player's page's main key", () => {
  const now = { onPlayer: true, player: player('playing'), queued: 3, control: true, typed: false, listening: false };
  it('is one at a time, what there is to do next', () => {
    // Playing and not heard here: Listen here. Pause and Add were blue beside it, and none of them stood out.
    assert.equal(mainKey(now), 'listen');
    assert.equal(mainKey({ ...now, player: player('loading') }), 'listen');
    // Heard here: nothing asks for a press.
    assert.equal(mainKey({ ...now, listening: true }), null);
    // Paused, or stopped with tracks waiting: Play, whether this browser listens or not.
    for (const listening of [true, false]) {
      assert.equal(mainKey({ ...now, player: player('paused'), listening }), 'play');
      assert.equal(mainKey({ ...now, player: player('idle', false), listening }), 'play');
    }
    // Nothing playing and nothing queued, or words typed in the add field: Add.
    assert.equal(mainKey({ ...now, player: player('idle', false), queued: 0 }), 'add');
    assert.equal(mainKey({ ...now, typed: true }), 'add');
    assert.equal(mainKey({ ...now, player: player('paused'), typed: true }), 'add');
  });

  it('is Listen here alone for someone who may not change the music, with something to hear', () => {
    const guest = { ...now, control: false };
    for (const status of ['playing', 'paused', 'loading'] as const)
      assert.equal(mainKey({ ...guest, player: player(status) }), 'listen');
    assert.equal(mainKey({ ...guest, listening: true }), null);
    assert.equal(mainKey({ ...guest, player: player('idle', false), queued: 0 }), null);
  });

  it("is none before the player's state has come, nor on a page with a main key of its own", () => {
    assert.equal(mainKey({ ...now, player: null }), null);
    assert.equal(mainKey({ ...now, onPlayer: false }), null);
  });
});
