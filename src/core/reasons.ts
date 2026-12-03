/**
 * Why a track could not be got, said plainly. What yt-dlp and ffmpeg print is for the log; people see one of a few
 * short reasons (the panel and the bot translate these), so the same failure reads the same everywhere.
 */

/**
 * YouTube's "sign in to confirm you're not a bot", in the words yt-dlp passes on, and in the sentence jukecord puts in
 * their place (media/ytdlp.ts). Not "sign in to confirm" alone: that is also how YouTube asks for an age.
 */
export const BOT_CHECK = /confirm you.?re not a bot|prove it is not a bot/i;

/** The reasons a person can be shown; `the site answered N` carries the HTTP status. */
export const REASONS = {
  botCheck: 'YouTube is refusing this server for now',
  // Without ": " in it: a player's failure is its track's title, ": ", and one of these (core/say.ts splits there). The
  // way to the setting as the panel names it, step by step: its page, the tile, the sheet's choice and the setting
  // (tests/unit/errors.test.ts holds it to the panel's own words).
  privateNetwork:
    'that address is on a private network, which the host allows in Settings › Media and limits › Fetching › Private network addresses',
  unavailable: 'the video is unavailable',
  notYet: 'it has not started yet',
  nothingToPlay: 'there is nothing to play at that address',
  tooLarge: 'the file is too large',
  tooLong: 'getting it took too long',
  noSuchSite: 'no such site',
  nothingFound: 'nothing was found',
  failed: 'it could not be downloaded',
  offline: 'jukecord cannot reach the internet',
  // One site refused the connection (nothing listens at its port), where the others may answer.
  refused: 'the site did not take the connection',
  // A yt-dlp too old for YouTube whose version is not known (one that is, is named by it: YTDLP_TOO_OLD).
  ytdlpTooOld: 'this yt-dlp is too old for YouTube; update it, or name a newer one in JUKECORD_YTDLP',
  // The program that fetches or converts is not where jukecord runs (from source, before it was installed), with the
  // way on: every add and every search said "it could not be downloaded", and only the log knew why.
  ytdlpMissing: 'yt-dlp is not installed where jukecord runs; install it, or name it in JUKECORD_YTDLP',
  ffmpegMissing: 'FFmpeg is not installed where jukecord runs; install it, or name it in JUKECORD_FFMPEG',
  // A track a playlist file described, longer than the limit once its site said its real length (it is held to the
  // limit as every track added is, by the real length rather than the file's).
  overLimit: 'it is longer than Settings › Longest track allows',
} as const;

/**
 * The reason a proxy gives, as plainReason says it: "the proxy at proxy.example:3128 answered 407 Proxy Authentication
 * Required" (its status and its words), or "the proxy at proxy.example:3128 did not answer". Each has no ": " in it, as
 * every reason has none (see REASONS). The panel and the bot say them in words of their own (core/say.ts).
 */
export const PROXY_ANSWERED = /^the proxy at (\S+) answered (\d{3})(?: (.+))?$/;
export const PROXY_AWAY = /^the proxy at (\S+) did not answer$/;

/**
 * The reason a yt-dlp too old for YouTube is said with, by its version and the version YouTube needs, with the way on:
 * "yt-dlp 2025.04.30 is too old for YouTube, which needs 2025.11.12 or newer; update it (...), or name a newer one in
 * JUKECORD_YTDLP". It was "jukecord's yt-dlp is too old for YouTube", from source the system's own, with no way on.
 */
export const YTDLP_TOO_OLD = /^yt-dlp (\S+) is too old for YouTube, which needs (\S+) or newer; /;

