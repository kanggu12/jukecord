/**
 * What the listening bar says of this browser playing along, and what a guest of a paused player is told
 * (panel/src/listening.ts). A guest listening along to a paused player saw "Listening" and "In sync" with no sound, and
 * the card's "Paused · Nobody was listening", with no word of what brings the music back.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Player } from '../../panel/src/api.ts';
import { words } from '../../panel/src/i18n.ts';
import { listenCalls, listenInCard, restingSync, resumesForGuest, syncText } from '../../panel/src/listening.ts';

// A player's state as the snapshots carry it, with only what these rules read.
const track = { id: 7, title: 'Paper Boats on the River' } as Player['track'];
const player = (status: Player['status'], withTrack = true) => ({ status, track: withTrack ? track : null });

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

describe("the listening bar's Listen key", () => {
  it('is the blue call to act only with something to hear: a track, or tracks waiting', () => {
    // A new host's empty screen had two blue keys, Listen here beside Add, and the bar's asked for a press that
    // brought no sound.
    assert.equal(listenCalls(player('idle', false), 0), false);
    // No state yet: nothing known to hear.
    assert.equal(listenCalls(null, 0), false);
    // A track playing, paused or getting ready, or tracks waiting for Play: there is something to hear.
    assert.equal(listenCalls(player('playing'), 0), true);
    assert.equal(listenCalls(player('paused'), 0), true);
    assert.equal(listenCalls(player('loading'), 0), true);
    assert.equal(listenCalls(player('idle', false), 3), true);
  });
});
