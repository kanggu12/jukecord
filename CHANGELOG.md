# Changelog

All notable changes to jukecord are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Each release's section here is its release notes.

## [Unreleased]

### Changed

- The split's Compose files run the newest builds of MySQL 8.4.13.1 and Valkey 8.1.13.
- The Windows programs' FFmpeg is built on the newest Debian trixie image.

## [0.7.5] - 2026-12-25

Updates of what jukecord runs on, with security fixes: ws, which the panel's live connection and the bot's connections
to Discord use, Node.js 26.15.1, the latest yt-dlp, and Grafana 13.4.1 in the monitoring example. The database stays at
schema 11: 0.5.x to 0.7.4 and this release open each other's databases.

### Security

- ws 8.23.4: before it, a peer that sent pings and stopped reading made jukecord keep every answer in memory until it
  ran out. glob and minimatch, which serve the panel's files, move to their fixed releases too.
- The monitoring example runs Grafana 13.4.1 (security fixes) and Prometheus 3.17.0.

### Changed

- The image and the release's programs run Node.js 26.15.1 and yt-dlp 2026.12.12, whose YouTube fixes keep tracks
  found. The programs' FFmpeg is built on the newest Alpine 3.25 image.
- fastify 5.12.10, mysql2 3.27.0, discord.js 14.29.0, ldapts 9.3.11 and TypeBox 1.4.12.
- The split's Compose files run the newest build of PostgreSQL 18.7.

## [0.7.4] - 2026-12-12

jukecord on a Mac, gone through from its first start to its sound. Listening in Safari keeps time with the server, where
it was seconds away and broke off every two seconds, and a Mac that plays music stays awake. The database stays at
schema 11: 0.5.x to 0.7.3 and this release open each other's databases.

### Added

- A Mac stays awake while a server plays: it went to sleep after a few minutes alone, and the bot fell silent in the
  middle of a track. With nothing playing it sleeps as before. This is for jukecord run on macOS itself (the release's
  program, or Node.js); for Docker the guide says which of the Mac's settings does it.
- The installation guide has a launch agent that starts jukecord with a Mac and keeps it running ("Starting with the
  machine, on macOS").
- API: a track's audio also comes in Apple's container, with `?format=caf`: the same Opus, not encoded again.
- macOS: where a download by a browser leaves macOS's mark on the program's folder, `start`, `up` and `doctor` say so,
  with the command that takes it off. Every track failed, with no word of why.

### Fixed

- Listening in Safari, on a Mac, an iPhone or an iPad: the sound is in time with the server. It was 3 to 6 seconds away
  after joining or a seek while the bar said "In sync", broke off every two seconds to catch up, and with a sound on
  (more bass, say) jumped by seconds. Each track is sent in Apple's own container, in which Safari finds its place, and
  what a start takes there is allowed for.
- Panel: with a Korean, Japanese or Chinese input method in Safari, the Enter that ends a word no longer sends it, and
  an arrow that ends one no longer skips a search's result.
- Panel: in Safari, a song's title and the panel's own words no longer end a line on an opening bracket ("Slow Trains ("
  over "Extended Mix)").
- Panel: the list of shortcuts names a Mac's own key for moving a track, Option.
- macOS: `./jukecord down` finds the jukecord of its folder however the folder's name was typed: in other capitals, or
  with Korean or accented letters, which macOS writes in two ways. It said that none was running.
- macOS: with Docker started by another user of the Mac, `./jukecord` says so. It named a Linux command.
- macOS: the commands jukecord prints to be copied (putting a backup back, say) quote a folder's name with a space in
  it, as `Application Support` has.
- macOS: the addresses named for other devices leave out the networks of virtual machines, which no other device is on.
- macOS: a power cut could leave the database file damaged, as macOS's own way of saving leaves data in the drive's
  cache. jukecord waits for the drive itself now.
- PostgreSQL, MySQL and MariaDB: a jukecord whose place another took while its connection to the database was lost
  stops at once. Now and then it noticed 5 seconds later. It wrote nothing in between, then as now.

## [0.7.3] - 2026-12-11

Updates of what jukecord runs on, with security fixes: Node.js 26.15.0, FFmpeg 7.1.6 built with OpenSSL 3.5.10, the
latest yt-dlp, and newer database and cache images for the split, with MySQL 8 still reached without TLS on its newer
driver. The database stays at schema 11: 0.5.x to 0.7.2 and this release open each other's databases.

### Added

- A MySQL address takes `server-public-key-path`, as MySQL's own client does: without TLS, a password goes encrypted
  with that file's key, and the server is never asked for its key.

### Changed

- The image and the release's programs run Node.js 26.15.0 (a security release), yt-dlp 2026.12.06 and FFmpeg 7.1.6.
  The programs' FFmpeg is built on Alpine 3.25, with OpenSSL 3.5.10 (security fixes).
- The split's Compose files run Valkey 8.1.13 (security fixes), PostgreSQL 18.7 and MySQL 8.4.13.1.
- MySQL and MariaDB are reached through mysql2 3.26.6, which no longer asks a MySQL server for its RSA public key over a
  connection without TLS by itself. jukecord asks for it in that case alone, as before: a MySQL 8 reached over plain TCP
  (a Compose network, 127.0.0.1) logs in after the server restarts, which failed with the new driver as it came.
- `CONTRIBUTING.md` is in `docs/` with the other guides.

## [0.7.2] - 2026-12-03

A calmer player page: one key stands out at a time, and a search's results have room on a laptop. The database stays at
schema 11: 0.5.x to 0.7.1 and this release open each other's databases.

### Changed

- Panel: one blue key at a time, the thing there is to do next: **Listen here** while music plays and is not heard in
  this browser, **Resume** while it is paused, **Add** with words in its field or with nothing queued. Pause, Add and
  Listen here were blue all at once.
- Panel: where a search's results and three rows of the queue do not both fit (a laptop's window), the results take the
  queue's place until they close, and the queue comes back where it was scrolled to. It was left as a head with no row
  under it.

### Fixed

- Settings: on a phone, a setting's details wrap between their parts, with no dot left at a line's end.
- PostgreSQL, MySQL and MariaDB: started again soon after its connection was cut on the way, jukecord could refuse to
  start because "another jukecord acts" on the database, if the server ended its old connection just as it looked whose
  it was. It tries again now; a running jukecord taking its database back does the same, where it stopped.

## [0.7.1] - 2026-12-03

Fixes for the first setup, the logins and the panel's everyday use: a host whose bot cannot reach Discord still gets to
the settings, a login link survives a chat's preview, held keys and quick presses do what was meant, and failures say
their reason. The database stays at schema 11: 0.5.x, 0.6.0, 0.7.0 and this release open each other's databases.

### Added

- The SSO sheet shows the return address the identity provider's client must list, with **Copy**. The settings API has
  it as `ssoRedirect`, and the bot a saved token belongs to as `discordBot`.
- `status` says when the database does not answer, and the status API has `databaseAnswers`.
- `np` says when the music stops after this track.

### Changed

- Opening a login link shows the panel's page, and that page logs in. A chat's preview of the link no longer uses it up,
  and a link opened again by the browser it logged in goes to the panel.
- API: a null, or a true or false, where a body's field takes neither is refused (400, naming it). It was read as 0 or
  1: a null volume muted the voice channel. A number written as text is still read.
- The command line refuses words a command does not take. `jukecord link read` made a login link for the host,
  `share 30` a link of seven days, and `remove 1 2` removed one track.
- `JUKECORD_PUBLIC_URL` with a path, as copied from the address bar, keeps its address alone: links made with the path
  opened no page.
- Phones: the playing card has its disc beside the title and all its keys in one row, so the queue shows on the first
  screen.

### Fixed

- A database address that names a folder (`sqlite:/data`) is refused. The folder was given a file's mode, and nothing
  could enter it after that, with the setting taken out again too.
- With Discord out of reach, the token refused, or the bot in no server yet, the panel opens for the host, with the
  reason and the way to the settings or to the bot's invitation. It said "connecting" for ever, the settings included.
- The bot's setup goes on after its token is saved: the invitation and the restart are there when the sheet is opened
  again, and the player's card says the bot joins after a restart. A panel left open over that restart starts again with
  the bot's servers; it stayed at "Reconnecting".
- Changing the issuer or the directory's address with the same secret typed again is saved; it asked for the secret
  again each time.
- SSO: after an account without a group, the next press asks which account to use, where the provider gave the same one
  again.
- Logging out says nothing about an ended login.
- The reasons of a directory, an identity provider, a database and Discord are said in words and in the panel's
  language (a wrong service password was "Code: 0x31").
- Run from source without yt-dlp or FFmpeg, the start says so, and an add or a search names the missing program.
- Panel: Space after a click on Skip plays or pauses (it skipped again), N held down skips once (it emptied the queue),
  and the shortcuts work after a click on a slider.
- Panel: quick presses of the arrows and of Alt with an arrow all count, words typed while a track is added stay, and a
  second press of a double click no longer closes what the first one opened.
- Panel: a connection that died without a word is noticed within 35 seconds, and at once when the tab comes back.
- Panel: a toast stays with the page it is about instead of showing in the next dialog, a refused new name stays in its
  dialog, and an empty name says it is required.
- Panel: the line being sung stays in sight when a phone is turned, and the year's saved picture has the panel's square
  corners.
- Statistics: a seek no longer counts as time listened.
- Two quick seeks: the second one's answer gives its own place.
- `./jukecord restart --help`, and `--help` after the other words of the front door and the launchers, says what they do
  instead of doing it. `./jukecord` works through a symbolic link, and `./jukecord db` builds a missing image with the
  usual line.
- Discord: titles, names and lyrics are shown as written ("f\*\*k" lost its stars), and the card of a listening link
  says until when it works.
- An address with a broken `%` in it is refused in the API's own shape, and two addresses added at once are refused with
  "add one address at a time".

## [0.7.0] - 2026-12-03

jukecord that stays up and says what it waits for, and a lighter panel: a bot that cannot log in no longer ends
jukecord, a second jukecord under a supervisor waits its turn instead of restarting in a loop, nothing is written
while the hold on the database is in doubt, a SQLite database is copied aside before a newer schema, and panels get a
queue's changes instead of the whole queue each time. The database stays at schema 11: 0.5.x, 0.6.0 and this release
open each other's databases.

### Added

- A bot that cannot log in (Discord out of reach, the token refused) leaves jukecord running browser-only. The log,
  `status`, `doctor`, the panel's Discord tile and bar, and the status API's `discordTrouble` say why in Discord's
  terms; jukecord tries again after 5 seconds, then after longer waits up to five minutes. A refused token waits for a
  new one.
- A SQLite database jukecord ran on is copied into `backups` (`jukecord-before-schema-<n>-<time>.db`) before it moves
  to a newer schema, and the start says so. For a database server the start says to back it up first, and so do the
  update steps of the guide, the release's `README.txt` and `./jukecord update`.
- A SQLite database whose data was moved to another database, from the panel or with `db copy`, keeps a note beside
  it. A later start on it, `db status` and the Database tile say where the data went; it started silently on the old
  data.
- What is typed in a settings sheet and not saved comes back after a reload, a tab closed and opened again, or Back
  and Forward. Secrets (a token, a password, a client secret) are never kept in the browser: those fields come back
  empty, marked to be typed again.
- The Discord login's step shows the return address Discord must list, with **Copy** and a link to the application's
  OAuth2 page, and fills in the application ID when the bot is set up. The settings API's answer has it as
  `discordRedirect`.
- Live updates: a client that connects with `patches=1` gets the whole queue once, then `queue-patch` messages with
  only what changed (docs/API.md). Clients that do not ask get the whole queue at each change, as before.
- A `JUKECORD_` variable that is no setting is said with the setting meant (`JUKECORD_LOGLEVEL`:
  `JUKECORD_LOG_LEVEL`), and a `TZ` the clock does not take with the zone to write (the clock kept UTC without a
  word). `doctor` says the daily backup's time with its zone.
- Run from source without `npm run build`, or with a build older than the panel's source, the start says to build it
  and the browser gets a page saying so (it got a JSON 404).

### Changed

- A second one-process jukecord on a database another one acts on waits when a supervisor runs it (Docker, Kubernetes,
  systemd, the release's launcher), where it exited into a restart loop: `/healthz` answers, `/readyz` answers 503
  with what it waits for, `jukecord status` and a page in the browser say it, and it starts once the other stops. Run
  by hand it is refused at once, as before.
- The jukecord that plays writes nothing while it is not sure it still acts alone: its hold is confirmed within 3
  seconds and taken again every second once lost (up to 30 seconds before). What waits is answered as in a database's
  outage, and goes on once the hold is back; found taken by another jukecord, this one stops.
- A database reached by two spellings (`.../jk` and `.../jk?schema=public`, a link to a SQLite file) is one database
  for the holds, which go by what the server says it is. A pooler in front of the database must pool sessions; one
  that pools transactions is said as such.
- Every copy into a database (the panel's move, `db copy`, `restore`) takes its target alone, and is refused where a
  running jukecord uses it. The panel's move emptied such a target. A copy that loses its hold on the target stops with
  nothing kept.
- API: a query parameter an operation does not take is refused (400, naming it), as a body field is; an empty body
  with `Content-Type: application/json` counts as `{}`; 413 names the limit, and 415 says JSON is wanted.
- Live updates: one connection may send ten messages a second, of them two `subscribe`, and each `subscribe` counts as
  a read of the login. A connection that sends more is closed with 1008.
- A playlist holds at most 2000 tracks, saved or imported. A longer queue's save is refused, naming the limit, and an
  import says how many of the file's tracks it kept (it cut a file at 500 without a word).
- A site that refuses the connection is said as that site's (404), not as jukecord reaching no internet (503, tried
  again for ever by a script). A direct link that is no audio says there is nothing to play there, and is not tried
  again.
- `restore` of a file that is no whole backup exits with code 1, not a typing mistake's 2.
- Panel: while the live connection is away, the playing card says it is reconnecting, its clock and disc stand still,
  and the keys that act on the player are off until it is back. Before the player's first state those keys are off
  too.
- Panel: a request jukecord does not answer ends after 10 seconds (3 minutes for an add, a search or an import) with
  "jukecord did not answer", and its key is free again.
- Panel: the keyboard stays on the key it is on while the live connection is away, and on Invite, Leave and a channel's
  Join as people come and go (it fell to the page).
- Panel: the step shown in a settings sheet has a light face with a blue ring, and a step whose check failed has the
  red mark. Examples in empty fields are said as examples, a field that must be filled says "Required", and moving the
  database by hand reads as a normal way, with **Copy** on its command.
- Panel: off the player's page the cover's light rests, so the settings' tiles and a sheet's shade stay neutral. With
  nothing playing and an empty queue, **Listen here** is a plain key and what to do is said once.
- Panel, on touch screens: every track's title is plain text, fields and a sheet's links are a finger's height, and
  the question before clearing the queue is a sheet at the window's foot.
- The image and the programs no longer carry the panel's source maps (1.9 MB); `npm run build -- --maps` makes them.

### Fixed

- Speed: with 1,000 panels open on a queue of 1,000 tracks, each change sends 0.4% of what it did (125 MiB/s down to
  0.46 with three changes a second), and an open panel's main thread is busy a fifth to a third of what it was. A
  queue is read in 2 statements instead of 9 with eight people in it, and a track moved in 3 whatever the queue's
  length (103 at 10,000 tracks).
- The cover's light is drawn small and scaled up (three layers were blurred at the window's full size), and a first
  visit asks once for the history, the likes and each cover.
- A queue's rows keep their covers while the connection is away, and only the rows that changed are drawn again.
- With the queue on PostgreSQL, two changes a few milliseconds apart could leave a panel with an older queue until its
  next change.
- `db copy` refused because its target holds data leaves an older jukecord's database as it was (it had moved it to the
  newer schema, which the older jukecord then refused).
