/**
 * The panel's words as people read them (panel/src/i18n.ts): a wrapped line never splits a number from its unit or
 * Korean's "쓸 수 있음" (core/say.ts together()), and one thing has one name wherever it is shown. The 0.3.2 review
 * found "within 10 / minutes", "쓸 / 수 있음", one autoplay mode and one sound under two names each, and "유튜브" beside
 * "YouTube" on one Korean screen.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { loginRefusal, retrySeconds, wholeEnd, words } from '../../panel/src/i18n.ts';
import { sayError, sayNotice, together, translate } from '../../src/core/say.ts';

// Where a no-break space stands, an expected text writes "⍽", so it can be seen.
const NBSP = String.fromCharCode(0xa0);
const kept = (text: string) => text.replaceAll('⍽', NBSP);

// Every line a table holds: its strings, and what its functions give for made-up values. A function is tried with
// counts, then with words (a name, a time: "Mina", "5 min"), then with days' [year, month, day] (dayRange takes two).
function lines(value: unknown, where = 'words'): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap((item, at) => lines(item, `${where}[${at}]`));
  if (typeof value === 'function') {
    const call = value as (...args: unknown[]) => unknown;
    const tries: unknown[][] = [
      [10, 2, 3],
      ['Mina', '5 min', 'Night Owls'],
      [[2025, 11, 14], [2026, 1, 13], true],
    ];
    for (const args of tries) {
      try {
        return lines(call(...args), where);
      } catch {
        // Not values of this kind: the next try.
      }
    }
    throw new Error(`no made-up values fit ${where}`);
  }
  if (value && typeof value === 'object')
    return Object.entries(value).flatMap(([key, item]) => lines(item, `${where}.${key}`));
  return [];
}

describe('lines that wrap keep what reads as one', () => {
  it('keeps a number with its unit, a month with its day, and "ago" with its time', () => {
    assert.equal(together('works once within 10 minutes'), kept('works once within 10⍽minutes'));
    assert.equal(together('15 h ago'), kept('15⍽h⍽ago'));
    assert.equal(together('59 h 22 min'), kept('59⍽h 22⍽min'));
    assert.equal(together('Works until Nov 14, 00:38'), kept('Works until Nov⍽14, 00:38'));
    assert.equal(together('November 2026 in music'), kept('November⍽2026⍽in music'));
    // A word that only starts like a month is not one.
    assert.equal(together('Marcus 2'), 'Marcus 2');
  });

  it("keeps Korean's bound words with the word before them, and leaves words that start like them alone", () => {
    assert.equal(together('10분 안에 한 번만 쓸 수 있음'), kept('10분⍽안에 한 번만 쓸⍽수⍽있음'));
    assert.equal(together('Mina 님이 5분 전 만듦'), kept('Mina⍽님이 5분⍽전 만듦'));
    assert.equal(together('가사를 찾는 중'), kept('가사를 찾는⍽중'));
    assert.equal(together('11곡 · 총 33분'), kept('11곡 · 총⍽33분'));
    assert.equal(together('2025년 11월 14일까지'), kept('2025년⍽11월⍽14일까지'));
    // "중복" and a count of tracks ("곡 수") are words of their own.
    assert.equal(together('중복 제거'), '중복 제거');
    assert.equal(together('한 사람당 곡 수'), '한 사람당 곡 수');
    // 등 with what it lists, as 0.4.0's empty queue kept "SoundCloud 등의"; a word that starts with it stays apart.
    assert.equal(together('YouTube, SoundCloud 등의 링크'), kept('YouTube, SoundCloud⍽등의 링크'));
    assert.equal(together('사이트 등록'), '사이트 등록');
    assert.equal(together('높은 등급'), '높은 등급');
  });

  it('keeps English\'s "a" and "an" with the word they come before, never "is a / vote"', () => {
    assert.equal(together('Skip is a vote'), kept('Skip is a⍽vote'));
    assert.equal(together('A link (a test) for an hour'), kept('A⍽link (a⍽test) for an⍽hour'));
    // Words that only start like them, and an "a" that ends the line, are left alone.
    assert.equal(together('as about Anna and Mina a'), 'as about Anna and Mina a');
  });

  it('changes nothing the second time', () => {
    const once = together('A login link, which works once within 10 minutes: 쓸 수 있음');
    assert.equal(together(once), once);
  });

  it('holds for every line of the panel in both languages', () => {
    for (const lang of ['en', 'ko'] as const) {
      const all = lines(words(lang));
      assert.ok(all.length > 400, `only ${all.length} lines in ${lang}`);
      for (const line of all) assert.equal(together(line), line, `${lang}: "${line}" can break where it reads as one`);
    }
  });

  it('holds for the refusals people read, in both languages', () => {
    assert.equal(
      sayError('only people listening can vote to skip', 'ko'),
      kept('듣고 있는 사람만 건너뛰기에 투표할⍽수⍽있음'),
    );
    assert.equal(sayError('the queue is full (500 tracks)', 'en'), kept('The queue is full (500⍽tracks)'));
    // The message as it is, for the API and the command line, keeps its plain spaces.
    assert.equal(translate('the queue is full (500 tracks)', 'en'), 'the queue is full (500 tracks)');
  });

  it('keeps the friend invite\'s "10 minutes" and "쓸 수 있음" whole, never split over two lines', () => {
    assert.ok(words('en').inviteFriendHint.includes(kept('within 10⍽minutes')));
    assert.ok(words('ko').inviteFriendHint.includes(kept('쓸⍽수⍽있음')));
  });
});

describe('the login page’s way in for the host', () => {
  it('names the release’s programs beside Compose, and the source’s own command, in both languages', () => {
    for (const lang of ['en', 'ko'] as const) {
      const said = words(lang);
      // `./jukecord open` is the launcher's word as much as the front door's; from source there is no `jukecord`.
      // Read with its no-break spaces as spaces: a line keeps its last words together (wholeEnd).
      assert.match(said.loginCompose.replaceAll(NBSP, ' '), lang === 'en' ? /release's programs/ : /릴리스 프로그램/);
      assert.ok(said.loginSource.length > 0);
      assert.doesNotMatch(said.loginElsewhere, lang === 'en' ? /source/ : /소스/);
    }
    // The commands themselves, as the page writes them.
    const page = fs.readFileSync(new URL('../../panel/src/views/pages.ts', import.meta.url), 'utf8');
    for (const command of ['./jukecord open', 'jukecord link', 'node src/cli/main.ts link']) {
      assert.ok(page.includes(`h('code', null, '${command}')`), command);
    }
  });
});

describe('one name for one thing', () => {
  it('names the autoplay mode from past plays the same on its key and in its dialog, and never repeats the name in its hint', () => {
    for (const lang of ['en', 'ko'] as const) {
      const said = words(lang);
      const name = said.autoplayHistory.toLowerCase();
      assert.ok(said.autoplayKey.history?.toLowerCase().endsWith(name), `${lang}: ${said.autoplayKey.history}`);
      assert.ok(!said.autoplayHistoryHint.toLowerCase().includes(name), `${lang}: ${said.autoplayHistoryHint}`);
    }
    // Off is a state beside the other states, not a verb ("끄기"); the key says it as "반복 끔" does.
    assert.equal(words('ko').autoplayOff, '끔');
    assert.equal(words('ko').autoplayKey.off, '자동 재생 끔');
    // What the 30 are.
    assert.ok(words('en').autoplayHistoryHint.includes(kept('the last 30⍽played')));
    // Where the tracks come from, in words that hold with or without a Discord server: "이 서버" read as a Discord
    // server's on a jukecord that has none, and English said "played here".
    for (const lang of ['en', 'ko'] as const)
      assert.ok(!/server|서버/i.test(words(lang).autoplayHistoryHint), `${lang}: ${words(lang).autoplayHistoryHint}`);
    assert.ok(words('ko').autoplayHistoryHint.startsWith('여기서 재생한 곡에서'));
  });

  it('names the night sound the same on the voice card and in the sound dialog', () => {
    for (const lang of ['en', 'ko'] as const)
      assert.equal(words(lang).presets.night, words(lang).presetsShort.night, lang);
  });

  it('calls following the device the same for the theme and the language', () => {
    for (const lang of ['en', 'ko'] as const) assert.equal(words(lang).themeSystem, words(lang).languageAuto, lang);
  });

  it('writes YouTube and SoundCloud in Latin letters in Korean too, and the empty queue without brackets', () => {
    const korean = lines(words('ko')).join('\n');
    assert.ok(!/유튜브|사운드클라우드/.test(korean));
    for (const lang of ['en', 'ko'] as const) assert.ok(!/[()]/.test(words(lang).queueEmptyHint), lang);
  });

  it("names a playlist's key in the playlists dialog as its toast says what it did, and where, in both languages", () => {
    // It adds the playlist's tracks to the queue: "Load" beside "Added 4 tracks" and Korean's 추가 said two things, and
    // "Add" alone did not say where.
    for (const [lang, verb, where] of [
      ['en', 'add', 'queue'],
      ['ko', '추가', '대기열'],
    ] as const) {
      const said = words(lang);
      const key = said.load.toLowerCase();
      assert.ok(
        key.includes(verb) && said.added(4).toLowerCase().includes(verb),
        `${lang}: ${said.load} / ${said.added(4)}`,
      );
      assert.ok(key.includes(where), `${lang}: ${said.load}`);
    }
  });

  it("names Wrapped on its page and its picture with the key's word, in both languages", () => {
    for (const lang of ['en', 'ko'] as const) {
      const said = words(lang);
      const name = said.wrapped.toLowerCase();
      for (const time of [said.wrappedTwelve, said.wrappedYear('2026'), said.wrappedMonth('2026', 11)])
        assert.ok(said.wrappedTitle(time).toLowerCase().includes(name), `${lang}: ${said.wrappedTitle(time)}`);
      for (const year of [null, '2026'])
        assert.ok(said.inMusic(year).toLowerCase().includes(name), `${lang}: ${said.inMusic(year)}`);
    }
  });

  it('counts plays one way in Korean, and says why the player paused without saying "Paused" again', () => {
    // Never "224번 재생" beside "224회" on one page.
    assert.ok(!lines(words('ko')).some((line) => /\d번/.test(line)));
    assert.equal(words('ko').songFacts(141, 224), '141일에 걸쳐 224회 재생');
    for (const lang of ['en', 'ko'] as const) {
      const why = sayNotice('paused with nobody listening', lang);
      assert.ok(!why.toLowerCase().includes(words(lang).paused.toLowerCase()), `${lang}: ${why}`);
    }
  });

  it('says on Skip that the vote is cast in words beside the count, and no "투표함" (a ballot box)', () => {
    for (const lang of ['en', 'ko'] as const) {
      const before = words(lang).votesCount(1, 2, false);
      const after = words(lang).votesCount(1, 2, true);
      assert.notEqual(after, before, lang);
      assert.ok(before.endsWith('1/2') && after.endsWith('1/2'), `${lang}: "${before}" / "${after}"`);
    }
    // After the key's word and its dot: "Skip · voted 1/2" ("Skip vote cast 1/2" ran on as one phrase).
    assert.equal(words('en').votesCount(1, 2, true), 'voted 1/2');
    assert.equal(words('ko').votesCount(1, 2, true), '투표 완료 1/2');
    assert.ok(!lines(words('ko')).some((line) => line.includes('투표함')));
  });
});

describe("the log's levels", () => {
  // What is said, with no-break spaces read as spaces.
  const plain = (text: string) => text.replaceAll(NBSP, ' ');

  it("names the log's levels as the least each keeps, as its filter keeps the ones above too", () => {
    // "Info" chosen showed the warnings and errors too: each but the first and the last says so.
    assert.deepEqual(
      ['levelAll', 'levelInfo', 'levelWarn', 'levelError'].map((key) => plain(String(words('en')[key as 'levelAll']))),
      ['All', 'Info and up', 'Warnings and up', 'Errors'],
    );
    assert.deepEqual(
      ['levelAll', 'levelInfo', 'levelWarn', 'levelError'].map((key) => plain(String(words('ko')[key as 'levelAll']))),
      ['전체', '정보 이상', '경고 이상', '오류'],
    );
  });
});

describe("a sentence's last words, kept together", () => {
  it('keeps the last two words of a sentence together, the last three of a long one, and leaves short lines alone', () => {
    // The panel's paragraphs fill their lines and keep one word off a last line: kept together, the words count as one
    // there ("... logs that browser out at once" left "out at once" under a full line, the walk's lone-word).
    assert.equal(wholeEnd('Shown once: copy it now, please'), kept('Shown once: copy it now,⍽please'));
    assert.equal(
      wholeEnd('Every browser logged in here: ending a login logs that browser out at once'),
      kept('Every browser logged in here: ending a login logs that browser out⍽at⍽once'),
    );
    for (const line of ['Play it next', 'Shown once: copy it now', 'Nov⍽14, 2025 – Nov⍽13, 2026'])
      assert.equal(wholeEnd(kept(line)), kept(line), line);
  });

  it('changes nothing the second time, and keeps what the words already keep', () => {
    for (const line of [
      'jukecord runs without a Discord bot here, so it cannot join voice',
      'Added 1 track · 3 left out: your limit in the queue',
      '여기에 로그인한 모든 브라우저: 로그인을 끝내면 그 브라우저가 바로 로그아웃됨',
    ])
      assert.equal(wholeEnd(wholeEnd(line)), wholeEnd(line), line);
    // Every sentence of the tables is kept so already: the panel's words, as shown.
    assert.equal(words('en').loginsHint, wholeEnd(words('en').loginsHint));
    assert.ok(words('en').loginsHint.endsWith(kept('out⍽at⍽once')));
  });
});

describe('a login held back, and an add that started playing', () => {
  // What is said, with no-break spaces read as spaces (where a line keeps words together is held above, for every line).
  const plain = (text: string) => text.replaceAll(NBSP, ' ');

  it('says when to try again in the minutes jukecord gave, never ten minutes whatever was left of them', () => {
    const en = words('en');
    const ko = words('ko');
    // jukecord's seconds (the address's retry, an answer's Retry-After) in whole minutes, rounded up, as it says them.
    assert.equal(plain(loginRefusal(en, 'too-many', 95)), 'Too many failed logins: try again in 2 minutes');
    assert.equal(plain(loginRefusal(en, 'too-many', 30)), 'Too many failed logins: try again in 1 minute');
    assert.equal(plain(loginRefusal(ko, 'too-many', 600)), '로그인 실패가 너무 많음: 10분 뒤 다시 시도하세요');
    // No time given: no number the panel cannot know; another code its own sentence, an unknown one the plain one.
    assert.doesNotMatch(loginRefusal(en, 'too-many', null), /10 minutes/);
    assert.doesNotMatch(loginRefusal(ko, 'too-many', null), /10분/);
    assert.equal(plain(loginRefusal(en, 'ended', null)), 'Your login has ended: log in again');
    assert.equal(plain(loginRefusal(ko, 'ended', null)), '로그인이 끝남: 다시 로그인하세요');
    // A login whose way in is off is kept: it is told to use another way, or this one once it is back.
    assert.match(plain(loginRefusal(en, 'way-off', null)), /log in another way/);
    assert.match(plain(loginRefusal(ko, 'way-off', null)), /다른 방법으로 로그인/);
    assert.equal(loginRefusal(en, 'made-up', 60), en.loginFailed);
  });

  it("reads the address's seconds only as jukecord writes them, up to an hour", () => {
    assert.equal(retrySeconds('95'), 95);
    assert.equal(retrySeconds('3600'), 3600);
    // Anyone may write the address: words, a negative, a fraction, zero or a day are no time of jukecord's.
    for (const text of [null, '', 'soon', '-5', '1.5', '0', '86400'])
      assert.equal(retrySeconds(text), null, String(text));
  });

  it('says a track that began at once plays, not that it was added to the queue it is not in', () => {
    assert.equal(plain(words('en').addedPlaying(1)), 'Playing now');
    assert.equal(plain(words('en').addedPlaying(2)), 'Playing now · 1 more queued');
    assert.equal(plain(words('en').addedPlaying(4)), 'Playing now · 3 more queued');
    assert.equal(plain(words('ko').addedPlaying(1)), '바로 재생함');
    assert.equal(plain(words('ko').addedPlaying(3)), '바로 재생함 · 2곡은 대기열에 추가함');
  });
});

describe('Korean written for the page', () => {
  // What is said, with no-break spaces read as spaces.
  const plain = (text: string) => text.replaceAll(NBSP, ' ');

  it('says the server tile, the restart, the invitation and a secret to type again as Korean says them', () => {
    const ko = words('ko');
    // Where people open the panel: "열 수 있음", not the rare "엶" of "opens the panel" put word by word.
    assert.equal(plain(ko.areaServerAt('music.example.net')), 'music.example.net에서 패널을 열 수 있음');
    assert.equal(plain(ko.areaServerLocal('8795')), '이 컴퓨터 주소로 패널을 열 수 있음(포트 8795)');
    assert.ok(!lines(ko).some((line) => line.includes('엶')));
    // The restart's question: the panel connects again once jukecord is back ("패널도 함께 돌아옴" read as translated).
    assert.equal(
      plain(ko.setRestartText('Docker')),
      'jukecord가 멈춘 뒤 Docker가 다시 시작함. 그동안 음악이 몇 초 멈추고, 패널은 jukecord가 돌아오면 다시 연결됨.',
    );
    // What the host does in Discord, as a Korean page says it (Discord "asked the server to put" read as translated).
    assert.equal(plain(ko.inviteText), '디스코드에서 봇을 넣을 서버를 고르고 채널 보기, 연결, 말하기 권한을 허용함.');
    // One register through the line (it asked "…하세요" and then said "…않음").
    assert.equal(plain(ko.setRetype), '다시 입력해야 함. 저장한 비밀 값은 새 주소로 보내지 않음');
    // Where nothing starts jukecord again, said in the page's words for it, never "감독 프로그램" (a supervisor put word
    // by word), for a restart and for a move alike.
    for (const refusal of [
      'nothing would start jukecord again here (it runs without a supervisor, as in a terminal): stop it and start it yourself',
      'a database move ends in a restart, and nothing would start jukecord again here (it runs without a supervisor, as in a terminal): stop it and copy with jukecord db copy',
    ]) {
      const said = plain(sayError(refusal, 'ko'));
      assert.ok(
        !said.includes('감독') && said.includes('다시 시작해 줄 프로그램이 없음(터미널 등에서 직접 실행 중)'),
        said,
      );
    }
  });
});

describe('the music screens in Korean, and the cards named for what they hold', () => {
  it('ends its state lines in nouns, as the rest do, never in "~세요"', () => {
    // Lines that say a state and what follows from it on the player's screens: the empty queue's, a toast's, the bar's,
    // the invite's, a copy's. Some of them ended "~세요" among lines that end in nouns ("대기열이 비어 있음").
    const ko = words('ko');
    const said = {
      queueEmptyHint: ko.queueEmptyHint,
      reload: ko.reload,
      networkFailed: ko.networkFailed,
      blocked: ko.blocked,
      notCopied: ko.notCopied,
      linkNotCopied: ko.linkNotCopied,
      textNotCopied: ko.textNotCopied,
      shownOnce: ko.shownOnce,
      inviteShownOnce: ko.inviteShownOnce,
      inviteShownOnceHere: ko.inviteShownOnceHere,
    };
    for (const [name, line] of Object.entries(said)) assert.doesNotMatch(line, /요\.?$/, `${name}: ${line}`);
  });

  it('asks whether to clear the queue in one plain sentence, not in notes', () => {
    // "13곡이 대기열에서 빠짐. 현재 곡은 그대로." read as two notes, the second with no verb.
    for (const n of [1, 13]) {
      const said = words('ko').clearText(n);
      assert.match(said, /^[^.]+\.$/, said);
      assert.doesNotMatch(said, /그대로\.$/, said);
    }
  });

  it('names the voice card for what it holds where there is no bot, in both languages', () => {
    // "Voice channel" stood over "No Discord bot here: the music plays in browsers".
    for (const lang of ['en', 'ko'] as const) {
      const named = words(lang).listeningTogether;
      assert.ok(named.trim(), lang);
      assert.notEqual(named, words(lang).voice, lang);
    }
  });
});
