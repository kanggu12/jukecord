import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  momentaryFailure,
  permanentFailure,
  plainReason,
  programMissing,
  REASONS,
  ytdlpTooOld,
} from '../../src/core/reasons.ts';
import { sayError as saidError, sayFailure as saidFailure } from '../../src/core/say.ts';
import { ytdlpFailure } from '../../src/media/ytdlp.ts';

describe('plainReason when this machine reaches nothing', () => {
  it('says jukecord cannot reach the internet, for a link and for a search, not "no such site" or "could not download"', () => {
    for (const message of [
      // yt-dlp through the address guard, which answers so when no name server answers.
      'ERROR: [youtube] abc: Unable to download webpage: <urlopen error Tunnel connection failed: 502 jukecord cannot reach the internet>',
      // yt-dlp on its own (private addresses allowed): Python's words.
      'ERROR: Unable to download webpage: <urlopen error [Errno -3] Temporary failure in name resolution>',
      'ERROR: Unable to download API page: <urlopen error [Errno 101] Network is unreachable>',
      // Node's own.
      'getaddrinfo EAI_AGAIN www.youtube.com',
      'connect EHOSTUNREACH 142.250.196.110:443',
    ]) {
      assert.equal(plainReason(message), REASONS.offline, message);
    }
    // A name that does not exist is still no such site.
    assert.equal(plainReason('Tunnel connection failed: 502 no such site'), REASONS.noSuchSite);
    assert.equal(plainReason('getaddrinfo ENOTFOUND nowhere.example'), REASONS.noSuchSite);
    // And it is a moment, not the track: a looping queue keeps it.
    assert.equal(permanentFailure('[Errno 101] Network is unreachable'), false);
  });
});

describe('plainReason when a program is not there', () => {
  it('names the program and where to name it, in both languages, as nothing of the track', () => {
    for (const [message, reason, korean] of [
      ['yt-dlp was not found', REASONS.ytdlpMissing, 'Neon Rain: yt-dlp가 설치되지 않아 재생하지 못함'],
      ['ffmpeg was not found', REASONS.ffmpegMissing, 'Neon Rain: FFmpeg가 설치되지 않아 재생하지 못함'],
    ] as const) {
      assert.equal(plainReason(message), reason);
      assert.equal(programMissing(message), true);
      assert.equal(permanentFailure(message), false);
      assert.equal(momentaryFailure(message), false);
      assert.equal(saidFailure(`Neon Rain: ${reason}`, 'ko').replaceAll(String.fromCharCode(0xa0), ' '), korean);
      assert.notEqual(saidError(reason, 'ko'), saidError(reason, 'en'));
    }
    // A site's own words that something was not found are the site's.
    assert.equal(programMissing('yt-dlp failed: ERROR: [site] 1: the album was not found'), false);
  });
});

describe('plainReason for a direct link to a file that is no audio', () => {
  it('says there is nothing to play at that address, a failure that stays (a looping queue lets it go)', () => {
    // FFmpeg's words, as the player logs them for a link to a page or a picture.
    const message = 'ffmpeg failed: pipe:0: Invalid data found when processing input';
    assert.equal(plainReason(message), REASONS.nothingToPlay);
    assert.equal(permanentFailure(message), true);
    assert.equal(momentaryFailure(message), false);
    // In both languages, as the reason after a title and as the cause of a track that could not be played.
    assert.equal(
      saidError(plainReason(message), 'ko').replaceAll(String.fromCharCode(0xa0), ' '),
      '그 주소에는 재생할 수 있는 것이 없음',
    );
    assert.equal(
      saidFailure(`notaudio: ${plainReason(message)}`, 'en'),
      'Could not play notaudio because there is nothing to play at its address',
    );
  });
});