// What the proxy the environment names said when it did not carry a request, as the address guard passes it on
// (media/egress.ts: "the proxy <its address> answered <status and words> for <site>", "the proxy <its address> did not
// answer (<why>)"), named by its host and port; null when the message names no proxy. It was said as jukecord not
// reaching the internet at all, the proxy's answer left in the log.
function proxyReason(message: string): string | null {
  // Its address without its scheme: the place people look for it.
  const at = (address: string): string => {
    try {
      return new URL(address).host;
    } catch {
      return address;
    }
  };
  const answered = /the proxy (\S+) answered (\d{3})([^'"\n]*?) for \S/.exec(message);
  if (answered) {
    // Its words as they came, with no ": " in them (a failure's reason follows its title's, core/say.ts).
    const words = (answered[3] ?? '').replaceAll(': ', ' ').trim();
    return `the proxy at ${at(answered[1] ?? '')} answered ${answered[2]}${words ? ` ${words}` : ''}`;
  }
  const away = /the proxy (\S+) did not answer/.exec(message);
  if (away) return `the proxy at ${at(away[1] ?? '')} did not answer`;
  return null;
}

/** The short reason for a failure, from the full text of the error. */
export function plainReason(message: string): string {
  // A yt-dlp older than YouTube needs (media/ytdlp.ts says so before its own words): whatever it said after, named by
  // its version (YTDLP_TOO_OLD).
  const old = /yt-dlp (\S+) is too old for YouTube, which needs (\S+) or newer/i.exec(message);
  if (old)
    return `yt-dlp ${old[1]} is too old for YouTube, which needs ${old[2]} or newer; update it (yt-dlp -U, pipx upgrade yt-dlp or the system's package), or name a newer one in JUKECORD_YTDLP`;
  if (/too old for YouTube/i.test(message)) return REASONS.ytdlpTooOld;
  // The program itself is not there (media/process.ts says it so, by its file's name); not a site's own "was not found".
  const missing = /^\S*(yt-dlp|ffmpeg)\S* was not found\b/i.exec(message)?.[1]?.toLowerCase();
  if (missing) return missing === 'ffmpeg' ? REASONS.ffmpegMissing : REASONS.ytdlpMissing;
  // Longer than the limit of tracks, by the length its site says (jukecord's own words, see REASONS.overLimit).
  if (message.includes(REASONS.overLimit)) return REASONS.overLimit;
  if (BOT_CHECK.test(message)) return REASONS.botCheck;
  if (/private network/i.test(message)) return REASONS.privateNetwork;
  // Nothing jukecord can play there: a page it does not know, no sound in it, or sound locked by DRM; or a direct
  // link to a file that is no audio, which FFmpeg cannot read (it was "the download failed", fetched again on every
  // pass of a looping queue). Before the check below, which "requested format is not available" would also match.
  if (
    /unsupported url|nothing playable|no video formats|requested format is not available|drm protected|invalid data found when processing input/i.test(
      message,
    )
  )
    return REASONS.nothingToPlay;
  // Removed, private, for members or Premium members only, age-restricted or blocked in this country: the site will
  // not give it.
  if (
    /video unavailable|private video|has been removed|is not available|members-only|only available to|age-restricted|confirm your age|inappropriate for some users|blocked it/i.test(
      message,
    )
  )
    return REASONS.unavailable;
  // A premiere or a live stream that has not begun.
  if (/premieres? in|premiere will begin|live event will begin/i.test(message)) return REASONS.notYet;
  if (/larger than jukecord fetches/i.test(message)) return REASONS.tooLarge;
  // The proxy that carries everything here refused, or did not answer: its own words, before the internet's (the
  // address guard puts "cannot reach the internet" before them).
  const proxy = proxyReason(message);
  if (proxy) return proxy;
  // The machine jukecord runs on reaches no site at all: no name server answers (the address guard says so in these
  // words), no route out. Before "no such site": an offline machine was told every name, even youtube.com's, did not
  // exist, and a search "could not be downloaded".
  if (
    /cannot reach the internet|no name server answered|EAI_AGAIN|Temporary failure in name resolution|ENETUNREACH|EHOSTUNREACH|Network is unreachable|No route to host/i.test(
      message,
    )
  )
    return REASONS.offline;
  // One site that refused the connection (nothing listens at its port: a media server at home turned off, a port typed
  // wrong): that site's own, not the internet's. It was said as jukecord reaching no internet, a moment's trouble to
  // ask again about, for a site that may stay so.
  if (/ECONNREFUSED|Connection refused/i.test(message)) return REASONS.refused;
  const status = /HTTP Error (\d{3})/i.exec(message)?.[1];
  if (status) return `the site answered ${status}`;
  if (/no such site|getaddrinfo|ENOTFOUND|Name or service not known|nodename nor servname/i.test(message))
    return REASONS.noSuchSite;
  if (/nothing was found/i.test(message)) return REASONS.nothingFound;
  if (/took longer|took too long|timed out|timeout/i.test(message)) return REASONS.tooLong;
  return REASONS.failed;
}

/**
 * Whether a failure is a moment's trouble, which asking again a little later may well get past: the time limit, the
 * network or a proxy not carrying the request, YouTube's check for bots, a site that asked jukecord to slow down or had
 * trouble of its own (429, 5xx). Not one about the address itself (nothing there, no such site, a video unavailable),
 * nor a yt-dlp too old for YouTube, which only its update changes.
 */
export function momentaryFailure(message: string): boolean {
  const reason = plainReason(message);
  if (reason === REASONS.tooLong || reason === REASONS.offline || reason === REASONS.botCheck) return true;
  // The proxy that carries everything here refused, or did not answer.
  if (PROXY_ANSWERED.test(reason) || PROXY_AWAY.test(reason)) return true;
  // The site's own answer: too many requests, or its servers' trouble.
  return /^the site answered (429|5\d\d)$/.test(reason);
}

/** Whether a failure is a yt-dlp too old for YouTube (by its version or not): the host's to update, not a moment's. */
export function ytdlpTooOld(message: string): boolean {
  const reason = plainReason(message);
  return reason === REASONS.ytdlpTooOld || YTDLP_TOO_OLD.test(reason);
}

/** Whether a failure is a program that is not there (yt-dlp, FFmpeg): the host's to install, not the address's fault. */
export function programMissing(message: string): boolean {
  const reason = plainReason(message);
  return reason === REASONS.ytdlpMissing || reason === REASONS.ffmpegMissing;
}

/**
 * Whether a failure says something about the track itself that trying again will not change: removed, private,
 * members-only, age-restricted, blocked, an address with nothing playable, a file too large, a page that is gone (404,
 * 410) or withheld for legal reasons (451), an address refused as private. A failure of the network, the site's
 * servers or a time limit is not, and neither is a premiere still to come: the same track may work later.
 */
export function permanentFailure(message: string): boolean {
  const reason = plainReason(message);
  // The short reasons that describe the track; everything else describes the moment.
  const forGood: readonly string[] = [
    REASONS.overLimit,
    REASONS.unavailable,
    REASONS.nothingToPlay,
    REASONS.privateNetwork,
    REASONS.tooLarge,
    'the site answered 404',
    'the site answered 410',
    'the site answered 451',
  ];
  return forGood.includes(reason);
}
