/**
 * Where a link jukecord makes can be opened (panel/src/links.ts): a link at this machine's own address (no public
 * address set) opens on this computer only, and the Invite dialog says so, with where the host sets a public address,
 * in the settings page's own names (src/settings/definitions.ts), instead of a QR code a phone could not use.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { words } from '../../panel/src/i18n.ts';
import { opensHereOnly, reachableLink } from '../../panel/src/links.ts';
import { definition, GROUPS } from '../../src/settings/definitions.ts';

describe('where an invitation link opens', () => {
  it('tells a link at this machine’s own address from one at a public or a LAN address', () => {
    for (const url of [
      'http://localhost:8795/listen#abc',
      'http://LOCALHOST/auth/link/xyz',
      'http://127.0.0.1:8795/listen#abc',
      'http://127.1.2.3/listen#abc',
      'http://[::1]:8795/listen#abc',
    ])
      assert.equal(opensHereOnly(url), true, url);
    for (const url of [
      'https://music.example.com/listen#abc',
      'http://192.168.0.12:8795/listen#abc',
      'http://jukebox.local:8795/listen#abc',
      'http://localhost.example.com/listen#abc',
      'not an address',
    ])
      assert.equal(opensHereOnly(url), false, url);
  });

  it('gives a localhost link at the address the panel was opened at, and leaves it where the panel is on localhost', () => {
    // Opened at a LAN address: the link reaches the same jukecord there, and opens on a phone.
    assert.equal(
      reachableLink('http://localhost:8795/listen#abc', 'http://192.168.0.12:8795/'),
      'http://192.168.0.12:8795/listen#abc',
    );
    assert.equal(
      reachableLink('http://127.0.0.1:8795/auth/link/xyz?next=%2F', 'https://jukebox.example.com/stats'),
      'https://jukebox.example.com/auth/link/xyz?next=%2F',
    );
    // Opened on this machine: the link stays at its own address, which opens here only (the dialog says so).
    const here = reachableLink('http://localhost:8795/listen#abc', 'http://localhost:8795/');
    assert.equal(here, 'http://localhost:8795/listen#abc');
    assert.equal(opensHereOnly(here), true);
    assert.equal(opensHereOnly(reachableLink('http://localhost:8795/listen#abc', 'http://127.0.0.1:8795/')), true);
    // A link at a public address is left as it is.
    assert.equal(
      reachableLink('https://music.example.com/listen#abc', 'http://localhost:8795/'),
      'https://music.example.com/listen#abc',
    );
  });

  it('names where the host sets a public address as the settings page names it, in both languages', () => {
    const group = GROUPS.find((entry) => entry.id === definition('JUKECORD_PUBLIC_URL').group);
    assert.ok(group);
    for (const lang of ['en', 'ko'] as const) {
      const path = [words(lang).settings, group.label[lang], definition('JUKECORD_PUBLIC_URL').label[lang]].join(' › ');
      // The words keep no-break spaces where a line must not break: compared as plain spaces.
      const said = words(lang).inviteHereOnly.replace(/ /g, ' ');
      assert.ok(said.includes(path), `${lang}: "${said}" does not name ${path}`);
      // And no QR code's words: the link opens on this computer alone.
      assert.ok(!/scan|스캔/.test(words(lang).inviteShownOnceHere), lang);
    }
  });
});