describe('plainReason for one site that does not take the connection', () => {
  it("says that site refused, not that jukecord reaches no internet, and not as a moment's trouble", () => {
    for (const message of [
      // yt-dlp's words for a media server at home that is off, or a port typed wrong.
      "yt-dlp failed: ERROR: [generic] Unable to download webpage: [Errno 111] Connection refused (caused by TransportError('[Errno 111] Connection refused'))",
      'ERROR: [youtube:search] Unable to download webpage: [Errno 111] Connection refused',
      // Node's own.
      'connect ECONNREFUSED 192.168.1.20:8096',
    ]) {
      assert.equal(plainReason(message), REASONS.refused, message);
    }
    // The address guard's words when the whole internet is away stay those, whatever the connection said after.
    assert.equal(
      plainReason(
        'Tunnel connection failed: 502 jukecord cannot reach the internet: connect ECONNREFUSED 10.0.0.1:3128',
      ),
      REASONS.offline,
    );
    // Not a moment's trouble (no 503 with a time to ask again, no exit 4), and the track may work once the site is up.
    const refused = '[Errno 111] Connection refused';
    assert.equal(momentaryFailure(refused), false);
    assert.equal(permanentFailure(refused), false);
    // Said in both languages, as a reason and as the cause of a track that could not be played.
    assert.equal(saidError(REASONS.refused, 'ko'), '사이트가 연결을 받지 않음');
    assert.equal(
      saidFailure(`Home tune: ${REASONS.refused}`, 'en'),
      'Could not play Home tune because the site did not take the connection',
    );
    assert.match(saidFailure(`Home tune: ${REASONS.refused}`, 'ko'), /사이트가 연결을 받지 않아/);
  });
});

describe('plainReason behind a proxy that does not carry the request', () => {
  // yt-dlp's words for the address guard's answer when the proxy the environment names refused the tunnel or did not
  // answer (media/egress.ts), as a host's log showed them.
  const refused =
    "ERROR: [generic] Example: Unable to download webpage: ('Unable to connect to proxy', OSError('Tunnel connection failed: 502 jukecord cannot reach the internet: the proxy http://proxy.example:8889 answered 407 Proxy Authentication Required for upload.wikimedia.org:443'))";
  const away =
    "ERROR: [youtube:search] Unable to download webpage: ('Unable to connect to proxy', OSError('Tunnel connection failed: 502 jukecord cannot reach the internet: the proxy http://proxy.example:9999 did not answer (connect ECONNREFUSED 172.21.0.3:9999)'))";

  it('says what the proxy said, or that it did not answer, where it said that jukecord reaches no internet', () => {
    assert.equal(plainReason(refused), 'the proxy at proxy.example:8889 answered 407 Proxy Authentication Required');
    assert.equal(plainReason(away), 'the proxy at proxy.example:9999 did not answer');
    // A moment's trouble, not the track's.
    assert.equal(permanentFailure(refused), false);
  });

  it('says it in the panel’s and the bot’s words, in English and Korean', () => {
    const answered = plainReason(refused);
    const silent = plainReason(away);
    // As people read them, with the no-break spaces that keep a number and its word on one line as plain ones.
    const sayError = (message: string, lang: 'en' | 'ko') => saidError(message, lang).replaceAll('\u00a0', ' ');
    const sayFailure = (message: string, lang: 'en' | 'ko') => saidFailure(message, lang).replaceAll('\u00a0', ' ');
    assert.equal(
      sayError(answered, 'en'),
      'The proxy at proxy.example:8889 answered 407 Proxy Authentication Required',
    );
    assert.equal(sayError(answered, 'ko'), '프록시(proxy.example:8889)가 거절함: 407 Proxy Authentication Required');
    assert.equal(sayError(silent, 'ko'), '프록시(proxy.example:9999)가 응답하지 않음');
    // A track that could not be played for it: the cause in one sentence.
    assert.equal(
      sayFailure(`Neon Rain: ${answered}`, 'en'),
      'Could not play Neon Rain because the proxy at proxy.example:8889 answered 407 Proxy Authentication Required',
    );
    assert.equal(
      sayFailure(`Neon Rain: ${answered}`, 'ko'),
      'Neon Rain: 프록시(proxy.example:8889)가 407로 거절해서 재생하지 못함',
    );
    assert.equal(
      sayFailure(`Neon Rain: ${silent}`, 'ko'),
      'Neon Rain: 프록시(proxy.example:9999)가 응답하지 않아서 재생하지 못함',
    );
  });
});