- The glass is frosted in Safari 18, which drew the panes with no blur behind them.
- A row dragged while the queue changes lands where it was dropped, and a settings change that meets another made
  meanwhile says the new value it goes from.
- The log's tools no longer stand pushed to the right of a second line in a window of 680 to 800 px in English.
- A quick restart no longer waits a minute for its own earlier database session where the server ends it sooner; a
  MySQL session number given again after the server's restart is never taken for jukecord's own.
- Each site of an imported file is checked once, and an import is refused as a moment's trouble when no name server
  answers (its entries were left out without a word, after about 4 seconds each).
- Asked at another port than its data folder's jukecord listens on, a command says at once where that one listens (it
  waited 30 seconds and quoted an unrelated line).
- `./jukecord up` waits as long as the start says it waits and says what for; run between two of Docker's restarts, it
  says why the last start stopped (the reason was blank).
- A release started on a port that a jukecord with another data folder holds is told to stop that one or take a port
  of its own.
- A MariaDB reached by `mysql://` is called MariaDB by `db copy` and `restore` too.
- A move past the queue's end names the queue's length, a Wrapped before 1970 the years there are, and `settings set
  NAME=VALUE` the form to write.
- The page behind an open settings sheet no longer scrolls, and while a sheet asks about unsaved changes the rest of
  it takes no focus. Put back together, a set of settings names its failed check after the set.
- The refusal of a private network address names the whole way to the setting that allows it.
- In a contrast theme the status lamps keep a mark, and a narrow window's toasts no longer let the rows under them
  read through.
- Korean: the server tile, the restart question, the bot's invitation, the copy and login-link notes and the refusals
  for want of a supervisor read as Korean, and state lines end alike.

### Security

- A listening link's guest or a read token could ask for the whole state again and again over one live connection:
  gigabytes sent and several cores busy within seconds. What a connection sends is held to a rate now.

## [0.6.0] - 2026-12-01

jukecord in frosted glass, one jukecord to a database, and a stricter API: the panel takes a new look (white glass over
the light of the cover that plays, small corners, one blue for what you act on), only one jukecord at a time acts on a
database, a split's core that froze never writes over the next one, and a request with a field the operation does not
take is refused instead of passing silently. The database stays at schema 11: 0.5.x and this release open each other's
databases.

### Added

- The bot's token is checked at Discord before it is saved: the Settings page's **Check**,
  `POST /api/v1/settings/test-bot` and `jukecord settings test-bot` name the bot, or say that Discord does not take the
  token and where to get a new one, or that Discord could not be reached.
- A guest of a listening link, or someone who may only look, gets **Listen here** in the playing card while a track
  plays and the browser is not listening yet (the bar's key in the far corner was the only way to hear it); the bar's
  own key steps aside meanwhile, so one **Listen here** shows at a time.
- The host's player page offers **Set up the bot** beside "No Discord bot here".
- A track's menu has **Open the source**; on touch screens the title is plain text, so a tap on it no longer leaves
  jukecord.
- `doctor` tries the HTTPS proxy and names it when it does not answer.

### Changed

- The panel's look: frosted white glass over the light of the cover that plays, in place of navy panes under blue and
  violet lights. The cover lights the page from its top left (when nothing plays, the last one played at half its
  strength; on a fresh install, a soft white light), cards are white glass with a light edge and a deep, soft shadow,
  the bars are frosted glass, keys are flat with a thin edge, corners are small, and the one blue for what you act on
  is a clearer blue. The disc's breathing glow is gone. Reduced transparency makes the cards opaque.
- Only one jukecord at a time acts on a database (plays, restores and writes the players, the queues and the history).
  A second one-process jukecord on the same database is refused at its start, saying another jukecord acts on it and
  what to do (stop that one, run this one as an edge of a split, or give it a database of its own); a split's second
  core waits for it. The hold is a PostgreSQL advisory lock or a MySQL/MariaDB `GET_LOCK` on a kept connection (let go
  within a minute when its machine vanishes), or a lock on the file beside a SQLite database. `jukecord db copy` into a
  database a jukecord acts on, and a move to one, are refused.
- API requests: a body field an operation does not take is refused (400, naming it) where it was dropped without a
  word; `POST /api/v1/login-links` takes `scope` in the body as well as the query (the query wins); a change sent
  without a body counts as `{}`; a body that is no object, a number that is not whole and an item that is not a number
  are said plainly, in Korean too.
- A lookup that met a moment's trouble (the time limit, no network, a proxy's refusal, YouTube's check for bots, a
  site's 429 or 5xx) answers 503 with Retry-After, and the command line exits 4, so a script tries again; a yt-dlp too
  old answers 503 without it. Nothing found, no such site and an unavailable video stay 404.
- A token the host makes, of any scope, is held to the request rates, the busy answers and the live connections'
  limits as a login of its own; only the host's token file and the browsers the host's link logged in are exempt.
- The history, the statistics, Wrapped and autoplay count a play once it has played 30 seconds, or half of a track
  shorter than a minute (it was one second), and a track kept across a restart is one play, written once.
- A listening link's guests get no Discord IDs or pictures: who added a track by name, and how many listen.
- Queue and player versions count on from the clock at each start, so they only grow across restarts.
- Playlist names refuse line breaks, control characters and text-direction marks.
- What a playlist file says of an address jukecord does not know stays with that playlist: the track is looked up on
  its site when it is added or played, and its real length is held to the longest track allowed.
- A database move where nothing would start jukecord again (run by hand) is refused before it copies a row; the
  Database tile says so, and the move's page gives the whole `db copy` command as this jukecord is run, the database
  in use filled in, then the address to set (the settings view's new `byHand`).
- Settings: a step's **Next** no longer goes on with a required field empty; a failed check never stands beside a blue
  **Done**; a save the server refuses shows as a failed check, and **Put all N back** becomes the main key where
  settings go back only together; after a restart from a sheet its progress and result replace the waiting lines;
  fields with no default show an example of their form, never a grey "None"; F5, Ctrl+R and Cmd+R in a sheet with
  unsaved changes ask first; every tile ends with the same **Details** key.
- `settings reset` with several names puts back the ones it can and names the one it leaves out, with why (it failed
  them all); `PATCH /api/v1/settings` with only nulls does the same and lists it under `refused`.
- Under Compose, the server tile says where jukecord is published (127.0.0.1 and its port by default).
- `./jukecord update` says first that it builds the checkout as it is, and in a git clone that `git pull` brings a newer
  jukecord.
- The top bar's pages keep their words wherever they fit (from 901 to 1100 px they were bare icons), and the Repeat key
  says its mode in words wherever the other keys show theirs.
- Korean: a track that could not play is named first ("Neon Rain: 나이 제한이 있는 곡이라 재생하지 못함"); autoplay's past
  plays are the tracks played here (a jukecord may have no Discord server); Korean words wrap between words on English
  pages too.
- The login page has a title, and the host's commands wait behind **The commands on that machine** where other ways in
  are offered; a login whose way in is off, with no other way on the page, is told to come back once it is on again.

### Fixed

- Split: a core frozen past its lease (a paused machine) no longer writes its stale players over the next core's on its
  way out; it takes no command, sends no heartbeat past its lease, and leaves voice without telling Discord (the next
  core plays with the same bot). Edges ignore a heartbeat from an older lease, so panels no longer reconnect twice.
- Every stop halts the players first: a database move's last copy no longer misses what plays during it, and a restart
  no longer turns into a failed exit when a track ends as the database closes.
- Stopping jukecord ends the yt-dlp and FFmpeg of a track being fetched and of a lookup, with everything they started,
  and waits for them; the next start passes a temporary file it cannot remove instead of failing (Windows).
- A database copy (a move, `db copy`, a restore into another kind) carries each table's id counter, so a queue item's
  id is never given again; a move's last copy into PostgreSQL empties the target in one statement (a large library
  timed out).
- A hold on the database lost with its connection is taken again at once; if a copy took the database meanwhile,
  jukecord restarts and waits for it, and if another jukecord acts on it now, this one stops without writing. Kept
  connections are kept alive (MySQL's eight-hour timeout dropped them). A connection cut on jukecord's side alone (a
  proxy, a load balancer, a NAT) no longer leaves a session that blocks `db copy --replace` and `restore` for hours:
  jukecord takes its hold back from its own old session, and the server ends a silent one within a minute.
- Stop in a repeating queue keeps the track in the loop, as Skip does.
- A track added with **Play now** from a direct link has the length its file measured in the player's answers (it had
  none).
- Audio: a Range past the end answers 416 with the file's size and no caching (a split's core answered 500); a Range
  that does not parse is ignored.
- Every jukecord command finds a jukecord whose port or address was changed from the panel or with `settings set` (it
  waited 30 s and said jukecord was still starting); a start refused on a saved port says the value is saved, and that
  `.env` or the environment wins over it.
- Under Compose, a jukecord that stops at every start is told apart from one not running, with the reason and what to
  do; plain `./jukecord logs` shows the console.
- Behind an HTTPS proxy that does not answer, a track names the proxy (it said "getting it took too long" after a
  minute).
- The release's programs read a `.env` saved with a byte-order mark and Windows line endings, as Compose does.
- A `JUKECORD_PORT` that is not a number is said as such (it said "Invalid URL"), and so is a `--url` that is no http(s)
  address.
- The jukecord command run from a checkout no longer prints Node's notice about SQLite.
- Panel: the lyrics sheet's lines reach the window's edge; a wrapped lyric shares its words between its lines; a tablet
  held upright shows the disc beside the track; a phone's listening bar gives the title its room; the Invite dialog's
  links line up; the first field of a step gets the caret when it is an address; ranked tracks on Statistics are a
  finger's height; the move's kinds say the versions they take.
- docs/API.md lists the `votes` and `sound` live messages and which changes answer only that they were done; the
  architecture guide's numbers match the code (a core steps down after 13 s; eighteen repositories); the install
  guide's `db status` sample shows schema 11.

### Security

- `POST /api/v1/login-links` with `{"scope":"read"}` in its body made a host link: the body was dropped and the default
  applied. The scope is read from the body too now, and unknown fields are refused.
- A token the host made for a script or a friend could open live connections up to the server's whole limit and ask
  without limit; it is held to a login's limits now.
- A listening link handed every member's Discord ID to whoever opened it; its guests get names only now.
- A playlist file could plant a title, uploader, cover and length for an address on every server, and slip a long
  track past the length limit.

## [0.5.1] - 2026-12-01

A patch of 0.5.0: the image and the release's programs carry the newest yt-dlp, and the directory login a newer ldapts.

### Changed

- The image and the release's programs carry yt-dlp 2026.11.23; 0.5.0 carried 2026.10.26 (YouTube changes, and yt-dlp
  follows it).
- Logins through a directory (LDAP, Active Directory) run on ldapts 9.3.6.

## [0.5.0] - 2026-12-01

jukecord that starts right the first time, wherever it is installed, and is set up from a Settings page in steps: every
install way, system, shell and database starts it or says what to do in its own words, the Settings page sets up the bot
and checks each change before it is saved, and the panel, the command line and the bot say one thing one way. The
database moves to schema 11 at the first start, which 0.4.0 refuses: back up before updating.

### Added

- The release's programs take the front door's words for the same things: `./jukecord up` starts jukecord as `start`
  does, `./jukecord down` stops the jukecord started from that folder from another terminal, as Ctrl+C does (it was no
  command; `stop` stops the music, as before), and `./jukecord version` is its status, or before jukecord runs the
  version of the programs in the folder. The install guide's everyday table has a column for the programs. On Windows
  `.\jukecord up` and `version` do the same, and `down` says that Ctrl+C in jukecord's window stops it.

### Changed

- The database moves to schema 11 at the first start (SQLite's queue table is made again; nothing changes on PostgreSQL
  and MySQL but the version): 0.4.0 refuses it afterwards, so back up before updating, as for any update.
- Lengths and places in a track are shown in whole seconds rounded to the nearest, by the command line and the bot, as
  the sites round their lengths (they were cut down to the second). Once jukecord has made a track's file, or finds it
  in its cache, the file's own length is the track's: the lists, the player and the command line show one length, where
  the player's and the list's were a second apart.
- On a phone, the lists a key opens (a row's ⋯, the queue's tools, the sleep timer, the sound, autoplay, Wrapped's
  times, a playlist's ⋯) are sheets at the foot of the screen, as wide as it, their close key across the bottom.
- Every dialog's keys stand in one order: Cancel, Close or Back first, the main key last (Import and Save as picture
  stood before Close).
- On a narrow window a toast is itself a strip of the bars' glass above the listening bar, with no box inside it, over
  the page, a sheet or a list; said in a dialog, it is the dialog's own words, with no frame.
- The version stays beside the mark at every width; on a phone the server's name and the connection's word are cut
  short for it.
- Paragraphs fill their lines, so a short note no longer ends at half its box's width; headings and the names of
  tracks stay balanced.
- The menu's head, who is logged in and the close key, stays at its top while the menu scrolls.
- A server's settings in the menu are one group under the server's name; Vote to skip shows off while no DJ role is
  chosen, as it then has nothing to vote on.
- While a track gets ready the playing card's head says so once ("Getting ready 42%", "Waiting to download"), and its
  main key is Play, turned off, with its loader.
- While the panel connects, the playing card and the queue say "Connecting to jukecord…", and the add field waits for
  the connection.
- On a phone a search's results keep their Add key alone, and a tap on a result chooses it for Play next and Play now
  above. The add field's keys are in its keys' tooltips and in the shortcuts (the line about them under the results is
  gone), and the queue's key says autoplay is on, on a phone too (the add card said it again).
- The statistics' bars and meters, and Wrapped's small charts, are violet, the brand's second light: in grey they read
  as keys turned off. The hours read 0, 6, 12, 18 and 24.
- Wrapped's picture shows the page's four totals (the people who added, not the days with music); the first track's
  album starts where the song's record does, its line "Dec 6, 04:30 · added by the host".
- The voice card says how many listen in browsers ("3 people"), beside their faces; where its words would leave a face
  out, the row says "In browsers".
- A track's length and a place in it are rounded to the nearest second, so the bar at a track's end reads its length
  as the lists write it (2:17 / 2:17 for a file of 136.6 s).
- One column for every page: a page's title stands where the bar's mark and the cards start.
- Words: Korean 정지 on the key and 정지됨 for the state; the sound is 음향, the plain one 원음; "Skip · voted 1/2";
  "No duplicates to remove" (중복된 곡 없음); a playlist's key "Add to queue" (대기열에 추가); a new token's dialog
  "Token made: …", and its form's two fields named; in browser-only, the share page's queue is "This queue" (이 대기열).
- The panel's walk also looks at a fresh install, a guest's first Listen here in a browser that holds sound back until
  a tap, a paused player's guest, an invitation made on the machine itself, and toasts over a sheet, a list and a
  scrolled phone, with made-up lyrics, logs and addresses that read like real use.
- The Settings page opens on a tile for each area (the server and its address, the bot, the logins, the database, the
  cache and the bus, the certificate authorities, the media and its limits, the backups, the log, and a split's
  services first): what is in use in a sentence, two or three facts, a lamp where the area has a state, and one key
  that says what it does. Every setting, and where its value comes from, is behind **Details**. A change happens in a
  sheet at the window's edge, rising from the bottom on a phone, in steps: a big choice where there is one, a few
  fields with what holds now filled in, checks that run by themselves (the rules each value is held to, and the real
  test of an address, a way of logging in or the bot's token), what will happen in words and units, and the save.
- Where there is no bot yet, **Set up the bot** is the page's main key: it takes the token, reads the bot it names
  (Discord is not asked), gives the link that adds the bot to a server with the permissions it needs, and restarts
  jukecord, waiting until the bot is connected.

### Fixed

- The command line, given no token, sent this machine's host token (jukecord's admin login) to whatever address
  `JUKECORD_URL` or `--url` named: a jukecord on another machine, or anyone on the way over plain http, got it. It
  sends the host token only to `localhost` and to this machine's own addresses written as such (the loopback, the
  addresses it has on its networks). To another machine's address it sends none, and says to give the command a token
  made there; to any other name none either, whatever the name resolves to, and it says to give the command a token or
  to reach this machine's jukecord by 127.0.0.1 or its address.
