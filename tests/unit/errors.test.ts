import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { words } from '../../panel/src/i18n.ts';
import { REASONS } from '../../src/core/reasons.ts';
import { sayError, sayFailure, sayNotice, translate } from '../../src/core/say.ts';
import { sayError as sayInDiscord } from '../../src/discord/errors.ts';
import { GROUPS, SETTINGS } from '../../src/settings/definitions.ts';

// The way to the setting that allows private network addresses, as the panel names each step in a language: its page,
// the area's tile, the choice in the area's sheet, and the setting itself.
function privatePath(lang: 'en' | 'ko'): string {
  const group = GROUPS.find((entry) => entry.id === 'media');
  const setting = SETTINGS.find((entry) => entry.name === 'JUKECORD_ALLOW_PRIVATE_ADDRESSES');
  assert.ok(group && setting && setting.group === 'media');
  return [words(lang).settings, group.label[lang], words(lang).chooseFetching, setting.label[lang]].join(' › ');
}

// The words keep a no-break space where a wrapped line must not break (core/say.ts together(): a number with its unit,
// a month with its day, Korean's "할 수 있음"): an expected text writes it as "⍽", so it can be seen.
const kept = (text: string) => text.replaceAll('⍽', String.fromCharCode(0xa0));

// Every file under src, for the messages the actions can give.
function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return entry.name.endsWith('.ts') ? [full] : [];
  });
}