describe('plainReason for a yt-dlp too old for YouTube', () => {
  it('names it by its version, with the way on, in English and Korean', () => {
    const reason = plainReason(
      "yt-dlp 2025.04.30 is too old for YouTube, which needs 2025.11.12 or newer (other sites and direct links play): update it the way it was installed (yt-dlp -U for yt-dlp's own program, pipx upgrade yt-dlp, the system's package), or name a newer one in JUKECORD_YTDLP; yt-dlp failed: ERROR: Requested format is not available",
    );
    assert.equal(
      reason,
      "yt-dlp 2025.04.30 is too old for YouTube, which needs 2025.11.12 or newer; update it (yt-dlp -U, pipx upgrade yt-dlp or the system's package), or name a newer one in JUKECORD_YTDLP",
    );
    const plain = (text: string) => text.replaceAll('\u00a0', ' ');
    assert.equal(
      plain(saidError(reason, 'ko')),
      'yt-dlp(2025.04.30)는 YouTube에 쓰기에는 너무 오래됨(2025.11.12 이상 필요): 설치한 방법으로 업데이트하거나(yt-dlp -U, pipx upgrade yt-dlp, 시스템 패키지) JUKECORD_YTDLP에 새 버전을 지정하세요',
    );
    assert.equal(
      plain(saidFailure(`Neon Rain: ${reason}`, 'ko')),
      'Neon Rain: yt-dlp(2025.04.30)가 YouTube에 쓰기에는 너무 오래돼서 재생하지 못함',
    );
    assert.equal(plain(saidFailure(`Neon Rain: ${reason}`, 'en')), `Could not play Neon Rain because ${reason}`);
  });
});

describe('permanentFailure', () => {
  it('tells a track that is gone for good from a moment of trouble', () => {
    // What the track is: trying again will not change it, so a looping queue lets it go.
    for (const message of [
      'ERROR: [youtube] abc: Video unavailable',
      'ERROR: [youtube] abc: Private video. Sign in if you have been granted access',
      'ERROR: Unsupported URL: https://example.com/page',
      'ERROR: unable to download video data: HTTP Error 404: Not Found',
      'HTTP Error 410: Gone',
      'that address is on a private network, which jukecord does not fetch from',
    ]) {
      assert.equal(permanentFailure(message), true, message);
    }
    // Said with the setting that allows such addresses, which the host may turn on.
    assert.equal(
      plainReason('192.168.1.5 is on a private network, which jukecord does not fetch from'),
      'that address is on a private network, which the host allows in Settings › Media and limits › Fetching › Private network addresses',
    );
    // What the moment is: the network, the site's servers, a refusal for now, a time limit.
    for (const message of [
      'HTTP Error 503: Service Unavailable',
      'HTTP Error 403: Forbidden',
      'HTTP Error 429: Too Many Requests',
      'Temporary failure in name resolution',
      'Sign in to confirm you’re not a bot',
      'ffmpeg took longer than 60 s',
      'yt-dlp failed: Connection reset by peer',
    ]) {
      assert.equal(permanentFailure(message), false, message);
    }
  });
});