- The command line reaches jukecord when `.env` was copied from `.env.example`, as the guides say to: an empty
  `JUKECORD_PORT=` (or URL, token or data folder) counts as unset. It sent every command to port 80, so `open` and
  `link` could not log the host in. jukecord's start no longer warns that the command's own settings in the same `.env`
  (`JUKECORD_URL`, `JUKECORD_TOKEN`, `JUKECORD_GUILD`) are "not a jukecord setting", empty or not.
- A MariaDB 11 beside jukecord, set up as the guide said ("as `deploy/split/compose.mysql.yaml` has them"), never
  became healthy: its health check asked `mysqladmin`, which MariaDB 11 no longer has, and `./jukecord up` waited
  three minutes and ended on Compose's "is unhealthy". The check asks whichever of `mariadb-admin` and `mysqladmin`
  the image has, in the split and in a MySQL or MariaDB beside jukecord that the guide now gives whole (checked with
  MariaDB 10.11, 11.4 and 11.8 and MySQL 8.0 and 8.4). The front door names a service jukecord waits for that did not
  become healthy, or that ended at its start (a variable mistyped, say; Compose calls one that Docker starts again
  "unhealthy" too), with `docker compose logs` for its own words.
- The guide's PostgreSQL beside jukecord, and the split's, say where PostgreSQL 14 to 17 keep their data. Given the
  place 18 uses, an older image kept its data in a volume of its own, and the next `down` and `up` started empty.
- A track that ended while PostgreSQL or MySQL did not answer stopped jukecord, every server's music with it ("jukecord
  stopped on an error it did not expect"). What jukecord does by itself now waits for the database: a player holds at
  the end of its track, paused there, and says why; the next track starts once the database answers, and the play is
  written once. The same for a card drawn again, a vote counted again, a rest, a change of sound and a queue sent to the
  panels. The log says the outage once, and when it is over.
- A change of the player whose state could not be saved (the database away) failed after it was made: a pause paused
  and answered 503. It goes on, and the state is saved once the database answers.
- A track whose loudness could not be written (the database away) was skipped as one that could not be got ready.
- MySQL and MariaDB waited for a statement's answer for as long as a server that stopped answering stayed away (paused,
  or cut off on the way); like PostgreSQL's, an answer is now waited for 70 s, and the statement fails as the database
  not answering.
- `jukecord settings set database-url …` and the API's `PATCH /api/v1/settings` saved a new database address alone,
  and the restart came up on an empty database. A change or a reset of `JUKECORD_DATABASE_URL` is refused (409) and
  points to the database move, which copies the rows there first.
- A shared cache that does not answer (`JUKECORD_CACHE_URL`) was saved, and the next start waited a minute for it and
  stopped, again at every restart, with no page left to mend it. A change of what the next start connects to is now
  tried first, as the page's tests try it: an unreachable cache, or certificate authorities that would leave the
  database or a cache over TLS unverified, are refused (400) with the test's words.
- While the database did not answer, `add` and `search` answered 404 "it could not be downloaded", and an import "nothing
  in it could be found", where the queue, the likes and the playlists answer 503 with `Retry-After`. They answer 503
  too.
- `jukecord db copy … --replace` emptied the database of a jukecord running on it. A running jukecord now holds its
  database (an advisory lock on PostgreSQL, named locks on MySQL and MariaDB, a lock of `jukecord.db.lock` beside a
  SQLite file), every service of a split at once, and a copy into a database one holds is refused with exit 1, naming
  it. A jukecord that starts during a copy waits for it to end before it makes or changes anything in the database,
  a SQLite file the copy makes included. The front door's restore stops jukecord first, as before.
- The bot answered a database that did not answer with "Something went wrong", and when even who asked could not be
  read, Discord said the application did not respond. It now says what the API says: the database does not answer,
  try again in a moment; a request the data does not allow says what is wrong. Suggestions that cannot be made are
  none, without an error in the log.
- `jukecord doctor` showed the settings jukecord started with: after `settings set log-level warn queue-max 50` had
  answered "applied", it still said info and 1000. It shows the settings in effect, sizes and durations in their units
  ("2 GiB", "3 h", not 2147483648 bytes and 10800000 ms), and one track as one.