describe('sayError', () => {
  it('has Korean for every fixed message an action can refuse with', () => {
    const messages = new Set<string>();
    for (const file of sources('src')) {
      for (const match of fs.readFileSync(file, 'utf8').matchAll(/new ActionError\(\s*'[a-z-]+',\s*'([^'$]+)'\s*\)/g)) {
        if (match[1]) messages.add(match[1]);
      }
    }
    assert.ok(messages.size > 15, `only ${messages.size} messages were found; is the pattern still right?`);
    // Every one of them: the panel shows the ones Discord never meets (browser-only and API-only refusals).
    for (const message of messages) {
      const korean = sayError(message, 'ko');
      assert.notEqual(korean, sayError(message, 'en'), `no Korean for "${message}"`);
    }
  });

  it('says what the player did by itself as a sentence, or after the title of the track it is about', () => {
    // Why it paused, beside the state that says "Paused": the word not said twice.
    assert.equal(sayNotice('paused with nobody listening', 'en'), 'Nobody was listening');
    assert.equal(sayNotice('paused with nobody listening', 'ko'), '듣는 사람이 없어 멈춤');
    // The notice's message as it is, for the API.
    // A finding with another inside it: what it is about stays, the reason is said in Korean; a reason no table has
    // leaves the whole as it came.
    assert.equal(
      translate(
        'PostgreSQL (db:5432/jukecord): nothing answers at db:5432 (is the database running, and is that its port?)',
        'ko',
      ),
      'PostgreSQL (db:5432/jukecord): 응답이 없음: db:5432(데이터베이스가 켜져 있는지, 그 포트가 맞는지 보세요)',
    );
    assert.equal(
      translate('ldap://dir.example.net: this machine cannot look up dir.example.net', 'ko'),
      'ldap://dir.example.net: 이 컴퓨터에서 dir.example.net 주소를 찾지 못함',
    );
    assert.equal(
      translate("the directory refused jukecord's service account: the name or the password is wrong", 'ko'),
      '디렉터리가 서비스 계정을 거절함: 이름이나 비밀번호가 틀림',
    );
    assert.equal(translate('MySQL (db:3306/x): something new', 'ko'), 'MySQL (db:3306/x): something new');
    assert.equal(translate('paused with nobody listening', 'ko'), '듣는 사람이 없어 멈춤');
    assert.equal(
      sayNotice('Neon Rain: taken out of the looping queue', 'en'),
      'Neon Rain: taken out of the looping queue',
    );
    assert.equal(sayNotice('Neon Rain: taken out of the looping queue', 'ko'), 'Neon Rain: 대기열 반복에서 뺌');
  });

  it('says why the player holds while the database does not answer, in both languages', () => {
    const notice = 'the database does not answer; the next track starts once it does';
    assert.equal(sayNotice(notice, 'en'), 'The database does not answer; the next track starts once it does');
    assert.equal(sayNotice(notice, 'ko'), '데이터베이스가 응답하지 않음: 응답하면 다음 곡을 재생함');
  });

  it('says a place in the track for a seek before its start, not a place in the queue', () => {
    assert.equal(sayError('the position must be 0 or more', 'ko'), kept('재생 위치는 0초⍽이상이어야 함'));
  });

  it('has Korean for pausing what is paused, playing on what gets ready, and the copy being made for Safari', () => {
    assert.equal(sayError('it is already paused', 'ko'), '이미 일시정지됨');
    assert.equal(sayError('the track is getting ready', 'ko'), kept('곡을 준비하는⍽중'));
    assert.equal(sayError('it is already paused', 'en'), 'It is already paused');
    assert.notEqual(
      sayError('jukecord is making the copy of this track for this browser; try again in a moment', 'ko'),
      'jukecord is making the copy of this track for this browser; try again in a moment',
    );
    // A track taken out of a loop, after its title.
    assert.equal(sayNotice('Neon Rain: taken out of the looping queue', 'ko'), 'Neon Rain: 대기열 반복에서 뺌');
  });

  it('has Korean for why a live connection, a change or audio is turned away', () => {
    for (const reason of [
      'too many changes at once; try again in a moment',
      'too many skips at once; try again in a moment',
      'jukecord is busy; try again in a moment',
      'jukecord has as many live connections as it allows',
      'too many live connections for this login; close a tab or two',
      'too many live connections from this address; close a tab or two',
      'too many failed logins from this address; try again in 10 minutes',
      'too many failed logins from this address; try again in 1 minute',
    ]) {
      assert.notEqual(sayError(reason, 'ko'), sayError(reason, 'en'), `no Korean for "${reason}"`);
    }
  });

  it('says a track over the length limit and a private address with the settings to change, in both languages', () => {
    assert.equal(
      sayError('"Long Mix" is longer than the 180 minute limit (Settings › Longest track)', 'ko'),
      '"Long Mix": 180분 제한보다 긴 곡(설정 › 가장 긴 곡)',
    );
    assert.equal(
      sayError('all 12 tracks are longer than the 180 minute limit (Settings › Longest track)', 'ko'),
      '12곡 모두 180분 제한보다 긴 곡(설정 › 가장 긴 곡)',
    );
    // The setting by its whole way in Settings, each step in the panel's own words (page, tile, the sheet's choice,
    // the setting: "Settings › Private network addresses" left out the two steps between, where the setting is found),
    // and no variable's name: people adding a track read it (the page names the variable where the environment sets
    // it).
    assert.equal(privatePath('en'), 'Settings › Media and limits › Fetching › Private network addresses');
    assert.equal(privatePath('ko'), '설정 › 미디어와 제한 › 받아 오기 › 사설망 주소');
    assert.ok(REASONS.privateNetwork.includes(privatePath('en')), REASONS.privateNetwork);
    assert.ok(
      sayError(REASONS.privateNetwork, 'ko').includes(privatePath('ko')),
      sayError(REASONS.privateNetwork, 'ko'),
    );
    assert.doesNotMatch(sayError(REASONS.privateNetwork, 'ko'), /JUKECORD_/);
    assert.doesNotMatch(REASONS.privateNetwork, /JUKECORD_/);
    // A player's failure on such a track keeps its title whole (no ": " in the reason to split it at), and names the
    // same way.
    assert.equal(
      sayFailure(`Neon Rain: ${REASONS.privateNetwork}`, 'en'),
      kept(
        'Could not play Neon Rain because its address is on a⍽private network (Settings › Media and limits › Fetching › Private network addresses allows those)',
      ),
    );
    assert.ok(
      sayFailure(`Neon Rain: ${REASONS.privateNetwork}`, 'ko').includes(privatePath('ko')),
      sayFailure(`Neon Rain: ${REASONS.privateNetwork}`, 'ko'),
    );
  });

  it('translates the messages with values, and every short reason', () => {
    assert.equal(sayError('the queue is full (1000 tracks)', 'ko'), '대기열이 가득 참(1000곡)');
    assert.equal(sayError('there is no playlist named "Road trip"', 'ko'), '"Road trip" 플레이리스트 없음');
    // A site's answer in words, not its number.
    assert.equal(sayError('the site answered 404', 'ko'), '사이트에 없음');
    assert.equal(sayError('position 9 is outside the queue (0-3)', 'ko'), '대기열 범위를 벗어난 위치(0~3)');
    assert.equal(
      sayError('Discord did not answer: timed out', 'ko'),
      kept('디스코드가 응답하지 않음: 잠시⍽뒤 다시 시도하세요'),
    );
    for (const reason of Object.values(REASONS))
      assert.notEqual(sayError(reason, 'ko'), sayError(reason, 'en'), reason);
    // A value goes where Korean needs no particle after it: "403으로" and "404로" cannot both follow one pattern.
    assert.equal(
      sayError('"half past" is not a time in the track (examples: 83, 1:23, 1m23s)', 'ko'),
      kept('시간으로 읽을⍽수⍽없음: "half past"(예: 83, 1:23, 1m23s)'),
    );
    // English is the message as a sentence; an unknown message stays English in Korean too.
    assert.equal(sayError('nothing is playing', 'en'), 'Nothing is playing');
    assert.equal(sayError('something new', 'ko'), 'Something new');
    // The refusals with a value that a panel can meet.
    assert.equal(sayError('this needs a control token', 'ko'), 'control 권한이 있는 토큰이 필요함');
    assert.equal(sayError('this needs an admin token', 'ko'), 'admin 권한이 있는 토큰이 필요함');
    assert.equal(
      sayError('a friend who may only look and listen cannot change the music', 'ko'),
      kept('보기만 하는 친구 로그인으로는 음악을 바꿀⍽수⍽없음'),
    );
    assert.equal(
      sayError("a friend cannot change the server's settings or tokens", 'ko'),
      kept('친구 로그인으로는 서버 설정이나 토큰을 바꿀⍽수⍽없음'),
    );
    assert.equal(sayError('no such address: GET /api/v1/nothing', 'ko'), '없는 주소: GET /api/v1/nothing');
    // Where a setting the environment sets is set, and the way out of a reset refused alone.
    assert.equal(
      sayError(
        'JUKECORD_DISCORD_TOKEN is set by JUKECORD_DISCORD_TOKEN_FILE in the environment jukecord starts with; change it there, then start jukecord again',
        'ko',
      ),
      'JUKECORD_DISCORD_TOKEN: jukecord를 시작하는 환경 변수 JUKECORD_DISCORD_TOKEN_FILE로 정해짐. 거기서 바꾸고 jukecord를 다시 시작하세요',
    );
    assert.equal(
      sayError('reset them together: JUKECORD_OIDC_ISSUER, JUKECORD_OIDC_CLIENT_ID', 'ko'),
      '함께 기본값으로 되돌리세요: JUKECORD_OIDC_ISSUER, JUKECORD_OIDC_CLIENT_ID',
    );
    // A limit of one track per person, in the singular, and in Korean as the plural is.
    assert.equal(
      sayError('each person may have 1 track in the queue here', 'ko'),
      kept('이 서버에서는 한 사람이 대기열에 1곡까지 추가할⍽수⍽있음'),
    );
    // jukecord's name keeps its small letter at the start of a sentence, as everywhere else.
    assert.equal(
      sayError('jukecord runs without a Discord bot here, so there are no roles', 'en'),
      kept('jukecord runs without a⍽Discord bot here, so there are no roles'),
    );
  });

  it('gives a reason as it is for the middle of a sentence, and the bot the same words as the panel', () => {
    // No capital: "Could not add: no such site".
    assert.equal(translate('no such site', 'en'), 'no such site');
    assert.equal(translate('no such site', 'ko'), kept('사이트를 찾을⍽수⍽없음'));
    assert.equal(translate('something new', 'ko'), 'something new');
    // The bot's door leads to the same table.
    assert.equal(sayInDiscord, sayError);
  });

  it('says a failed track in one sentence that names it and says why, in words', () => {
    // Not "Could not play: Neon Rain: the site answered 404" (two colons and a number).
    assert.equal(
      sayFailure('Neon Rain: the site answered 404', 'en'),
      'Could not play Neon Rain because the site does not have it',
    );
    // Korean puts the title first, set off by its colon, then the cause and the verb: no particle has to follow the
    // title, whatever letters it ends in ("사이트에 없는 곡이라 Neon Rain 재생하지 못함" read as a word left out).
    assert.equal(sayFailure('Neon Rain: the site answered 404', 'ko'), 'Neon Rain: 사이트에 없는 곡이라 재생하지 못함');
    // A title with a colon of its own: only what follows the last one is the reason; English adds no colon, Korean
    // only the one after the whole title.
    assert.equal(
      sayFailure('Part II: The Valley: no such site', 'en'),
      'Could not play Part II: The Valley because there is no such site',
    );
    assert.equal(
      sayFailure('Part II: The Valley: no such site', 'ko'),
      kept('Part II: The Valley: 사이트를 찾을⍽수⍽없어 재생하지 못함'),
    );
    // Every reason a player can give, and a site's every kind of answer, reads so in both languages.
    const statuses = [400, 401, 403, 404, 410, 429, 451, 500, 502, 503].map((status) => `the site answered ${status}`);
    for (const reason of [...Object.values(REASONS), ...statuses]) {
      const english = sayFailure(`Neon Rain: ${reason}`, 'en');
      const korean = sayFailure(`Neon Rain: ${reason}`, 'ko');
      assert.ok(english.startsWith('Could not play Neon Rain because '), english);
      assert.ok(korean.startsWith('Neon Rain: ') && korean.endsWith(' 재생하지 못함'), korean);
      // What follows the title, in both: no colon of its own and no status number.
      for (const said of [english, korean.slice('Neon Rain: '.length)]) {
        assert.ok(!said.includes(':'), `a colon in "${said}"`);
        assert.ok(!/\d{3}/.test(said), `a status number in "${said}"`);
      }
    }
    // A reason with no words here yet is still said, after the track; Korean names what failed with no particle.
    assert.equal(sayFailure('Neon Rain: something new', 'en'), 'Could not play Neon Rain: something new');
    assert.equal(sayFailure('Neon Rain: something new', 'ko'), 'Neon Rain 재생 실패: something new');
  });

  it("says a site's answer in words wherever people read a reason, and leaves the API's message as it is", () => {
    for (const status of [403, 404, 410, 429, 451, 500, 503])
      for (const lang of ['en', 'ko'] as const)
        assert.ok(!/\d/.test(translate(`the site answered ${status}`, lang)), `${status} in ${lang}`);
    assert.equal(sayError('the site answered 404', 'en'), 'The site does not have it');
    assert.equal(translate('the site answered 503', 'en'), 'the site is having trouble');
    assert.equal(sayError('the site answered 403', 'ko'), '사이트가 거절함');
    // "This server" read as the Discord server beside its name: jukecord is the one YouTube refuses.
    assert.equal(sayError(REASONS.botCheck, 'en'), 'YouTube is refusing this jukecord for now');
  });
});