describe('momentaryFailure and ytdlpTooOld', () => {
  it("tell a moment's trouble, which asking again later may get past, from the address's and from a yt-dlp too old", () => {
    for (const message of [
      'yt-dlp took longer than 10 s',
      'Temporary failure in name resolution',
      'Sign in to confirm you’re not a bot',
      'the proxy http://proxy.example:3128 did not answer (connect ECONNREFUSED)',
      'HTTP Error 429: Too Many Requests',
      'HTTP Error 502: Bad Gateway',
    ]) {
      assert.equal(momentaryFailure(message), true, message);
      assert.equal(ytdlpTooOld(message), false, message);
    }
    // About the address itself: asking again changes nothing.
    for (const message of [
      'ERROR: [youtube] abc: Video unavailable',
      'getaddrinfo ENOTFOUND nowhere.example',
      'nothing was found',
      'HTTP Error 404: Not Found',
      'HTTP Error 403: Forbidden',
    ]) {
      assert.equal(momentaryFailure(message), false, message);
    }
    // The host's to update, by its version or not.
    for (const message of [
      'yt-dlp 2025.04.30 is too old for YouTube, which needs 2025.11.12 or newer',
      'this yt-dlp is too old for YouTube',
    ]) {
      assert.equal(ytdlpTooOld(message), true, message);
      assert.equal(momentaryFailure(message), false, message);
    }
  });
});

describe('the reason people see, from what yt-dlp says', () => {
  it('names each failure as it reaches the player, and says whether trying again will change it', () => {
    // yt-dlp's last line as the fetch passes it on (ytdlpFailure), the short reason, and whether it is for good.
    const cases: [string, string, boolean][] = [
      [
        'ERROR: [youtube] abc: Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication.',
        REASONS.botCheck,
        false,
      ],
      [
        'ERROR: [youtube] abc: Sign in to confirm your age. This video may be inappropriate for some users. Use --cookies-from-browser or --cookies for the authentication.',
        REASONS.unavailable,
        true,
      ],
      [
        "ERROR: [youtube] abc: Private video. Sign in if you've been granted access to this video",
        REASONS.unavailable,
        true,
      ],
      [
        'ERROR: [youtube] abc: Video unavailable. This video has been removed by the uploader',
        REASONS.unavailable,
        true,
      ],
      [
        'ERROR: [youtube] abc: Join this channel to get access to members-only content like this video, and other exclusive perks.',
        REASONS.unavailable,
        true,
      ],
      ['ERROR: [youtube] abc: This video is only available to Music Premium members', REASONS.unavailable, true],
      ['ERROR: [youtube] abc: Premieres in 3 days', REASONS.notYet, false],
      ['ERROR: [youtube] abc: This live event will begin in 2 hours.', REASONS.notYet, false],
      ['ERROR: [generic] abc: This video is DRM protected', REASONS.nothingToPlay, true],
      [
        'ERROR: [youtube] abc: Requested format is not available. Use --list-formats for a list of available formats',
        REASONS.nothingToPlay,
        true,
      ],
      ['ERROR: Unsupported URL: https://example.com/page', REASONS.nothingToPlay, true],
      ['ERROR: unable to download video data: HTTP Error 403: Forbidden', 'the site answered 403', false],
      [
        'ERROR: [soundcloud] abc: Unable to download JSON metadata: HTTP Error 404: Not Found',
        'the site answered 404',
        true,
      ],
      [
        'ERROR: unable to download video data: HTTP Error 451: Unavailable For Legal Reasons',
        'the site answered 451',
        true,
      ],
      [
        'ERROR: Unable to download webpage: <urlopen error [Errno -2] Name or service not known>',
        REASONS.noSuchSite,
        false,
      ],
    ];
    for (const [stderr, reason, forGood] of cases) {
      const message = ytdlpFailure(stderr, 1);
      assert.equal(plainReason(message), reason, stderr);
      assert.equal(permanentFailure(message), forGood, stderr);
    }
    // jukecord's own: a direct file over what it fetches whole will not get smaller.
    const large = 'the file is larger than jukecord fetches whole (500MB)';
    assert.equal(plainReason(large), REASONS.tooLarge);
    assert.equal(permanentFailure(large), true);
  });
});