- In a split, an edge's `settings list`, its Settings page and `doctor` showed the core's environment as its own: the
  port, the data folder, the role, the core's address, the core's free space for a small disk of the edge's. What each
  edge reads from its own environment is now shown with the answering edge's value, locked, and marked as the edge's
  (the API's `service` and `edge`); doctor marks each check as the core's or the edge's, adds the edge's own data folder
  and database connection, and shows the edge's settings beside the core's. A change through an edge of a setting its
  own environment sets is refused (409), where it was saved and changed nothing there.
- A queue item that is not in the queue (played or removed meanwhile) answered 400 "item N is not in the queue" to a
  move and to a jump, and 404 to a remove. All three answer 404, "that track is no longer in the queue", as the API's
  guide says.
- On SQLite, the id of the last queue item, once played or removed, went to the next item added, so a panel or a
  script holding the old id removed or moved another track. Ids are never given twice now, as on PostgreSQL and MySQL
  (migration 11 makes SQLite's queue table again, its rows and ids kept; an id given before the update and gone since
  may still come once more).
- `jukecord db` trusted only a `JUKECORD_CA_FILE` of the environment, not certificate authorities saved from the
  settings page, so `db status`, `db copy` and the front door's restore failed on a database whose certificate a
  private authority signed. It trusts what jukecord itself reads, settings.json's included.
- The front door said "there is no command" for `./jukecord stop-after` while jukecord was stopped: it read the
  commands' names only up to a dash.
- The database move's switch went on where nothing would start jukecord again (run by hand), and jukecord stopped,
  where the API's guide said 409; its log said "jukecord starts on it now" all the same, and a second switch while it
  switched answered that there was no finished copy. It is refused (409) as a restart is, its log says what happens,
  and a second switch is answered with the switch under way.
- `jukecord db status` and `db copy` exited 3, "not answering", for a database that refused them (a wrong password, a
  certificate file not there), so a script retried for ever. A refusal exits 1, a database that does not answer 3.
- A member who may only look and listen, refused a server's setting, was told their groups let them change the music.
  They are told what their level lets them do. A member at the admin level may test the Discord login, as they may
  test the identity provider's and the directory's (403 before).
- A directory account in more than a thousand groups (Active Directory's limit for an answer that is not paged) was
  refused as in none: the group search failed past its limit and no group was taken. Groups are read a page at a time,
  up to 10,000; past that the login is refused with why and what to narrow.
- `jukecord link` names every scope it takes in its usage line, `admin` (the host) among them; the refusal of a wrong
  one named it, the usage did not.
- `jukecord settings set a - b -` read the standard input for the first value and saved the second as empty, the
  setting's default, with nothing said. A second `-` is refused (exit 2) before anything is read.
- `jukecord settings move-cancel` said "The database move was stopped" when no move was under way, and the log said a
  move was cancelled. `DELETE /api/v1/settings/database-move` answers whether it stopped one (`stopped`), and the
  command says "There was no database move to stop".
- `jukecord settings set voice-idle off` was refused, though the page and the command show the setting turned off as
  "off": `JUKECORD_VOICE_IDLE` takes `off` as it takes `0`, as `JUKECORD_REST_AFTER` does.
- A change of settings that left a value in use as it was said "false -> false, applied", and a backup time saved as off
  "JUKECORD_BACKUP_AT, applied". `jukecord settings set` says such a value with where it is from now and "in use as
  before", a yes or no in its own words ("off -> on", not "false -> true"), nothing as "off" where the setting can be
  off, and a secret as set or not set.
- An empty file given to `jukecord playlist import` was refused with "content is the file's text (up to 1 MiB)", as if
  it were too large; to `settings ca import`, with "pem is the certificates in PEM"; and as a test's `--ca`, it went on
  as if none were given. The command says the file is empty (exit 2), and the API says an empty text is empty ("content
  is empty").
- The API's guide gave 400 for a playlist name that is taken; the API answers 409 (`conflict`), as for any change that
  clashes with what is there, and the guide now says so.
- One of a thing was said in the plural: "1 tracks", "1 plays", "1 rows", "up to 1 guests", in the command line
  (playlists, statistics, imports, the limit per person, a database move and test, listening links, `jukecord db status`
  and `db copy`), the bot (the limit per person, an import, the statistics card) and the API's refusal over a limit of
  one track per person ("each person may have 1 track in the queue here").
- For a track whose length is not known (a file from a site that does not say), `jukecord np`, `jump` and the other
  player commands printed "Getting ready:" with nothing after it, and the bot's now-playing card had an empty line under
  the title. Both show where the track is while it plays, and the state alone while it gets ready.
- A track added while nothing played was said to be "Added at 1" by the command line and numbered 1 on the bot's card,
  though it played at once and was in no queue; the rest of a list added so were numbered one place too far. An add's
  answer says `started` (the first item began playing at once): the command says "Playing now", the card "Playing now"
  with no number, and the other tracks by their places in the queue. The panel's toast said "Added 1 track" for it,
  in the player and on the share page: it says "Playing now", and how many more went into the queue. After a stop with
  a queue left, an add started the queue's first track and said the place before it ("Added at 3" for a track then at
  2): every place in the answer is the one after the start, for Play now and a link of another service as for an add.
- `/playlist load` had no choice of where, and always added at the end; it takes `where` (at the end, or next), as
  `/add` and `/likes add` do and as the panel, the API and the command line can.
- `/move` to a number past the end of the queue moved the track to the end and said so with the end's number. It is
  refused, as the command line and the API refuse it, with how many tracks the queue has.
- The card `/stop after-track` answers with was not kept current: paused or skipped elsewhere, it still showed the track
  playing, with a key that did nothing. It is kept current as every now-playing card is.
- A token that does not work was told "log in first", as a request with no login is. The API says the token is not valid
  (revoked, or made for another jukecord), a browser whose login ended that it has ended, and a guest whose listening
  link ended that it has; only a request with no login at all is told to log in. The panel, sent to the login page when its
  login ended (the host ended it, or every other login), showed the page with no word of why: the page says the login
  has ended (and nothing after the panel's own Log out).
- A command that found no token where jukecord had its data folder given to it alone (a systemd unit's
  `Environment=`, a variable given to `start` only) said to make one with `token create`, which needs a token itself;
  with another jukecord's host token in its folder (another user's own) it said only that the token was refused. Both
  name the data folder the command looked in, and say to give it the `JUKECORD_DATA_DIR` jukecord runs with (`.env` is
  read by both).
- A control token the host made is the host's (`GET /api/v1/me` says `kind: "host"`), and the host's operations refused
  it with "this needs the host". They say what it lacks: "this needs an admin token".
- The command line said "Sound: off" for the track as it is, which the panel calls Original: it says "original", and
  `jukecord sound original` takes the word (`off` still works). The bot says the panel's Korean words now: 음향, 원음 for
  the track as it is, and 정지 and 정지됨 for the player's stop (멈춤 before); the names people type in Discord stay as they
  were.
- With the release's programs, `./jukecord help db` (and `help` with any command after it, as the command's list says
  to type it) printed the whole list: the launcher dropped the words after `help`. It is that command's help now, on
  Windows too.
- `jukecord settings` (a server's settings) and `jukecord settings list` (jukecord's own) read alike in the help and in
  what they print. Each says whose settings it shows, in its line of the help and at the top of its output. A group's
  help named a choice once for each of its commands ("ca|ca|ca"): once now.
- A direct link to a file was named by the file's name ("tone"), with no length, so `jump` printed "Getting ready:" with
  nothing after it. When it is looked up, the file is asked its own title, artist (shown as its channel) and length, by
  FFmpeg through the same address guard as yt-dlp; a file that says nothing keeps what yt-dlp said.
- `jukecord logs` printed its times in UTC as ISO ("2026-11-26T08:41:43.120Z") and `jukecord history` in the machine's
  own form ("11/26/2026, 5:41:43 PM"). Every time the command prints (the log, the history, tokens, logins, listening
  links, Wrapped's first track) is one form now, in the time zone of the machine it runs on: "2026-11-26 17:41:43".
- An address held back after twenty failed logins was answered 429 "wait ten minutes", with no `Retry-After`, so the
  command line exited 1 and not 4 as for every "try again later", and the ten minutes were said whatever was left of the
  ten that began at the first failure. The answer carries `Retry-After` (the seconds left) and says the minutes left,
  from this address or for this name; a live connection's refusal says them too, and a browser held back on its way in
  is sent to `/login?error=too-many&retry=<seconds>`. The login page and the directory form say those minutes, where
  they said ten.
- An edge whose core stayed away said "jukecord is starting or restarting; try again in a moment" for as long as it
  stayed away, hours on end. After its first minute away the edge says for how long the core has not answered, and to
  check that it is running. An edge also refused a server's playlists, which only read the database every service
  shares: it answers them itself, without the core, to the logins whose rights are not Discord's word (the host,
  friends, members). An edge's `doctor` ran nothing while its core was away (the same "starting or restarting"): it
  checks what the edge reaches (its data folder, the database, the bus, the shared cache) and says the core is down.
- A value saved under the environment's could not be put back: `settings reset` was refused ("set by the environment")
  and the value came back unseen once the environment no longer set it. A reset takes it away, and the API shows it
  while it is there (`savedUnder`: the saved value, or that a secret is saved).
- SSO (or a directory) could not be taken off with `settings reset`: each of its settings alone was refused by the
  others' rules, and the names after the first were left out unsaid. `jukecord settings reset` takes several names and
  checks them together (one change of them all to their defaults, as `PATCH /api/v1/settings` with nulls), and a reset
  refused alone ends with the settings to put back with it.
- A change refused because the environment sets the setting said "JUKECORD_LOG_LEVEL is set by the environment
  (JUKECORD_LOG_LEVEL)", the name twice: it says where it is set and what to do. A reset of a change that waited for a
  restart said "true -> false, after a restart" though nothing waited: the command says it is back to the value in use,
  with nothing waiting, a secret's too (it said "not set, after a restart"). A reset that takes away a value saved
  under the environment's says so ("the value saved here is removed; debug [environment] stays in use"), where it said
  only "in use as before", with the name twice.
- Ending every panel login took one `session end` per login. `DELETE /api/v1/sessions` ends every one but the one
  asking, and `jukecord session end --all`, which asks with a token, every one. A login through SSO or a directory that
  has since been turned off was refused but listed for its eight hours as any other, and its browser's first request
  logged it out for good and counted as a failed login: twenty panels behind one address kept everyone there from
  logging in for ten minutes. `session list` says it logs nobody in (`wayOff`); its browser is told why ("the way this
  login came in by (SSO) is not set up here now") and keeps it, nothing counts it as a failed login, and it lets in
  again once its way is back. The panel's menu lists such a login, saying it is not usable while its way is off, and
  ends the other logins at once from the foot of its list (End the others); its own login page says the way is off
  for now, not that the login ended.
- `./jukecord db status` and `db copy` in a terminal stopped at "tty[@]: unbound variable" under macOS's bash 3.2
  while jukecord was stopped. `sh ./jukecord` stopped at bash's first line on Debian and Ubuntu, whose sh is dash: the
  front door now runs itself with bash, or says that bash is missing.
- With BusyBox's tools (an Alpine machine with bash), `./jukecord np` while jukecord was stopped said there is no
  command "np": the list of commands was read through a pipe that stopped at the first match, and the writer's error
  on the closed pipe counted as no match. Every command now says that jukecord is not running.
- `./jukecord status --json` (and `version --json`) left `--json` out and printed the table. The words after `status`
  are the command's, and an answer in JSON comes without the container's line before it.
- A user whom Docker's socket refuses (not in the docker group, as right after installing Docker on Linux) was told
  that Docker is not answering and to start it. The front door and `./jukecord doctor` now say that this user may not
  use Docker, and how to add it to the group.
- With a database beside jukecord in `compose.override.yaml`, as the guide sets it, the front door took the database's
  image for jukecord's: the first `./jukecord up` left the build to Compose, which first printed that `jukecord:local`
  cannot be pulled, and `./jukecord update` stopped on that refusal and never built the newer image.
- A port in use already (by another program, or another copy of jukecord) ended `./jukecord up` with Docker's error
  alone and left a container behind that never started. The front door now says which address is taken and to set
  `JUKECORD_PORT` in `.env`, and removes that container; `update` and `restore` do the same.
- A second checkout without a project name of its own took over the first copy's container and data with `./jukecord
  up`, without a word, and its other commands worked on that copy. The front door now stops, names the first copy's
  folder, and says to give the second its own `COMPOSE_PROJECT_NAME` and `JUKECORD_PORT`, or to bring the first down
  to move jukecord. A checkout that was moved or removed leaves its container to the new one.
- `./jukecord up` waited a full minute on a start that could never succeed (a setting refused, a database that refuses
  jukecord) and then said only to read the log. It now stops as soon as the container ends, with jukecord's own reason,
  and while it waits it shows each warning once, such as a database that does not answer yet.
- With `JUKECORD_DATABASE_URL = postgres://...` in `.env` (spaces around the `=`, which Compose reads), `./jukecord
  restore` swapped the volume's unused SQLite file, said "restored" and ended with 0: nothing was restored. The restore
  now asks a container of the image which database jukecord uses, with the settings Compose gives it, and stops when it
  cannot tell.
- `./jukecord restore` before jukecord's first start on a machine built the image inside the backup's check, whose
  output is kept back: minutes without a word. It then named a database it had moved aside
  (`jukecord.db.before-restore-...`) where there had been none. The front door builds or pulls the image first, as `up`
  does, saying so, and names the database before the backup only when there was one.
- Every checkout built and ran one image, `jukecord:local`, and `./jukecord up` built only when no image of that name
  was there. A fresh checkout ran an older checkout's image without a word; and a second copy's `./jukecord update`
  built the image the first copy then ran at its next `up` (its systemd unit's, at boot), its database moved to the
  newer schema with no backup made. The image a checkout builds is named for its Compose project now
  (`jukecord-jukecord:local`, a second copy's with its own name in front, the split's `jukecord-split-jukecord:local`)
  and labelled with the checkout's version and git revision (its own history's, marked when built from edits), and
  `./jukecord up` builds it again, saying why, when the one under that name is from another source.
  `docker image rm jukecord:local` removes the old one once no copy of 0.4.0 or older runs it.
- After `./jukecord update` with nothing new, `./jukecord status` could show the running image as a sha256 alone
  (Docker's containerd image store gives the name to the same build made again): it shows the image by its name when
  the container runs it, and says when it runs an older image than the one built since (by hand, or by an update whose
  start failed), which `./jukecord up` then starts it on.
- The release's programs stopped at "HOME: parameter not set" when started without a HOME (by some service managers,
  or a system unit without `User=`), even with `JUKECORD_DATA_DIR` given. They need no HOME when the data folder is
  given, and say to set `JUKECORD_DATA_DIR` when nothing gives one.
- On Alpine and other Linux systems built on musl, the release's programs failed with "node: not found" next to a
  Node.js that is there. They now say that they need a Linux with glibc, and that jukecord runs there with Docker or
  from source; the install guide says so too.
- Four forms of a `.env` line put the release's programs' data somewhere other than the line said, or lost a setting,
  without a word: spaces around the `=` (the launcher set its own data folder over the file's), a byte-order mark
  before the first line, `~` or `$HOME` in a path (a folder of that name under the release's folder), and a `#` inside
  a value (Node.js ends the value there). The guide and `.env.example` now say how a line is written, and the launcher
  stops at a line Node.js would read otherwise than written, saying its number and what to change. The front door
  reads `.env` as Compose does (spaces, `export`, quotes, comments), so `open` keeps a public address written with
  spaces, and the time zone of `.env` reaches the container.
- On Windows, a `.env` line with spaces around the `=` or an `export` before the name was taken for no value, so the
  launcher's default data folder hid the file's; and a `.env` saved as UTF-16 (PowerShell 5's `>`) or with a byte-order
  mark before its first setting lost settings without a word, as did a `#` inside a value (a secret cut short there).
  The launcher takes those lines, and stops at a line Node.js would read otherwise than written as the launcher for
  Linux and macOS does, saying its number and what to change before anything runs.
- `JUKECORD_DATA_DIR=""` in `.env` (empty quotes, or quotes around spaces) was taken by the release's launchers for a
  folder given, though jukecord takes it for none: the data went under the folder jukecord was started from
  (`./data`), where the next release did not find it. A value of nothing or only spaces, in `.env` or in the
  environment, now leaves each launcher's default in place (the data folder, FFmpeg, yt-dlp, the restart), as jukecord
  counts it; on Windows Node.js itself puts the defaults in place, once it has read `.env`.
- A Windows path in double quotes in `.env` that holds `\n` (`"D:\new folder"`) was read with a line break there,
  without a word. The release's programs now say so and go on, since a value over two lines can be meant, and the guide
  and `.env.example` say to write a Windows path unquoted or in single quotes.
- The split's guide said `up -d --build`, which with a released image (`JUKECORD_IMAGE`) built the checkout and tagged
  it with the release's name. A released image is now pulled and never built: with `--build`, Compose stops at once
  instead (in the split and in `compose.yaml` alike), and the guide starts a released split with `up -d`. Checked with
  Compose 2.24, the oldest the guides name.
- With `JUKECORD_IMAGE` naming an image that cannot be pulled (a mistyped tag, a registry out of reach), `./jukecord
  up` ended on the refusal to build a released image, a build nobody had asked for: Compose goes on from a failed pull
  to a build, and said the pull's reason above it at best (Compose 2.24 said only "Warning"). The front door pulls a
  released image that is not here yet before the first start, and stops on the pull's own words.
- The guide and the front door gave the first build's time differently ("about a minute", "a few minutes"). Measured
  from an empty build cache, both now say about two minutes on a fast desktop, six on four cores.
- The guide's move of a one-process jukecord into the split named the volume `jukecord_jukecord-data`, wrong for a
  checkout with a project name of its own, and gave no way for a jukecord on a database server (moved there from the
  panel, say). The move now goes through a backup, whatever the database and the name. `split.env.example` names
  `COMPOSE_PROJECT_NAME`, which a second split on the same machine needs.
- A split took UTC for its times and the daily backup's hour unless `TZ` was set in `deploy/split/.env`, which neither
  the guide's first start nor its move into the split said; both say it now, and `split.env.example` how to find the
  machine's zone.
- The split's guide ran Compose from a shell variable (`$split up -d ...`) to move a jukecord in and to put a backup
  back, and zsh, macOS's shell, does not split a variable into words: each line failed with "command not found". The
  move ended with `up -d --build`, which a released image refuses. Each line names Compose whole now, and the split
  starts with `up -d` (a released one with `pull` first, so a pull that fails says why). No guide's command block holds
  a comment any more, which zsh takes for words when it is pasted, and the offline guide's list of the services' images
  goes to `docker pull` and `docker save` through a file, where zsh gave `docker save $images` one name of them all.
- The chart's notes after an install, behind an Ingress without a host or a public address (k3s's Traefik, say), left
  out the port-forward lines and said nothing of where the login link goes: they now say that its path goes after the
  Ingress's address. With a database and no `networkPolicy.egressTo`, they say that only a database in the release's
  namespace is in reach, which a pod waiting for one elsewhere never said.
- After `./jukecord down`, the guide's systemd unit for Compose still reads `active (exited)`, as a unit that runs one
  command and stays active does. The unit and the guide now say that its state is what it did at the start, that
  `./jukecord status` says whether jukecord runs, and that `systemctl restart jukecord` starts it again.
- The guide's systemd unit for Compose started jukecord with `docker compose up -d`, which at boot has no time zone to
  give: Compose made the container again in UTC after every boot and every `systemctl restart jukecord`, so the daily
  backup ran at its hour in UTC and "today" in the statistics moved. The unit starts jukecord through the front door
  now, in this machine's time zone, with `./jukecord up --no-build --no-wait`: on the image that is there, without
  building it or waiting for jukecord to answer, so that a start at boot ends in time and the unit's stop before
  Docker's still runs at shutdown; the journal says when the image is not the checkout's, and `./jukecord update`
  builds it. A unit installed before is installed again with the guide's two commands.
- From source, a Node.js older than 24.11 (Node 22 runs the source too) started without a word and failed later in ways
  nobody could tell from a bug. jukecord and its command now stop at once on one, saying what they need and what they
  found.
- A `jukecord` command piped into `head` or a pager that stopped reading ended on twenty lines of Node's trace (EPIPE).
  It ends quietly, with its own exit code; jukecord itself goes on writing its log file when its console goes so.
- The first start gave no word of how to log in, the only way in for a browser-only jukecord. The start says it in one
  line for the way jukecord runs: `./jukecord open` for the release's programs, `node src/cli/main.ts link` from
  source, `jukecord link` in a container, `kubectl exec <pod> -- jukecord link` in a cluster. The command takes `open`,
  the guides' word, as `link` from source and in a container too (it was no command), and says to open the link.
- With a log level of warn (saved from the settings page, or the environment's), the start said only its first line:
  where the panel listens and how to log in went with the other info lines. They are said whatever the level, by one
  process and by an edge.
- With `JUKECORD_HOST=0.0.0.0` (or `::`) and no public address, the start's line and `open` gave only a localhost link,
  which another machine cannot open. The start's line names the addresses other machines reach the panel at
  (`network=`), and `jukecord link` and `open` give the login link at each of them too, on stderr (the link on stdout
  stays the one for this machine; the API's answer has them as `others`).
- In a cluster with no public address (the chart's Ingress without a host, no `publicUrl`), `jukecord link` gave a
  localhost link that nothing served, with no word of it. It says the link opens through `kubectl port-forward <pod>
  8795`, and that through an Ingress its path goes after the Ingress's address; the start says the same. These lines
  and the start's `kubectl exec` name the pod's namespace (`kubectl -n <namespace> ...`), which the chart now gives the
  pod (`POD_NAMESPACE`): they named the pod alone, as the service account's file that holds it is not mounted.
- An IPv6 address is written in brackets where jukecord says where it listens: `listen=[::]:8795`, not `:::8795`.
- The commonest failed first starts end on a sentence that says what to do, where they ended on Node's stack trace: a
  data folder this user may not make, open or write (a volume another user made, say), or a file in its place (said as
  the data folder, not as settings.json that cannot be read), a full disk, a `jukecord.db` that is no SQLite database
  or is damaged, a port another program holds, a `JUKECORD_HOST` this machine does not have or a name it cannot look
  up, a port below 1024. `JUKECORD_LOG_LEVEL=debug` adds the trace.
- A start whose port was taken (by another program, or a jukecord still running) found it so only once it had opened
  its database and brought it up to date: this release, started on the port of a 0.4.0 still running on the same
  data folder, made SQLite's queue table again under it, then stopped. Each role tries its ports first now (a split's
  core once it holds its lease, so a second core still waits for the first) and ends with the same sentence, its
  database untouched. A port a jukecord holds is said as that jukecord, by its version, to stop first ("jukecord 0.4.0
  already runs at 127.0.0.1:8795: stop it first, then start this one"): the sentence said to set `JUKECORD_PORT` to a
  free port, which ran both on one data folder. A first start refused so leaves nothing behind, where its data folder
  stayed with `jukecord.lock` and `logs/` in it.
- A database user that may not make tables (on PostgreSQL 15 and newer, one that does not own the database may not use
  `public`) stopped the start on a stack trace. It is refused as the database's other refusals are, naming the user and
  the statement that gives the right; `jukecord db copy` into such a database says the same.
- A new database on a data folder jukecord ran on before (a database's volume lost beside a kept data volume, a
  `jukecord.db` removed) started empty without a word. The start says so, naming the newest backup and how to put it
  back (with Compose, `docker compose cp jukecord:/data/backups/<file> .` and `./jukecord restore <file>`), and starts
  all the same; `./jukecord up` says it too, as it says every warning of the start now, also one given just before
  jukecord answered (a start up within a second was never read for them).
- A second jukecord on the data folder of a running one (a newer release unpacked beside it, started on another port to
  dodge the clash) ran beside it: both drove the same queues, removed each other's cached tracks and made the daily
  backup twice. It is refused now, naming the folder and the one that runs there (its process and address), through a
  lock of `jukecord.lock` in the data folder that the system lets go when jukecord ends, a crash included.
- With the release's programs on Linux and macOS, a jukecord whose launcher was killed (SIGKILL, the out-of-memory
  killer), even a moment into its first start, ran on alone, holding its port and its data folder: `./jukecord down`
  said that none ran, and the next start was refused, naming the one left. jukecord now stops as on SIGTERM once its
  launcher is gone, and `down` also finds a jukecord of its folder that runs alone. On Windows the launcher is the
  window's own loop, and Ctrl+C there stops jukecord, as before.
- To update the release's programs, the guide and their README.txt said to unpack the newer release beside the folder
  and copy `.env` into it, with no word of stopping the jukecord that runs first: a 0.4.0 holds no lock a newer
  jukecord could find, and went on running on a database the newer one had moved to its schema. Both now say to stop
  it first (Ctrl+C where it runs, or `systemctl --user stop jukecord` for the guide's service).
- The release's programs had no way to put a backup back. `./jukecord restore <file>` (`node src/cli/main.ts restore`
  from source) does it as the front door's does with Compose: the file is checked whole first, a running jukecord
  refuses it, the database it replaces is kept beside it, and a jukecord started meanwhile waits for it to end. On a
  new machine it works before the first start too, making the data folder.
- From source with a distribution's yt-dlp (Debian 13's 2025.04.30, Ubuntu's), nothing ever played and every add said
  "it could not be downloaded": jukecord gave it `--js-runtimes`, which yt-dlp takes since 2025.11.12. An older yt-dlp
  is given only what it takes, so direct links and the other sites play; `doctor` and the start say it is too old for
  YouTube and what to do, and a YouTube add that fails says so, with the yt-dlp's version and how to update it (it
  said "jukecord's yt-dlp", though from source it is the system's). Updated in place as they say (`yt-dlp -U`), it plays
  YouTube from the next add on, without a restart. The guide and the README name the yt-dlp YouTube needs.
- `doctor` said a newer yt-dlp was out "(a newer jukecord image brings it)", though no such image existed. It says only
  what the host can act on: a yt-dlp of the host's own and how to update it; jukecord's own (the image's, the release's
  folder's), which changes with jukecord, is no warning.
- An address on a private network was refused with only "that address is on a private network", and a track over the
  length limit with "longer than the 180 minute limit". The first names the setting that allows such addresses
  (Settings › Private network addresses), the second the track (or how many) and
  its setting (Settings › Longest track).
- A `jukecord` command asked of a jukecord that was starting on this machine (a split's edge just after `up -d`, one
  waiting for its database) said only "not answering ... ECONNREFUSED". It waits up to half a minute for it, saying so
  once, and runs once it answers; one still starting is said to be, with what its log said last (the database that
  does not answer yet, and why). Asked where none runs, before the first start too, it said the same: it says that
  jukecord is not running here and how to start it where the command runs (`./jukecord start` for the release's
  programs, `./jukecord up` with Compose, `npm start` from source). Typed at the same instant as `start`, before
  jukecord held its data folder, a command was told the same: a start is given a second to take its folder first. A
  command given no token, waited through a first start, went out without the host token that start made meanwhile
  and was told the folder held none: it reads the host token again on each try.
- In Kubernetes, a database that never answered was said to be behind "a firewall, or the wrong address". It names the
  chart's NetworkPolicy first, which lets jukecord out only to what `networkPolicy.egressTo` names.
- `JUKECORD_CA_FILE` naming a file that is not there was said as one that "cannot be read", and in Compose's
  container nothing said how the file gets into the volume; the guide's `docker compose cp` failed before the first
  start ("no container found"). A missing file is said as not there, with Compose's steps
  (`docker compose create jukecord`, then the `cp`), and the guide and `.env.example` give them in that order.
- A database address that does not read, with a user's part in it, says how a password with `@ : / ? # %` is written
  (percent-encoded); a binary log at `STATEMENT` is answered with `ROW` (MySQL's default) or `MIXED` (MariaDB's), as
  the guide has it; a PostgreSQL database in LATIN1 is said as one jukecord cannot use, not one it cannot reach; and
  `jukecord db status` names a MariaDB reached by `mysql://` as MariaDB on its first line too.
- Starting over had no guide: `./jukecord down -v` removes the data volume too, and the next `up` starts empty.
- The login page's way in for the host named Compose's `./jukecord open` and, for Kubernetes and the source alike,
  `jukecord link`, which a checkout has no program for. It names the release's programs beside Compose, `jukecord
  link` in a Kubernetes pod, and `node src/cli/main.ts link` from source.
- Behind a proxy that is the only way out, no track could be added ("jukecord cannot reach the internet"): jukecord
  ignored `HTTPS_PROXY`, and only turning off the address guard (private addresses allowed) let yt-dlp use it.
  jukecord reads `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY` and `NO_PROXY` as curl does: yt-dlp's fetches go through
  the address guard and on through the proxy, each still checked first; the covers, the lyrics, other services'
  links and `doctor`'s look at yt-dlp's releases go through it too. A proxy's refusal is said with its answer, and
  the guide has a section on it (Discord's bot and voice need a way out of their own). An add or a search that the
  proxy refused, or that it did not answer, says so where people read it, in the panel and the bot in Korean too
  ("the proxy at proxy.example:3128 answered 407 Proxy Authentication Required", "... did not answer"), not that
  jukecord cannot reach the internet.
- Behind such a proxy, the first `./jukecord up` failed in the image's build, which downloads Debian's packages,
  yt-dlp, FFmpeg's source and the npm packages and never saw the proxy of `.env`. The build now goes through the
  proxy of `.env` or the shell (the split's: of `deploy/split/.env`), and through Docker's own proxies as before when
  neither sets one. The guide says that Docker pulls the images through a proxy of its own, and where to set it.
- A first `./jukecord up` whose build could not reach the internet (no way out, or a proxy not yet in `.env`) ended on
  BuildKit's error alone. The front door now says that the image could not be built and what to check: the proxy in
  `.env` and Docker's own, or a released image, which needs no build. `./jukecord update` says the same, and when a
  pull fails, names the image that failed with what to check: `JUKECORD_IMAGE` for jukecord's own, the way to its
  registry for another's, such as a database's beside jukecord.
- `./jukecord up` with a database beside jukecord could end at once with no word and exit 255: it read the first of
  the images Compose names through `head`, which left before Compose wrote the second, and Compose was cut off. It
  reads Compose's answer whole.
- A path written as a shell writes it (`~/music`, `$HOME/music`, `%USERPROFILE%\music`), which nothing expands on its
  way to jukecord (`.env`, a systemd unit's `Environment=`, a pod's env), was taken as a folder named `~` under the
  working folder: a release's data went inside its own folder, and the next release started empty. Such a path is
  refused, in `JUKECORD_DATA_DIR` and every other setting that names a file, with the whole path to write.
- A word the jukecord command does not know pointed at `jukecord --help`, which neither the front door nor the release's
  programs take that way. It points at the help as it is typed where the command runs: `./jukecord help` there,
  `node src/cli/main.ts help` from source, `jukecord help` in a pod.
- The command's usage lines (`Usage: jukecord add ...`, the help's, a group's, `db`'s and `restore`'s) and its hints
  that name another command (a server's ID: see servers; a channel's, a role's, a listening link's; `stop-after` for
  `stop after`, `jump 3` for `skip 3`, `help db`, `token create` for a token, `session list` for a login's ID,
  `settings list` for a setting's name, `restart`, `settings move-switch`, and `settings move-database` where
  `settings set database-url` is refused) name it as the host types it there, `./jukecord` with the front door and the
  release programs, as its unknown-command line now does; they named a bare `jukecord`.
- A guest of a paused player saw "In sync" with no sound: the listening bar says paused, and the card that the music
  plays here again when it resumes.
- With no public address, the Invite dialog showed a QR code and "scan it with a phone" for a link that opens on the
  host's computer alone: it says so, and that the host sets a public address in Settings › Server and network.
- A directory login's refusal stood at the top of the login page, over the other ways in: the form says it, over its
  key.
- The playing card could say a track was a second shorter than the lists did (3:51 beside 3:52).
- The menu's close key covered what scrolled under it, the Motion switch on a phone.
- On a phone the queue's search was cut ("Search the queu"); it says "Search" where its words have no room.
- The Lyrics key looked held down after a lookup that found none; it is on only while the lyrics are open.
- On a phone the Invite dialog's Copy stood at the QR code's foot, apart from the words over it.
- A search result's focus ring ran 9 pixels from the card's edge on a phone; it lines up with the field.
- A split whose core had stopped showed "jukecord has just started and is connecting to Discord", with its spinner,
  for as long as the core stayed away, even with no Discord at all: the page says what jukecord says (the core has not
  answered for 3 minutes; check that it is running).
- The shortcuts list had the add field's Enter keys among the keys that work anywhere ("Add it to the queue: Enter"):
  they stand under "In the add field".
- Settings: a change typed and not saved was lost without a word when the host left the page, and its Save was at the
  foot of a long section, out of sight; Enter saved nothing. The sheet's main key is always in sight, Enter in a field
  goes on to the next step, and leaving with changes (the sheet's close key, Escape, Back, a page of the bar) asks first
  whether to keep editing or discard them.
- Settings: the summary before a save said "false → true", and a value waiting for a restart "in use: false". Values
  are said as On and Off and in their units, and a value going back to its default says so; each saved value has a
  key back to its default, and an area's details **Back to every default**.
- Settings: a value saved here under one the environment sets came back unseen once the environment stopped setting
  it, and nothing on the page said it was there. The area's details say it ("saved Warnings, hidden by the
  environment"), with **Remove the saved value**, and **Back to every default** takes such values away too.
- Settings: putting back an identity provider's address alone was refused, with no way on from the page. The sheet
  names the settings that go back to their defaults together and puts all of them back in the same change.
- Settings: a value waiting for a restart whose value in use was a list ("in use until then: Deezer, Spotify, Apple
  Music") broke inside a word on a phone. Its row's line wraps between words now.
- Settings: every save jukecord refused as a conflict was said as "Changed meanwhile elsewhere", also when the
  environment had come to set the setting, or a restart or a database's switch was under way. Only a value changed
  elsewhere is said so now; any other is said in jukecord's own words.
- Settings: Back to an area's details from its certificate authorities or from a database move dropped the
  certificates pasted or the address typed without a word. It asks first, as every other way out of a change does.
- Settings: a failed move continued with **Continue the move** sent jukecord an empty address on **Copy again**,
  and Back showed an address step for no kind of database. It asks for the address and password again now, on the
  step of the move's own kind.
- Settings: a database move whose copy failed showed on its tile as "Moving", in the colour of a change waiting, and
  neither a failed copy nor one waiting for its switch could be dropped but by restarting jukecord. The tile says the
  copy did not finish, in the colour of a problem, and the move's sheet has **Cancel the move** while there is one to
  drop.
- Settings: a way of logging in could not be turned off by its own key. The check asked for the application's ID or
  the provider's address the key had just cleared, and Save never came on. The key puts back every value of that way
  saved here (jukecord takes them back only together), and on the Discord login it says **Turn off Discord login**, not
  **Turn off Discord**, which read as stopping the bot.
- Settings: only text and number rows could go back to their default. A switch or a choice set back by hand was saved
  as a copy of the default ("false", saved), which then stayed whatever the default became, and a switch's row did not
  say its default. Every kind of setting now goes back to its default as `jukecord settings reset` does: by its key
  (switches, choices, lists, the proxies in front, the shared cache's address back to memory), by **Back to every
  default**, or by setting it to the default's own value, and every saved row says what its default is.
- Settings: the index lit the section under the one chosen; the tiles need no index.
- Settings: a secret not set had **Change**; it has **Set**. The restart's line named the authorities twice
  ("Certificate authorities · Certificate authorities"). The move's reopening key said only **Open**, and its last
  step's **Cancel** did not say what it ended: the key says **Continue the move**, and the last step goes **Back**.
- Settings: the move's address field was too narrow for an address, and it and the password had no names over them;
  the copy named its table in English on a Korean page. An address's field (the move's, the public address, an
  identity provider's, a directory's, the shared cache's) now wraps its words and grows a line at a time, so a long
  address is read whole on a phone too.
- Settings: the certificate authorities' row changed its name with their state and showed the file name the page made
  up. Its name stays, the line under it says where they come from, and its value what is trusted (so many
  certificates, or the built-in ones alone); each certificate's name wraps instead of being cut short, and every
  certificate is laid out alike.
- Settings: words that read like a translation, in Korean and in English, are rewritten ("Port this machine reaches
  jukecord on", "Words on the login key", "Set where jukecord starts", "Docker에서 다시 띄움" and more); Korean says
  "ID 공급자" and "에지" throughout.

## [0.4.0] - 2026-11-26

jukecord on a database server, split into services, watched from outside, logged in to with your own accounts and set
up from the panel: PostgreSQL and MySQL/MariaDB beside SQLite, a core and its edges over Redis or Valkey, Prometheus
metrics with readiness by parts, logins through OpenID Connect (Keycloak and others) and LDAP or Active Directory, and
a Settings page with every setting of jukecord. A host who sets none of it gets jukecord as it was: one process on its
SQLite file, with the same logins and the same API, fields added.

### Changed

- The store answers asynchronously, and each server's changes take turns in a lane of their own, as one step of the
  event loop kept them apart before: the same 88 API requests and their live updates answer as 0.3.4 did.
- The login page is a page of its own: jukecord's mark over one plate with the ways in that are set up, the host's
  login link at its foot, and every refusal in one sentence that says what to do.
- `/readyz` answers part by part (the database, the bus, the shared cache, Discord, ffmpeg, yt-dlp), and is ready while
  the parts it cannot serve without work. `/status` says the kind of database; `/api/v1/me` says a member's way in and
  level; logging out of a login through SSO answers the provider's logout address.
- `/metrics` keeps 0.3's names. `jukecord_event_loop_delay_seconds` is now also `nodejs_eventloop_lag_p99_seconds`, the
  usual name, and goes in 0.5.
- Failed logins count for ten minutes from an address's first one, where 0.3 counted the last ten minutes; the limit
  (20) and the longest wait (ten minutes) are the same. Each try is counted before it is made, so tries sent at once
  cannot pass the limit, and a login that works takes its try back.
- The image and the programs carry the drivers of the databases, of Redis and Valkey, and of the logins; a jukecord on
  SQLite loads none of the databases' drivers.

### Upgrading

- On SQLite, nothing to do: `./jukecord backup && git pull && ./jukecord update`, a newer program unpacked beside the
  old one, or `helm upgrade`. The chart takes a 0.3 release with your values file or with `--reuse-values`: the groups
  of values it adds take their defaults.
- The database moves to the new schema at the first start, as before: an older jukecord refuses it afterwards, so back
  up first.
- A setting your `.env` gives a value stays as `.env` says, and the new Settings page shows it locked. To change it
  from the page, leave its line empty (`NAME=`), as the new `.env.example` does for every default.

### Added

- **Databases.** PostgreSQL 14 or newer, MySQL 8.0 or newer and MariaDB 10.11 or newer beside SQLite, named by
  `JUKECORD_DATABASE_URL` (or its `_FILE`), TLS asked for in the address, connections set by `JUKECORD_DATABASE_POOL`;
  jukecord waits up to a minute for a server at its start, and a connection lost later fails only the requests that
  used it. MySQL and MariaDB that keep a binary log need `binlog_format` at `ROW` or `MIXED`, their defaults.
  `jukecord db status` says what a database holds, and `jukecord db copy` copies every row of one database into
  another, of any kind, in one transaction, never writing to its source. A backup of a server is a SQLite file, which
  any kind of database takes back, and `./jukecord restore` puts one into the database `.env` names. Every SQLite file
  jukecord makes is its user's alone (0600). The chart takes the address as `database.url` or from a Secret. CI runs
  the store's tests on the oldest and the newest release of each server.
- **A split into services.** `JUKECORD_ROLE=core` (one: Discord, the players and queues, the media) and `edge` (any
  number: the API, the panel, the live updates, the logins), from the same image, over a shared database and a Redis or
  Valkey server that carries the bus and the shared cache. `deploy/split/compose.yaml` runs a core, two edges,
  PostgreSQL or MySQL, Valkey and Caddy in front; the chart's `mode: split` runs a core and as many edges as you like,
  with a HorizontalPodAutoscaler if you want one. The split's Valkey drops the least often used keys when it is full
  (`allkeys-lfu`), which a Redis or Valkey of your own wants too. One process may keep its cache on Redis or Valkey too
  (`JUKECORD_CACHE_URL`).
- **Monitoring.** `/metrics` reports far more: HTTP answers by route and their times, live connections, fetches and the
  media programs' runs, the database's statements and connections, the shared cache, logins, Discord's gateway, the
  bus, the disk, the process and Node.js, in Prometheus's text or OpenMetrics. `JUKECORD_METRICS_TOKEN` lets a scraper
  in from anywhere. `JUKECORD_LOG_FORMAT=json` writes the console as JSON lines. `deploy/monitoring` has a Grafana
  dashboard, eight alert rules and a Compose file that runs Prometheus and Grafana beside jukecord; the chart makes a
  ServiceMonitor and scrape annotations, with the token.
- **Logins through your own accounts.** OpenID Connect (Keycloak, Authentik, Microsoft Entra ID, Okta, Google) and LDAP
  or Active Directory, set by `JUKECORD_OIDC_*` and `JUKECORD_LDAP_*`, or the chart's `auth` values. People log in as
  members for eight hours, at the level their groups give: admin (every server and its settings, the log, backups,
  everyone's logins and tokens), control or read. Login links and jukecord's own settings stay the host's. An SSO login
  becomes the Discord user its provider names once that person has proved it at Discord. Active Directory's refusals
  of a right password (expired, an account turned off) answer as a wrong password, the reason in the log.
  `jukecord auth test-oidc`, `test-ldap` and `test-discord` check the settings without logging anyone in, and
  `GET /api/v1/auth/methods` says which ways are set up.
- **Every login, listed and ended.** The menu's **Logins**, `jukecord session list` and `session end`, and the API
  (`GET /api/v1/sessions`, `DELETE /api/v1/sessions/{id}`) show every panel login that has not ended, for the host and
  admin members, and end any of them: its browser is logged out at once.
- **Settings.** The host's **Settings** page shows every setting of jukecord by group: where its value comes from (the
  environment, which locks it, a saved value or the default), when a change applies, and a bar with **Restart** while
  one waits for it. A section saves all of its changes or none; addresses and logins are tested before they are saved;
  the database moves to another, of any kind, while the music plays, in four steps. The same is
  `jukecord settings list`, `get`, `set`, `reset`, the tests, `ca` and `move-database`, `jukecord restart`, and the
  API's `/api/v1/settings`. Saved values the start needs, and saved secrets, are kept in `settings.json` in the data
  folder (0600), never in the database; the rest in the database. A restart ends jukecord with code 75 for Docker, the
  kubelet, systemd or the program's `jukecord start` to start it again (`JUKECORD_SUPERVISOR` says which where jukecord
  cannot tell). In a split the services' addresses and secrets come from their environment, and the page lists the
  core and each edge.
- **Your own certificate authorities.** `JUKECORD_CA_FILE` names a PEM file of authorities that every TLS connection
  jukecord makes trusts besides Node.js's own: the database, Redis or Valkey, the identity provider, the directory. The
  Settings page and `jukecord settings ca import` take one and keep it in the data folder; the Compose split mounts
  `deploy/split/ca/` in every service, and the chart's `ca` (a Secret or a ConfigMap) goes on every pod. A certificate
  no trusted authority signed says to name its authority there.
- **The chart's checksums are salted.** The annotations that restart the pods when a secret of the values changes hold
  a salted hash, the salt kept in the Secret `<release>-checksum-salt`; `checksumSalt` gives one to tools that render
  without the cluster (Argo CD, `helm template`).

## [0.3.4] - 2026-11-17

jukecord as a program for Linux, macOS and Windows, on x64 and arm64: one folder from the release, with its own
Node.js, FFmpeg and yt-dlp, and nothing to install. jukecord itself is unchanged.

### Added

- The release's programs: `jukecord-0.3.4-linux-x64.tar.gz`, `jukecord-0.3.4-linux-arm64.tar.gz`,
  `jukecord-0.3.4-macos-arm64.tar.gz`, `jukecord-0.3.4-macos-x64.tar.gz`, `jukecord-0.3.4-windows-x64.zip` and
  `jukecord-0.3.4-windows-arm64.zip`. Unpack one and run `./jukecord start` (`.\jukecord start` on Windows);
  `./jukecord open` logs this computer's browser in, and every `jukecord` command works the same way. The settings go
  in `.env` beside it, as with Compose, and the data in the system's place for a program's data
  (`~/.local/share/jukecord`, `~/Library/Application Support/jukecord`, `%LOCALAPPDATA%\jukecord`), where a newer
  release unpacked beside it finds them.
- Each program carries Node.js 26.13.1, yt-dlp 2026.10.26 and FFmpeg 7.1.5 built with the image's configure line
  (Opus and MP3 out, every format FFmpeg reads, https). On Linux FFmpeg is one static program, and the folder runs on
  any distribution with glibc 2.28 or newer, a bare one included.
- Before a release is published, every program is unpacked and run on its own system and processor (started, a track
  played through yt-dlp and FFmpeg, stopped), and afterwards again from the published release's addresses. The unit
  tests run on macOS and Windows too.
- The checksums file lists every file of the release, and GitHub's signed record of where each was built covers the
  programs too: `gh attestation verify <file> --repo kanggu12/jukecord`.

### Changed

- The image carries Node.js 26.13.1, as the programs do.
- The image's FFmpeg comes with the text of the GPL too, which version 3 of the LGPL builds on.

## [0.3.3] - 2026-11-17

Every defect that the panel's walk and a close look at 0.3.2 still found, fixed: true figures in Wrapped, words
that say what they mean in both languages, and the last awkward corners on phones, tablets and wide screens.

### Changed

- Wrapped and the statistics say only what is true: a busiest day or hour only when it stands alone at the top of more
  than a week of days with music, a song of the time only when it played more than once, the time listened and the
  longest day rounded together, tied places sharing a rank, and an hour written one way everywhere ("20:00 – 21:00").
  The page, its pictures, the Discord card and `jukecord wrapped` say the same.
- "Added most" is "Whose picks played most", and its counts say they are plays.
- One style for dates, times and lengths in each language ("Nov 22, 19:30", "11월 22일 19:30"; "1 h 9 min in all"),
  on the bot's Wrapped card too.
- On a wide screen the page and its bars stand in the middle, at most 1680 pixels wide; a guest's player and queue are
  one column in the middle, with the lyrics beside them when open.
- A row says who added a track first ("by Mina"), so a narrow column never cuts it off.
- Add is the add card's main key, as Enter is; result rows, history and the queue list their keys in one order: Add,
  Play next, Play now; history rows keep the heart and ⋯ at every width.
- The playing card shows only keys that work: Remove this track moved into More, with what it does in words; "Stop
  after this track" sits under the track with a Keep playing key; while a track gets ready its key says so quietly;
  while the panel connects its head says so. The keys no longer move when the music pauses.
- A login that may not change the music sees no keys it cannot press, and an empty queue no tools that do nothing.
- On a phone the listening bar's keys keep their words ("Listening here", the sleep timer's time left).
- Skip says it is a vote and whether you voted (투표 1/2, 투표 완료), in the panel and on the bot's card; the bar says
  "Skip by vote" rather than "View only" to someone whose Skip is a vote; Vote to skip waits, dimmed, for a DJ role.
- The host, guests and friends have a person for a face; people keep their own colour in Wrapped's pictures, which no
  longer put the "playing now" rainbow on records.
- The sound presets are effects on the sound, with one name each ("Original", "Night mode"; 음향 효과, 효과 없음,
  밤 모드). Autoplay's mode from this server's history is "Past plays" (들은 곡) everywhere.
- Every choice made is the brand's blue (ticks, switches, pressed keys, the page in use, the list shown); the loading
  colour means loading only, and a done toast is neutral.
- Invite, in the voice card and the menu (no longer in the player's ⋯), says when each listening link was made and by
  whom, marks the new one, and once a link shows makes Copy its main key; a question over a dialog hides the dialog
  under it; the light theme's shade is as deep as the dark one's.
- The playlists dialog keeps Add on each row and the rest behind ⋯ with words; the queue's key that opens it is
  Playlists. Importing keeps its fields' names and puts Import beside Close.
- The share page is one column in the middle, says what came as words, and has a way back; a guest sees it as a shared
  link, not as adding.
- Every scrolling box fades its edge over a whole line where more lies beyond: lyrics, lists, dialogs and sheets.
- The statistics' tip marks the column it is about. Wrapped's pictures of a time with few plays fill their room, and a
  time with one moment shows it as a card of its own.
- A failed track says why in one sentence, in words ("Could not play Neon Rain because the site does not have it").
- Plainer words in both languages across the panel, the bot and the command line ("Waiting to download", "In sync",
  "Active links", "The last 12 months, wrapped", 번갈아 재생, 공유받은 링크, 시간별 재생 and others); numbers stay with
  their units on one line, and Korean counts plays one way (회).
- The README's pictures show believable example data, in the example people's evening time zone, and what jukecord
  runs on is a short table again.
- The release's files are named with their version: `jukecord-0.3.3-helm-chart.tgz` and
  `jukecord-0.3.3-checksums.txt` (they were `jukecord-0.3.2.tgz` and `SHA256SUMS`). The chart on ghcr.io keeps Helm's
  name. CI fails when a guide's install line names another version.

### Fixed

- Copy failed on a panel served over plain http (the usual address on a home network): it copies the selected link.
- The light theme's bars, dim lyric lines and charts were tinted pink: colours mixed with transparency lost their hue.
- The sleep timer's "when this track ends" never ended while the track repeated, and ended when jukecord restarted.
- On a phone a toast lay across the playing card's head; it hangs above the listening bar, on a solid strip.
- The Korean statistics title broke inside its word on a phone, and Wrapped's longest day in Korean over two lines.
- On a phone the end of the log stayed under the listening bar, and on some phones the top bar left a gap after the
  logo.
- In a contrast theme the bars were see-through and the page in use was hard to tell.
- A badge's or a face's letters stood a pixel high, a face's picture showed only its middle at 64 pixels, and the API
  token row's icon stood off its name.
- A failed add said its reason twice.
- Hover highlights stuck after a tap on touch screens.
- A word was left alone on the last line of dialogs, hints and toasts.
- The menu's close key stood off its first row; a tablet's voice card keys touched; "Everyone" stood off the DJ roles.
- A second Escape in the add field kept its words.
- An empty Wrapped offered to save a picture of nothing.
- `./jukecord backup` printed a JSON blob when it failed; it says why, with the command's exit code.
- A copy put in the backups folder by hand counted as one of jukecord's backups (never pruned, shown as the newest,
  and putting off the day's backup).
- `jukecord wrapped --year 2026 --month 2025-03` used the month silently; it refuses the pair.
- The bot's likes and lyrics cards said nothing for a page past the end.
- The Kubernetes guide's backup copied the pod's root when the backup failed.

## [0.3.2] - 2026-11-13

A README that shows more and says less, and dialogs that use the window.

### Changed

- The README is shorter and has no tables: Quick start in a few commands, what it runs on in a paragraph, contributing
  in a line pointing to CONTRIBUTING.md.
- The README's "How it works" and the architecture guide's parts are drawn with the panel's own cards, type, icons,
  disc and faces, in its colours; the picture of jukecord in Discord shows the server's channels, with the bot playing
  in the voice channel among the people listening.
- The README's phones stand in a phone's frame, and the Invite dialog in them shows the link just made.

### Fixed

- A tall dialog stopped at seven tenths of the window and scrolled, with a row cut in half at its foot: Invite hid its
  Copy key on a phone, and its links on a laptop. A dialog now reaches down to 16 px above the window's foot.
- The host's face showed "H" among the listeners and on the statistics' and Wrapped's lists, and "호" on the account
  key in Korean: it takes its letter from the panel's word for the host everywhere.

## [0.3.1] - 2026-11-13

A pass over the whole of 0.3 for bugs and awkward corners, and a panel with its colour back.

### Changed

- The panel has its colour back: a deep blue-black field with the brand's blue and violet far behind the glass, the
  brand's blue for the main keys, the page in use and the choice made, a colour of its own for each person's face, and
  the playing card lit by its own cover. The cover's light no longer tints the whole panel.
- Room that grows with the window: the cards' insets and the gaps between them step up on a laptop and on a wide
  screen, and a short window keeps the small room its lists need.
- The listening bar: Listen here is a key in words, its bars dancing while the music plays here; the sleep timer is a
  moon, there while this browser listens; pause and skip are bare icons. On a phone the state under the title no
  longer breaks into single letters.
- The playing card's title is the player's state with its lamp ("● Playing"), no longer "Now playing" beside it.
- Wrapped's picture heads its cards as the panel does, in the words as written, without spaced capitals.
- A question over a dialog shades the dialog under it, which no longer takes clicks.
- History and liked rows in a laptop's side column show who added each track; their keys are behind "…".
- Autoplay from this server's plays plays on a new server too, picking one of the tracks heard longest ago.
- The command line refuses words after a command that takes none (`stop after`, `skip 3`) and names the command likely
  meant; it says a wrong channel or role ID, a per-person limit over 1000 or a move past the end in its own words, with
  exit code 2; `jukecord playlist`, `jukecord token` and `jukecord help <group>` list the group's commands.
- Refusals say what they mean: revoking a listening link cuts its guests off at once; a friend refused is told what a
  friend may not do; a login that may only look is told it can look and listen; a guest whose link ended is told to ask
  whoever shared it; the vote-to-skip setting says it works once a DJ role is chosen; `/clear` says what it removed.

### Fixed

- Each local file in a Spotify playlist got the first one's recording; each is matched on its own.
- `/queue`, `/history`, `/likes show` and `/playlist list` failed on long titles, long addresses or many playlists; they
  say how many more lines there are, and titles show `*`, `~`, `|` and backticks as written.
- Lyrics hung for minutes while LRCLIB asked jukecord to wait; they are refused at once, with Retry-After.
- `./jukecord` lost a playlist import's file when options such as `--guild` came before the command.
- "Still connecting to Discord" and "Discord did not answer" came without Retry-After, so the command line exited 1
  instead of 4.
- `jukecord doctor` said "none yet" when every daily backup had failed; it warns with the reason.
- The same search words again just after a search was stopped failed.
- Copy that failed on a listening link spoke of a token; it says the link is selected.
- On a phone, the lyrics sheet's close key hung across the line under its head.

## [0.3.0] - 2026-11-13

What no other bot does, made more of: the queue heard in any browser in step with the voice channel now has guests
without a Discord account, lyrics everyone follows at the same line, a light that moves with the music, and an app to
install. And what the others had that jukecord lacked: search and pick, autoplay, likes, vote skip, taking turns, a
voice volume and sound, links from other services, playlists as files, and a year in music.

### Added

- **Search and pick.** Search words show what YouTube found (cover, title, length, channel) under the add field, to
  play now, play next or add; Discord suggests the same while `/play` and `/add` are typed, and `jukecord search`
  prints it. Results are kept for half an hour, and searches have a rate of their own. The add card has a Play next
  key, history rows have play now, play next and add again, and a link pasted or dropped anywhere on the page is
  added.
- **Autoplay.** When the queue runs out, a track from this server's own plays (likes count double, nothing of the last
  30 plays) or from YouTube's mix of the track playing; one is queued as the last track starts, so there is no gap.
  Its rows say "Autoplay", and statistics and Wrapped leave them out of who added most. `/autoplay`,
  `jukecord autoplay`, the queue card's head.
- **Likes.** A heart on the playing track, in a queue row's menu and on history rows; a Liked list in the card of
  Recently played, with play now, next, add and add all. `/like`, `/likes`, `jukecord like|likes|unlike`.
- **Playlists as files.** A saved playlist exported as a list of addresses, M3U or jukecord's JSON, and imported from
  any of those or a pasted list: up to 500 entries, of which at most 100 that need looking up (an address jukecord has
  not met, or words, searched on YouTube). From the playlists dialog, `/playlist export|import` (a file up to 1 MiB)
  and `jukecord playlist export|import`; `./jukecord` reads the file where the command is typed.
- **Links from other services.** Deezer tracks, albums and playlists; Spotify tracks (albums and playlists too with
  the host's app credentials, `JUKECORD_SPOTIFY_CLIENT_ID` and `JUKECORD_SPOTIFY_CLIENT_SECRET` or `_SECRET_FILE`);
  Apple Music tracks. Each is matched to a YouTube recording by length and title, official audio first, at most 100
  per link. `JUKECORD_LINK_SERVICES` chooses the services (all three by default, `none` for none).
- **Lyrics in time.** The words of the track playing, from LRCLIB, beside the player (a sheet on a phone), the line
  being sung lit; whoever may change the music picks a line to play from there. `/lyrics`,
  `jukecord lyrics [--synced]`; `JUKECORD_LYRICS=off` turns them off. jukecord sends LRCLIB the song's title, artist,
  album and length, once per track, only when someone opens its lyrics.
- **Listening links for guests.** A link for 1, 7 or 30 days lets anyone listen along to one server in a browser
  without a Discord account: the player, the queue and Listen here, nothing to change. Revoking it ends its guests at
  once. The host can also let a friend in to look or to change the music with a login link
  (`jukecord link --scope read|control`). Both from one Invite dialog, with a QR code drawn by the panel; `/share`,
  `jukecord share|shares|unshare`.
- **A light that moves with the music** while a browser listens: the glow behind the disc and the light behind the
  glass follow the low end; it rests when the tab is hidden, the music pauses or motion is off.
- **An app on a phone.** The panel installs to a home screen and opens like an app (over https or on this computer);
  on Android, a video shared from another app opens a page to add it to the queue.
- **Stop after this track, and a sleep timer.** The player stops when the track ends (the player's menu,
  `/stop after-track:`, `jukecord stop --after-track`), and a browser stops listening after 15, 30 or 60 minutes or at
  the end of the track.
- **Vote skip.** Where a DJ role is set, Skip from anyone without it is a vote; the track goes when half of the people
  listening in the voice channel and in their browsers have voted (guests of a listening link do not vote). The Skip
  key and the Discord card show the count. On by default; `/voteskip`, `jukecord voteskip on|off` or the menu's Server
  settings turn it off.
- **Taking turns, and a limit per person.** Tracks added go so that people take turns, or the queue is put in turns
  once; a server can limit how many tracks one person queues. `/turns`, `/limit`, `jukecord turns|limit`, the menu's
  Server settings.
- **Stay in voice.** A server can keep the bot in its channel when everyone has left (`/stay`, `jukecord stay`, the
  menu).
- **A volume and a sound for the voice channel.** 0-200 %, and presets: more bass, clearer voices, brighter, softer at
  night. Browsers playing along hear the same preset at their own volume. At 100 % with no preset the cached sound
  goes to Discord untouched; another volume or a preset costs 2 to 3 % of one core per stream. The voice card,
  `/volume`, `/sound`, `jukecord volume|sound`.
- **Wrapped.** A server's year in music, a month, or the last 12 months: plays and hours, the song of the year (the
  track played on the most days), the most played tracks and who added most, the busiest day and hour, the longest
  day and the first track; saved as a picture for a story or a post. `/wrapped`, `jukecord wrapped`.
- **Looks after itself.** A server nobody hears anywhere (the bot out of voice, no browser playing) pauses after two
  minutes instead of fetching and counting plays for nobody (`JUKECORD_REST_AFTER`); after a restart the bot goes back
  to its voice channel when people are there; the newest now-playing card in Discord follows the music; an alerts
  channel of the server's choosing (`/alerts`, `jukecord alerts`, the menu) hears about trouble (YouTube refusing
  jukecord, a watchdog restart, a disk nearly full, a daily backup that failed, a track leaving a looping queue,
  connections turned away); and a backup can be made every day (`JUKECORD_BACKUP_AT`, `JUKECORD_BACKUP_KEEP`), which
  `doctor` reports with what the database's write-ahead log holds.

### Changed

- The panel, evened out: the controls of a row one height on one centre, a key's words on the centre of its icon, and
  cards side by side one top and one bottom, measured to half a pixel on every screen the walk opens; one spacing
  scale, six type sizes whose lines centre their letters, and one rule for corners; flat frosted glass, its keys a face
  and a 1px line; no glows or pools of light, coloured stripes, tinted boxes or boxes inside boxes; a row's title on
  two lines at most (the whole of it on hover) with one line under it; two lines nobody needed taken out.
- Covers come from jukecord: each track's picture, and a search result's, is fetched once by the server (public
  addresses only) and kept with the track in its cache, so browsers never ask the image hosts.
- The add card sits above the queue, and on top of an empty one with an example of what to add.
- The player says "Waiting for its turn" while a track waits for a fetch, and a notice under the title when something
  happened to the music ("Paused with nobody listening", a track taken out of a looping queue).
- Look-ups in Discord (`/history`, `/stats`, `/lyrics`, `/likes` and the rest) answer the person who asked only, as
  `/queue` already did.
- The command line exits with 4 when jukecord says to try again in a moment (an answer with Retry-After, which a busy
  moment now carries too), gives its errors as JSON under `--json`, shows one command with `help <command>`, and says
  validation mistakes in words.
- `./jukecord` runs the container in the host's time zone, and statistics count their days in jukecord's time zone
  instead of UTC.
- Korean throughout, read again by a native reader: 추가 for adding, 라이트/다크/시스템 for the themes, 맞춰 재생 중 for
  "In time", and the refusals the bot and the panel share. `/resume` is `/이어재생` in Korean (it was `/다시재생`).
- The API has 22 new operations (`docs/API.md`) and two pictures of its own (a track's cover, a search result's); a
  skip may name the track it is for (`?track=`); `/metrics` counts the cached covers.
- The database moves to a new schema the first time 0.3.0 starts, which 0.2.1 does not open: a backup made before
  updating (`./jukecord backup`) is the way back.

### Fixed

- A long track could not be heard in a browser that needs MP3 (Safari, iOS): the wait for the copy ran into the
  two-minute idle close. It is answered "not now" until the copy is ready.
- `./jukecord restore` refused any backup over 256 MiB and gave the Node version as the reason.
- A looping queue let a track go during a YouTube bot-check or an outage, as a track played from the cache counted as
  proof that the site worked.
- The player timed its position and seeks by the system clock; set back, the bar and seeks stood still.
- More than 16 pipelined requests lost every answer; the cap of 256 connections per address and the read rate per
  address turned away people sharing one address (a household, Docker's bridge) and said nothing; the probe at a cap
  closed a tab that stalled for five seconds.
- A second press of Skip, or the Skip of a stale card, skipped the next track as well: a skip names the track it is
  for.
- Pause on a paused track said nothing was playing, and a stale card's button refused wrongly.
- A backup of a large database stalled the voice and could set off the watchdog: it is written in a worker thread.
- A machine that could not reach the internet was told that every site did not exist; adding and playing now say
  that jukecord cannot reach the internet.
- In Discord: a voice channel at its member limit is said to be full at once, `/join` to the bot's own channel does
  nothing, `/playlist save` over a name says it replaced the list, and `/queue` past its last page shows the last.
- On the command line: an uptime past a day reads in days and hours, a listening time never reads "0 h 60 min", and
  `./jukecord` says a mistyped command is not one while jukecord is down, and passes on words it does not know while
  it runs.
- In the panel: the focus was lost after almost every key press; a reverse proxy's error page showed as a JavaScript
  error; short laptop windows hid the add field; the N shortcut did nothing in Hangul input mode; people who may only
  look saw drag grips.

### Security

- Guests of a listening link have their own kind of login: an allow-list of what they reach (the player, the queue
  and the lyrics of their server), codes of 32 random bytes kept as hashes and sent after "#", a cap of guests per link.
- Every outside request (covers, lyrics, Deezer, Spotify) resolves the name itself, connects only to the public
  address it checked, and checks each redirect again (unless `JUKECORD_ALLOW_PRIVATE_ADDRESSES` is set); lyrics follow
  no redirect at all.
- The panel's content security policy allows pictures from jukecord and from Discord's own address only; it allowed
  any https address.

## [0.2.1] - 2026-11-12

### Changed

- The image carries jukecord's source with the types already taken out: JavaScript, with every line and column where
  it is in the TypeScript, so a stack trace still points into the source. Node no longer loads its TypeScript parser
  in each process: the server rests at about 78 MiB instead of 96, and a `jukecord` command answers in about 100 ms
  instead of 150.
- Reads are held to a rate of their own, thirty a second with sixty at once, per login and per address (a panel reads
  a handful when it opens and gets the rest over its live connection), and connections to sixteen answers under way
  each and 256 from one address, unless `JUKECORD_TRUST_PROXY` says they come through a proxy. The host is held to
  none of the rates.
- The image's build stages are named jukecord and jukecord-…, so `docker buildx prune --filter description~=jukecord`
  (docs/INSTALL.md) finds the final stage's cache too (about 170 MB a build), which it left before.
- typebox 1.4.6.

### Fixed

- The panel froze for a moment at every change of a long queue: with a thousand tracks queued, each change (every
  track start is one) took about 220 ms of the page, and a second on a slower phone. Rows are measured first and
  then glide, the ones out of sight do not, a row from far away fades in, and clearing a search no longer glides:
  under 50 ms now, and 0.2 s on that phone.
- On phones a message raised while the menu was open was hidden under it, and one raised over a dialog sat under its
  shade. Messages show over the menu, inside the dialog that is open, and on wide windows in two lines with their
  whole text.
- On a touch screen a finger that started a scroll on the progress bar moved the track for everyone; a vertical swipe
  now scrolls the page.
- A tablet held sideways showed one row of the queue or none. Short windows get the one-column page (below 820 px of
  height on touch, 720 with a mouse), and two columns always show three rows of the queue or more.
- Why the live connection was turned away (jukecord full, or refused) was shown in English in the Korean panel and
  went with the message; it is said in the panel's language and stays on the playing card while the panel waits.
- In the system's high-contrast colours (forced colours) the progress bar, the motion switch, every selection and
  the charts were invisible or looked alike; they are drawn in the system's colours.
- Skip with a slow answer blanked the playing card until the answer came; it comes back after a second.
- With nothing to play, the card that invites adding music repainted the page sixty times a second for as long as it
  was open, and the listening bars seventy; both now move what the graphics card moves by itself (near nothing at
  rest, twelve a second while listening), and the card rests lit after a few breaths. The look is the same.
- A start-up that could not reach jukecord left a blank page; the waiting page shows and the panel tries again.
- The playing card's keys left Remove alone on a second row at some two-column widths; they drop their words by the
  width of their own row.
- A removed row came back for a moment before it went; Enter pressed twice removed once and showed an error; the
  focus was lost. The row stays gone, one press removes it, and the focus moves to the row that takes its place.
- A long display name pushed the menu key off narrow screens; it is cut with an ellipsis, its whole text as a title.
- Dragging a track's title or cover dragged its row; it carries the track's address.
- On the dark theme faint text fell under 4.5:1 when a bright cover lit the glass behind it; it is lifted, and the
  glass and the light stay.
- At 200 % zoom the list of keyboard shortcuts could not be read to its end without a mouse: dialogs use the height
  of short windows, and a list that still overflows is scrolled with the keyboard.
- Keyboard focus: the playlists dialog opens on its first Load key; the focus stays through a rename, a delete, a new
  or revoked token and a language change; the menu's choices are named for screen readers. Enter in the rename dialog
  no longer opens a second one.
- A server switch said "Reconnecting" and slid every row of the new queue in as if just added.
- The listening bar's small disc started its turn again at every change, each volume step included.
- Skips in quick succession cut the cover's light instead of fading it.
- Alt+arrow at either end of the queue showed an error; it does nothing.
- Statistics: the tooltip says "5 plays · 11-12 · 9 min" (it wrote the time listened like a time of day), the labels
  stand under their bars, and Korean dates read 11/12 and 2026.05 (they read like decimals).
- Touch targets of the page links on tablets, the token name field, the log's columns (they started at three places),
  its filter and tools (they ran off the screen at 561-680 px), and Refresh on small phones.
- With less transparency asked for, the menu, dialogs, messages and the login card are solid too.
- The system's Back closes the open menu or dialog first, one at a time, instead of leaving the panel; the menu marks
  the page in use.
- The login page showed any text given in its address as an error; an unknown error says the login did not go
  through. Its name row is left-aligned on touch screens as elsewhere.
- On phones with a notch or rounded corners the bars and the page keep to the safe area.
- Korean wording throughout the panel (재생 위치, 다음에 재생, 총, 현재 곡, 실행 중, 덮어씀, 만료된 로그인 링크, and the
  refusals the panel and the bot share: 응답 코드, 스테이지 채널, "다시 시도하세요"), and an English refusal that begins
  with jukecord's name keeps its small letter.
- The watchdog ended jukecord when the whole process had been stopped for longer than half a minute and was let go
  again (`docker pause`, a laptop asleep), whenever its thread happened to look before the main one had moved its
  counter; every server then came back paused. A look that itself comes late now starts the count again.
- One client could hold every place under the cap of 4096 connections, health checks included, with ordinary
  keep-alive connections or with answers it never read (the headers of a long audio answer, then nothing). Besides
  the share per address, a connection on which nothing moves for two minutes is closed, as nginx does after one (a
  browser that paused its audio asks again when it plays on), and one turned away at the cap closes the idle ones to
  make room for the next, which the log says once a minute.
- A client that sent many requests in one go without reading the answers (HTTP pipelining, which no browser does)
  had every one answered and held in memory: a few connections filled the heap and stopped jukecord. And one member
  sending a burst of the heavier reads (a year of statistics) held the event loop until the watchdog ended jukecord.
  Both are refused cheaply now; the API's description (`/api/v1/openapi.json`, open to anyone) is made once.
- On a small machine with other servers fetching long tracks, a server whose fetch had to wait for its place gave its
  tracks up as too slow before any of them had started, and stopped after three. The time limit of a fetch now counts
  from when it starts.
- A track that failed on every pass of a looping queue was fetched again on every pass, for as long as the loop ran.
  It now gets one more pass, and leaves the loop when it fails again while other tracks play.
- The reasons a track could not be got: an age-restricted video was taken for YouTube's bot check (and kept in a
  looping queue), the bot check itself read as "it could not be downloaded", and a video for Premium members, one
  locked by DRM, a page withheld for legal reasons (451) and a file too large were kept in a looping queue to be
  fetched again. A premiere or a live stream still to come says that it has not started yet.
- Tabs whose browser was gone without a goodbye (the network lost, a laptop shut) held their login's places until the
  heartbeat found them, up to a minute, so the same browser coming back was told to close a tab or two. A connection
  turned away at a cap has the ones holding that cap's places pinged, and those that do not answer within five
  seconds are let go: the panel's next try gets in.
- A member's changes that the actions refused (no DJ role) used up the rate of the whole address, so a DJ behind the
  same address was told to wait. A refused change gives its address's share back; the member's own rate still holds.
- The live hub, the rate limits and the bot's "listening to" line timed their waits by the system clock: set back (by
  hand, or by NTP after a machine slept), it stopped queue changes reaching open panels, and a login waited out the
  difference on 429s. They time by a clock that only goes forward.
- A listener who switched servers was missing from the listeners in the state it got, until the next listeners
  message a second later.
- A stop waited for any audio answer still under way, which lasts as long as a browser takes to read it, and so ran
  into its ten seconds and ended without leaving voice or closing the database. What is still under way two seconds
  into the stop is cut.
- What Discord said about a person in a server is reused for a minute and then dropped; it was kept until the next
  start, one entry for every person who had opened the panel, in every server.
- `./jukecord restore` took a backup cut short (it has the right first bytes), swapped it in and left jukecord
  restarting in a loop on "database disk image is malformed". The file is read whole by the image's SQLite before
  anything is stopped, and refused with what is wrong with it. `./jukecord backup` prints the backup's whole path,
  which `restore` takes from any folder; `./jukecord restart` after `./jukecord down` says at once that jukecord is
  not running instead of waiting a minute; a value in `.env` with a comment after it is read as Compose reads it.
- The chart refused the `global` values a parent chart gives every chart it depends on, so jukecord could not be a
  dependency, and an upgrade with `--reuse-values` from 0.1.1 stopped on `podLabels`.
- The chart says where a value belongs when it refuses one: the bot's token or the OAuth secret in `env` or
  `extraEnv`, a name the chart sets itself, one name in both, and an OAuth secret without the application's ID (which
  rendered, and then stopped jukecord at start). Its schema refuses what Kubernetes would refuse at install (a size
  like `5K`, a host with a scheme, a label with a space, a range without its length, a variable with both a value and
  a source, a peer that names nothing) and takes what Kubernetes takes (`5k`, `1Pi`, IPv6 ranges). The notes after
  an install say when `JUKECORD_PUBLIC_URL` comes from `extraEnv`'s `valueFrom`, and that with the Ingress on and
  `networkPolicy.ingressFrom` empty any pod of the cluster may reach the port whose `X-Forwarded-For` jukecord
  believes.
- The guides said how many tracks are fetched at once wrongly: up to the fetch limit ahead of time, and twice that for
  tracks somebody is waiting for, beside them. docs/KUBERNETES.md says that a new token in an existing Secret takes
  effect when the pod starts again; the FAQ and the troubleshooting guide, that Docker's restart policy (not the
  systemd unit) starts a jukecord that ended itself.
- The image build stops when a relative `.ts` path is left in the source as JavaScript (a template string, a module's
  address made with `new URL`), which the image could not load, and when a `.js` and a `.ts` of one name sit side by
  side. The weekly FFmpeg check reads a line's first release (9.0) as that line, and the chart's test runs when the
  scripts or what goes into the image change.

### Security

- The workflows pin every outside action by commit, Docker's too, as the 0.2.0 notes said they did, and give the
  release's token to helm through the environment instead of writing it into the step's script.
- `/metrics` takes the standard `Forwarded` header as a sign of a proxy, as it does `X-Forwarded-For`.
- yt-dlp and ffmpeg run without jukecord's settings in their environment, which keeps the token out of what they
  print and pass on; the code now says that this is not a wall against a child program that turns hostile, as it runs
  as jukecord's user.

## [0.2.0] - 2026-11-12

### Changed

- The panel is remade in glass, lit by the music. The cards are frosted glass over a field that takes its light from
  the cover of the track playing, and a glow of the cover's colours breathes behind the turning disc; with nothing
  playing the field rests near grey, and the login page is lit by the mark's rainbow. The rainbow travels round the
  disc's rim and runs along the progress bar while a track plays, and rests white when it is paused. Rows are bare
  until the pointer or the keyboard is on them, each with its cover and the record peeking out from behind it. Keys
  are glass, the main key solid, inputs sunk in. Both themes.
- The panel moves, softly: the cards rise into place when it opens, a new track fades in, Skip moves the old one out,
  rows glide to their new places when the queue is shuffled or reordered, come in when added and go out when removed,
  and the card to add music breathes when there is nothing to play. Motion off (in the menu, or asked by the system)
  keeps all of it still, and the system's setting for less transparency turns the glass solid.
- The top bar: the page in use is underlined along the bar's foot, the version is a plain word beside the name, and
  the account key opens the menu and closes it again.
- Refusals and failures read in the panel's language: the Korean panel showed the server's English ("no such site"),
  and the English one showed it without a capital. The panel and the bot now share one table.
- Statistics: each label stands under its own bar and each number on its line, the axis top stays close above the
  tallest bar (52 gives 60, not 100), a year of weeks is labelled by year and month, and the tables' columns say what
  they hold. The log: one record's level is in the singular and in the panel's language, and dates are year-month-day.
- A crowd of panels costs little more than one: each live message is made once for every panel showing the server,
  and a big one (a long queue) is compressed once, as gzip, and sent as the same bytes to every browser that can unpack
  it, instead of being compressed again for each connection. The queue goes out at most four times a second with the
  queue as it is, and who is listening at most once a second, naming the first twenty. On two cores a thousand panels
  at three queue changes a second stay connected and see each change in under a tenth of a second, where two hundred
  were cut off before; an idle panel takes about 15 KiB of memory instead of 0.36 MiB.
- Changes are held to ten a second per login and per address, twenty at once; skip, play now, jump and drop to two a
  second, five at once. Beyond that the answer is 429 `rate-limited` with Retry-After. The host is not held to them.
- While jukecord has fallen behind (its event loop over 0.2 s late), audio and changes from anyone but the host are
  answered at once with 503 `busy` and Retry-After, so the voice and the live updates catch up first. `/metrics` shows
  the delay.
- At most twice the fetch limit of tracks somebody waits for are fetched at once (four on two cores): a storm of skips
  no longer runs a hundred yt-dlp and ffmpeg processes.
- The chart's image is `ghcr.io/kanggu12/jukecord` in the checkout too, not only in the packaged chart. The pod asks
  for 250m and 512Mi and may use 1536Mi (was 100m, 256Mi and 1Gi): Node's heap ceiling is about half the limit, and
  yt-dlp and ffmpeg share the rest. The readiness probe waits 5 s and six misses, the startup probe 3 s; the image's
  health check runs once a minute.
- Upgrading the chart: `env` refuses the token, the OAuth secret and the names the chart sets; `discord.existingSecret`
  together with `discord.token` or `discord.clientSecret` stops the install; an existing Secret must hold `token`, and
  with a client ID set, `clientSecret` too. Give your values file again rather than `--reuse-values`.
- Compose gives the container 1 GiB of memory without swap, at most 1024 processes and a 256 MiB `/tmp`, and needs
  Compose 2.24 or newer.
- The front door lists `restart` and `version`, builds the image before the first start instead of trying to pull
  `jukecord:local`, takes a relative backup name from where it is typed, and `doctor` exits 1 when a check fails.
- The release image says when and on which base it was built; its notes are the CHANGELOG section alone.

### Added

- `JUKECORD_LIVE_MAX`: the most open panels at once (1000 by default); also at most ten per login and twenty per
  address (the host's own count in the total only). One more is told why (1013), and the panel says so in the bar and
  tries again later than after a drop (15 s, doubling to a minute).
- A watchdog: when jukecord's main thread has not answered for 30 seconds, the process ends itself with a line in the
  log, and the restart policy starts it again with every server paused where it was. Docker restarts a container that
  exits, not one that hangs.
- The data folder keeps the newest seven backups.
- The chart: a README (`helm show readme`), `extraEnv` for what `env` cannot hold (`NODE_OPTIONS`, `TZ`,
  `HTTPS_PROXY`, a value from a ConfigMap), `podLabels`, and `networkPolicy.ingressFrom`, which lets only the peers
  named reach the panel's port: behind an Ingress, its controller alone, so the `X-Forwarded-For` jukecord believes
  cannot come from another pod. It has an icon, a maintainer and Artifact Hub's annotations.
- A weekly check fails when a newer yt-dlp is out than the image carries, and prints the sums to bump to; the FFmpeg
  check adds a notice when a newer line than 7.1 exists. Dependabot proposes newer actions, base-image digests and npm
  packages once a week, one pull request per kind.
- [Questions and answers](docs/FAQ.md): what it takes to run, how many people can use it at once, listening with
  friends, what leaves your computer. The guides gain upgrading, uninstalling, backup and restore on Kubernetes,
  memory and CPU, nginx beside Caddy, a second copy on one machine (`COMPOSE_PROJECT_NAME`), and checking a release
  with `gh attestation verify`.
- `tests/perf/measure.sh` measures a server used every day for a year (a thousand tracks queued, 10,000 plays) on two
  processor cores: memory, each read the panel makes, a track's encoding, and a crowd of a thousand panels.
  [Testing](docs/TESTING.md#measurements) has the figures.

### Fixed

- On phones a long title made the page wider than the screen, with the menu key and the cards cut off.
- On phones and tablets the menu could not be closed by touch: it has a close key now, and the key that opens it closes
  it.
- Toasts on phones were cut off at the screen's edge and pushed the menu key off it: they hang under the bar there,
  on up to two lines.
- Escape closes only the newest layer (a rename dialog over the playlists, not both), Tab stays inside it, and the
  player's shortcuts wait while a menu or a dialog is open (an arrow key in the menu seeked the music). Opening the
  menu from the keyboard on a wide window left the focus on the page behind it.
- Discord avatars never appeared: the picture was only attached once loaded, and never started loading.
- The Add key looked ready again while its lookup was still running, when anything else changed meanwhile.
- Badges ("View only", a log record's level) broke inside the word and spilled out of their pill; the log page was
  wider than a phone.
- Touch targets: the seek bar, the volume, the motion switch, the Discord login key and the logo are a finger's size;
  on the narrowest phones the playing card's keys keep to two tidy rows.
- The first connection says "Connecting", not "Reconnecting"; before it, the card says so instead of standing blank,
  and people who may only look are told why the keys are off on touch screens too.
- Light theme: the state colours and the paused disc's rim reach the contrast they need.
- Removing 900 duplicates from a thousand-track queue took about a second, during which no server's music was fed;
  it takes a few milliseconds.
- With the queue on repeat, a track that failed once left the loop for good; it goes back to the end unless it is
  gone for good (removed, private, nothing playable). An outage emptied a queue of one or two tracks; they are put
  back, as three failures in a row put theirs back.
- A server that removed the bot kept fetching and pinning its next tracks; a stopped player needs nothing ahead. The
  next tracks were fetched ahead only once the current one had loaded.
- MP3 copies of long tracks always failed (a fixed minute); they get the time fetching the track gets.
- A DJ role deleted in Discord left only the server's managers able to change the music; it counts as none.
- An address blocked for failed logins also refused the right token, cookie or login link; only failing ones are
  refused now.
- yt-dlp no longer waits on a site that stops in the middle of an answer: the proxy closes yt-dlp's side too.
- The history pages in the order entries were written, so a clock set back cannot hide an entry.
- The front door says why when Docker is not answering or Compose cannot read `.env` (with the line), instead of "not
  running", a doctor that passed, or no message at all; `restore` refuses a file that is not a database before it
  stops anything; the time zone is read on macOS too.
- The notes after `helm install` give https for an Ingress with TLS, as the pod gets, and say when a secret is in the
  values, when the Ingress has no TLS, and when it has no host. helm test's pod takes the image pull secrets, node
  selector and tolerations jukecord's pod has.
- The guides name the Compose volume as Docker does (`jukecord_jukecord-data`), the Kubernetes example has TLS, the
  build cache (about 800 MB) can be removed alone, and they say what the systemd unit is for.

### Security

- yt-dlp, ffmpeg and the JavaScript runtime yt-dlp starts no longer inherit jukecord's settings, the bot's token and
  the OAuth secret among them. The chart gives jukecord both as files (`JUKECORD_DISCORD_TOKEN_FILE`,
  `JUKECORD_DISCORD_CLIENT_SECRET_FILE`), not as variables.
- `/metrics` answers only a scraper beside jukecord: a request through the reverse proxy or from a public address gets
  a 404 instead of the version and the counts.
- A client that sends half a request no longer holds its connection for good: a request must arrive within 30 s
  (its headers within 15 s), and at most 4096 connections are open at once. Answers (audio to a slow phone) and live
  connections have no time limit.
- The image keeps no npm and no setuid or setgid program, and jukecord's files are 644 and its folders 755 instead of
  all 755.
- The release's outside actions that hold a token with write access are pinned by commit; the chart test runs on pull
  requests, and CI runs the image without capabilities.

## [0.1.1] - 2026-11-12

### Changed

- The image is half the size: 423 MB instead of 843 MB on disk, 145 MiB instead of 290 MiB to download (gzip). FFmpeg
  7.1.5 is built in it for what jukecord does (every format FFmpeg reads on its own, https, Opus and MP3 out) instead
  of Debian's package with the libraries of every codec and device; it reads, measures and writes as before (sixteen
  kinds of file compared, the same lengths and loudness).
- The panel's first visit fetches about 300 KiB instead of 2.1 MiB: the font comes in pieces by character range
  (Pretendard's own dynamic subset), and the scripts and styles are sent compressed, made so once by the build.
- Live updates go compressed to browsers: a queue of a thousand tracks is about 60 KiB on the wire instead of
  330 KiB, sent to every listener whenever the queue changes.
- Browsers keep the font's pieces for a year (their names carry a hash of their content), so a page asks for none of
  them again.
- Tracks fetched ahead of time take turns across every server: at most half the processors' worth at once (2 to 6),
  after any track somebody is waiting for, which always starts at once. A few servers fetching ahead can no longer take
  a small machine over and hold up the track someone wants now.
- One server can have at most three of the four lookups at a time, so a busy server leaves room for another.

### Fixed

- A track whose file cannot be read as it arrives (an MP4 with its index at the end, as some sites serve it) is
  fetched whole, up to 512 MB and with its progress shown, and plays, instead of failing as "the downloaded audio is
  empty".
- Accessibility: the logo link has a name on phones, each page has one main landmark and one level-one heading, the
  menu's sheet is a valid dialog, the log can be scrolled from the keyboard, and the player's heading is not read out
  empty before the first state. The panel walk runs axe-core on the pages it photographs and fails on any rule broken.
- A server that removes the bot: its player stops (nothing more is fetched for it), the bot leaves its voice channel,
  and the commands are registered again if the server adds the bot back; before, a remembered fingerprint skipped them.
- A part that fails while hearing about a change (a panel's message, a card) no longer keeps the others from hearing
  it, nor takes the process down with every server's music when the change came from a player's timer.
- Audio files keep their day-long browser cache; the panel files' "no-cache" had replaced it.

### Security

- The image's FFmpeg has only the four libraries it needs (Opus, LAME, OpenSSL and zlib) instead of the libraries of
  every codec and device that Debian's package brings, so much less code reads the media sites send. Debian's updates
  no longer reach it by themselves: a weekly check fails when a newer FFmpeg release of its line is out, and a patch
  release of jukecord brings it.

## [0.1.0] - 2026-11-12

The first release.

### Added

- A Discord music bot with one queue and one player for each server: add by address or search words from YouTube,
  SoundCloud and the other sites yt-dlp reads (a playlist page adds its tracks), play now or next, skip, seek, pause,
  repeat a track or the queue, reorder, shuffle, remove duplicates, saved playlists and the history. After a restart
  each server comes back paused where it was.
- Listening in the browser: **Listen here** plays the same file in step with the voice channel (within 0.3 s of the
  player's clock), at its own volume, with the media keys and the lock screen. Safari gets an MP3 copy.
- Tracks fetched once and kept as Opus with their loudness evened out, in a cache with a size limit. The next tracks
  are fetched while one plays, and the voice channel gets the cached file as it is. A voice stream that breaks starts
  again where the track is; three tracks in a row that cannot be got stop the player and go back to the front of the
  queue, with a short reason shown.
- Four ways in, with the same actions and rules: slash commands in English and Korean, answered with cards and
  buttons; the web panel; the `jukecord` command, with `--json` for scripts; and an HTTP API described by OpenAPI 3.1,
  with live updates over WebSocket.
- Logging in with Discord (the identify scope only), one-time links for the host, API tokens with read, control or
  admin scope, and a DJ role for each server.
- The panel in light and dark, in English and Korean, from phones to 4K screens: the player on a turning disc, the
  queue, the voice channel and who listens in browsers, recently played, statistics over a week up to a year with a
  table view for each chart, the log page and keyboard shortcuts.
- Running it: `./jukecord` with Docker Compose (up, open, status, logs, doctor, update, backup, restore, down); an
  image for amd64 and arm64 on Node 26 and Debian 13; a Helm chart with a NetworkPolicy, three probes, a read-only
  non-root pod and `helm test`; an optional systemd unit; `/healthz`, `/readyz` and `/metrics`.
- Settings from `JUKECORD_*` variables, secrets also from files, every problem reported at once. Logs on the console
  and in a rotated JSON file, with secrets masked.
- Guides: using it, installing, Kubernetes, without internet, the API, troubleshooting, architecture, decisions and
  testing.

### Security

Hardened before the release, after a review of the web side, the fetching and the chart:

- Logins, API tokens and login links are 32 random bytes, stored only as SHA-256 hashes, so a copy of the database logs
  nobody in. The host token is a file only jukecord's user can read.
- A change from the panel must carry the session's CSRF token. The session cookie is httpOnly and SameSite=Lax, and
  Secure behind https. A WebSocket with a cookie is accepted from the panel's own origin only, and it ends with its
  login: at once on logging out, within 30 s for an expired session or a revoked token, and within about a minute and a
  half for someone no longer in the server.
- Twenty failed logins from one address within ten minutes block it for a while, for the audio, the live updates and
  logging out too. IPv6 counts by its /56, and at most 10,000 addresses are remembered, the oldest forgotten first.
- Tracks come only from public addresses. Every connection yt-dlp makes, redirects and a playlist's entries included,
  goes through a proxy inside jukecord that refuses private networks; `JUKECORD_ALLOW_PRIVATE_ADDRESSES` allows them
  for a media server at home. DNS lookups have a time limit.
- At most four lookups (two per person) and two MP3 copies run at once; another is refused with "try again in a
  moment" instead of starting more processes than a small server has memory for.
- A browser gets a track's audio only while a server it can open plays or queues it. The panel lists only the voice
  channels a person can see, and the bot joins a channel only for someone who may go there.
- After logging in with Discord, only a page of the panel can come next. Pages carry a content security policy and
  cannot be framed.
- Everything jukecord writes is readable by its own user only, and a database copied in with a looser mode is made so
  again when it is opened.

[Unreleased]: https://github.com/kanggu12/jukecord/compare/v0.7.5...HEAD
[0.7.5]: https://github.com/kanggu12/jukecord/compare/v0.7.4...v0.7.5
[0.7.4]: https://github.com/kanggu12/jukecord/compare/v0.7.3...v0.7.4
[0.7.3]: https://github.com/kanggu12/jukecord/compare/v0.7.2...v0.7.3
[0.7.2]: https://github.com/kanggu12/jukecord/compare/v0.7.1...v0.7.2
[0.7.1]: https://github.com/kanggu12/jukecord/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/kanggu12/jukecord/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/kanggu12/jukecord/releases/tag/v0.6.0
