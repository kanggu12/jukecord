# Decisions

Why jukecord is built the way it is, one decision at a time. Each says what was chosen, what else was looked at, and
why.

## TypeScript run as it is

Node 24 runs `.ts` files by stripping the types, so the server has no build step: a checkout runs as it is. Only syntax
that can be stripped is used (no enums, namespaces or parameter properties), which `tsc` checks (`erasableSyntaxOnly`).
The image carries the same source with the types already stripped, as `.js` files (`scripts/strip-types.ts`, with Node's
own `stripTypeScriptTypes`). Stripping on every start loads Node's TypeScript parser into each process: in the image on
two cores the server rested at 96 MiB that way and at 78 MiB stripped (0.2.1), and a `jukecord` command took 150 ms and
100 ms. The stripping leaves spaces where the types were, so every line and column of a `.js` file is the same place in
its `.ts` file, and a stack trace from the image points into the source. A bundle, as the panel has, would have put the
server into one file with other line numbers. Type checking is TypeScript 7; linting and formatting are Biome
(typescript-eslint did not yet support TypeScript 7). The panel is bundled with esbuild, since browsers need JavaScript.

## SQLite by default, Node's own

`node:sqlite` needs no native add-on, so nothing is compiled when the image is built for arm64 and nothing breaks when
Node is upgraded. It is still marked experimental in Node 24, so every query lives in the store's files
(`src/store/`): if its interface changes, those change. SQLite stays the default whatever else jukecord can use: a
group of friends needs no database server, nothing is set up before the first start, and a backup is one file.

## PostgreSQL and MySQL beside it, tested alike

A host who already runs a database server, or wants jukecord's data where the rest of theirs is backed up, can point
jukecord at PostgreSQL or MySQL/MariaDB; the services of a split need a database they all reach. A database tested less
than the others breaks quietly, so the store's tests run on SQLite and on the oldest and the newest supported release
of each server on every change (`eachDatabase`, and six service containers in CI), and a migration past the servers'
baseline fails its test until it is written for all three.

## SQL by hand, with a dialect layer

No ORM and no query builder: the repositories keep their SQL, which reads as what it does, and storage depends on
`node:sqlite` and two small pure-JavaScript drivers alone. What differs between the three databases is a short list,
kept in one file (`src/store/dialect.ts`): placeholders (`?`, numbered for PostgreSQL by its executor), upserts
(`ON CONFLICT`, MySQL's `ON DUPLICATE KEY UPDATE` with a row alias, MariaDB's `VALUES()`), the id of a row just made
(`RETURNING`, MySQL's `LAST_INSERT_ID`), null-safe comparisons, whole-number division, and a source address too long for
an index, which the servers key by its SHA-256 in a stored column. Each MySQL connection is set to `ANSI_QUOTES` and
`PIPES_AS_CONCAT`, so the shared SQL quotes names and joins text the same way everywhere. Time arithmetic left SQL: the
repositories cut timestamps into whole days and hours by division and name the dates in TypeScript, so every database
counts days alike.

## Lanes at READ COMMITTED, and a turn for each check

On SQLite one writer at a time made a check and the change after it (a login's thousand likes, a listening link's last
place for a guest) safe inside a transaction. A server at its usual isolation would let two such transactions both
pass the check.

The first answer was the serializable level for every transaction on a server, run again from the start when the server
refused it for another's sake (PostgreSQL's 40001 and 40P01, MySQL's 1213, MariaDB's 1020). Measured, it refused work
that never touched another's rows: PostgreSQL tracks what a transaction read by index pages and whole tables, and
MariaDB locks the gaps between rows it read. Ten servers' queues at once, each in its own lane, for twelve rounds,
still failed 9 to 11 times on PostgreSQL and 2 or 3 times on MariaDB after every try, and MySQL had 54 to 57 tries
refused; fifty browsers at once at one listening link failed 2 of 50 on PostgreSQL 14 and MariaDB 11.8. So each
transaction now says what keeps it in order:

- A server's work runs in its lane already, one change at a time, and a row written and read back hangs on no check
  of its own: both run at `READ COMMITTED`, which refuses nothing. Two of them only wait for a row both write.
- A check and the write that hangs on it first take a turn on their key, a lock of the database's own
  (`pg_advisory_xact_lock` on PostgreSQL, `GET_LOCK` on MySQL and MariaDB), then run at `READ COMMITTED`. The likes of
  one login, or the places of one link, go one at a time; different keys never wait for each other.
- Those waiting for a key's turn wait in line in jukecord's own process, holding no connection. A burst of 150
  browsers at one link held all ten of the pool's connections before, and another server's statement waited 441 to
  680 ms; in line, it waits 4 to 10 ms.
- A transaction that says nothing is still serializable and run again when refused, up to six tries in all, 10 to
  160 ms apart. Transactions that only read several things (statistics, Wrapped, a copy) are snapshots, which never
  wait and are never refused.

The same runs then failed nothing on any of the six servers CI tests. A test runs the checks of one key at once: they
go one at a time, one passes at the limit, and keys apart never wait for each other.

## The servers start at schema 8

SQLite runs its migrations 1 to 8 as they were released, since a migration already run is never edited. A server
database is new in 0.4, and replaying SQLite's history there would be work with nothing to keep: PostgreSQL and MySQL
start at a baseline that makes schema 8 in one step, and every migration after it is written for the three together.
MySQL commits each `CREATE TABLE` on its own, so its baseline makes only the tables that are missing and is done only
once every table is there: a start stopped halfway is finished by the next. Two jukecords starting on a new database
at once (a core and its edges) take a lock of the server's first and then read at `READ COMMITTED`, so the second
finds what the first made; with a serializable view taken while it waited for the lock, it failed five times in ten.

## The drivers load only for their address

`pg` and `mysql2` are pure JavaScript, so the release's programs need no native build of them for each system. They
are imported when an address of their kind is opened: a jukecord on SQLite loads none of their modules.

## Any backup goes into any database

A backup is a SQLite file, whatever the database: SQLite's own `VACUUM INTO`, or a server's rows copied into a new file
as one moment's view. One restore serves every kind, and a backup can carry a host from one kind to another. The same
copy (`src/store/copy.ts`: tables in the order of their foreign keys, pages by key, the target in one transaction, the
rows counted before the commit, each table's next id set past every id the source ever gave, its counter carried over)
is `jukecord db copy`, in the same release that brought the servers, so no host is held to the database they began with.
Past the ids copied alone was not enough: the next queue item after a move took the id of one just played, and a panel
or a script holding that id acted on another track.

## An asynchronous store, a lane per server

A network database answers later, so every store method returns a promise. In 0.3 a server's change ran to its end in
one step of the event loop, and two changes never met halfway. Lanes keep that: each server's changes (actions, the
player's transitions, autoplay, votes) take their turns, other servers' run beside them, and reads need no turn. A
player does its database work before it changes its state, in one step, so nobody sees a player half changed. The
tests run the races 0.3 could not have (an add and a skip at once, over a store that answers a turn later), and they
fail with the lanes taken out.

## Ogg Opus through to Discord

Discord's voice carries Opus. Preparing every track as Ogg Opus once means voice sends the file as it is, with no
encoder in the process and no native Opus module (a common source of build failures on arm64). The same file is what
browsers play.

## A track's length is its file's, in whole seconds rounded

A site's length is a figure of its own (YouTube rounds to the second, some sites say none), and the file jukecord makes
is a little longer or shorter. Once jukecord has made a track's file, or found it in its cache, the length it measured
is the track's, so the lists, the player and the command line show one length. Lengths and places are shown in whole
seconds rounded to the nearest, as the sites round theirs: a file of 136.6 s is YouTube's 2:17, and the bar at the end
reads 2:17 / 2:17, where flooring kept a second's gap to every site's figure.

## yt-dlp's own build, run with the image's Node

yt-dlp needs a JavaScript runtime for YouTube. Its official single-folder build carries Python and everything else it
needs; jukecord passes it the Node it already runs on (`--js-runtimes node`), so the image has no Python and no Deno.
The version and its checksum are pinned in the Dockerfile; a newer release comes with a newer image, and
`jukecord doctor` says when one is out.

## A proxy in front of yt-dlp

Anyone who may add tracks chooses an address that the server then fetches. Checking that address is not enough:
yt-dlp follows redirects and fetches what a playlist lists, and a name can resolve to one address for the check and
another for the fetch. A proxy that yt-dlp must use sees every connection and connects only where it checked, which
covers all of them with one rule and no change to yt-dlp. For a media server on the local network,
`JUKECORD_ALLOW_PRIVATE_ADDRESSES` turns the rule off.

Behind a proxy the host names (`HTTPS_PROXY`, `NO_PROXY`), that guard checks each connection as before and then asks
the proxy for it by name, so domain rules of the proxy's still apply; a name only the proxy can look up goes to it
unchecked by address, as the proxy's network decides it. jukecord reads the variables itself, for its own requests
alone: Node's `NODE_USE_ENV_PROXY` sent every request of the process through the proxy, the command's to 127.0.0.1
and an edge's to its core among them unless `NO_PROXY` named them, and connected past the address jukecord checked.

## Debian, not Alpine

The image is Node 26 on Debian 13, pinned by digest. Alpine would be smaller, but musl's resolver has failed name
lookups in Kubernetes clusters, which the Helm chart is for.

## FFmpeg built for audio

Debian's ffmpeg package brings the libraries of every codec and device FFmpeg supports: 451 MB of an 843 MB image, for a
program that jukecord asks to read audio and write Opus and MP3. The image builds FFmpeg 7.1.6 from its signed release
instead: every demuxer, decoder, parser, protocol and audio filter of FFmpeg's own (whatever yt-dlp hands over, from a
pipe or over https), the Opus, MP3 and PCM encoders, and four libraries (Opus, LAME, OpenSSL, zlib). It is one 21 MB
program, LGPL with no GPL parts, and the image is 423 MB. The two were compared on sixteen kinds of file (audio alone,
and the audio of video files) through jukecord's own commands: the same results, lengths and loudness. CI runs the three
commands on each architecture's image and fails an image over 500 MB. Debian's security updates no longer reach FFmpeg
by themselves: a weekly check (`.github/workflows/ffmpeg-release.yml`) fails when a newer release of the pinned line is
out, and a patch release of jukecord brings it.

## One process by default, a core and edges when asked

A bot token allows one gateway session, so whatever plays the music is one process: the players, the voice and the
media live in the core, with the volume, and the chart runs it as one pod replaced with `Recreate`. What grows with the
number of people (the panels, the API, the live connections, the logins) runs in edges, as many as wanted, which ask
the core over the bus. One process stays the default: a group of friends needs neither a database server nor Redis,
and the split is the same image with a role, so a host moves to it without installing anything else of jukecord's.

## A lease for the core, and no waiting on one that is gone

The core takes a lease on the bus's server (20 seconds, renewed every four) before it opens anything, so two cores never
play at once: a second waits, and takes over when the first lets go. A core that could not renew its lease for 13
seconds steps down, and a core whose process was frozen past that (a machine paused, a long stop of the whole process)
steps down as it wakes: its steady clock is looked at before each heartbeat and before anything only the acting core
writes, so it neither says it runs nor writes over the next core's state. The lease's value holds when it was taken, by
the bus server's clock, and each heartbeat says it: an edge never follows a core whose lease is older than the one it
follows. Commands are published, and Redis says how many heard: none means no core, refused at once with 503. An edge
that hears no heartbeat for five seconds refuses every command still waiting and closes its panels' connections (1012),
which reconnect and take the new core's state; a command that reaches the core after its caller gave up is not run. A
lost core is a short refusal, never a request that hangs.

## One jukecord acts on a database, held in the database itself

The lease keeps two cores of one bus apart; nothing kept two one-process jukecords on one database apart (a second
checkout started with the same address, an old container left beside a new one), and both played, each writing over the
other's state, both logged in to Discord with one token, without a word. So the jukecord that plays holds the database
alone, with a lock of the database's own on a connection kept for it: PostgreSQL's advisory lock, MySQL's named lock, a
SQLite write begun on the file beside the database. The edges, which only read and log people in, hold the shared hold
alone. A second one process run by hand is refused at its start with an exit the launcher does not take for a restart;
one a supervisor runs (Docker, Kubernetes, systemd, the launcher) waits instead, and a second core waits, as for the
lease. Refused under a supervisor, it was only started again, and again: a loop that kept trying the database, took it
the moment the first one's hold was lost, and while it waits it says so in its log, on `/readyz` (503, `waiting`) and
to `jukecord status`. A core needs both: the lease keeps a core whose database connection dropped from acting beside
the next, and the database's hold keeps a core that is frozen but connected from being replaced while it could still
wake up and write.

Holding the lock is not enough by itself: a connection lost (the database restarting) takes the lock with it, and the
jukecord learned whether another took the database only as it took its hold back, up to half a minute later; two
acted meanwhile, each over the other's state. So one fence decides for every role whether a jukecord may write what
only the one that plays writes: its hold is sure (its lock found on its connection's own session within the last three
seconds, by the steady clock, checked every second), and a core's lease is sure too. A hold lost is taken back every
second, and nothing is written meanwhile; what would have been is told the database does not answer (a person is asked
to try again in a moment, a player holds at the end of its track), and goes on once the hold is sure again, or the
jukecord stops, if another took the database. A lock found on another session is a hold lost too: a pooler that hands
each transaction to a session of its own (PgBouncer in transaction mode, many cloud proxies) keeps the lock on a
session nobody watches, so only session pooling, or none, can be used.

Which database the holds are of is asked of the server, on their own connection (`src/store/identity.ts`): keyed by
the address as written, `.../jk` and `.../jk?schema=public` were two databases to the locks and one to the tables, and
two jukecords acted on one schema. The connection asks the server to end it after a minute without a word (never later
than the server's own limit, which is kept when it is shorter, and set on the session that took the lock alone), so a
jukecord that vanished (its machine gone) lets go within a minute rather than the hours a server keeps a dead
connection; a process frozen that long lets go the same way, and finds, as it wakes, that it may no longer act. The
shared hold's connection asks the same, so one left behind keeps `jukecord db copy` and a restore out for a minute at
most. Every copy into a database takes it alone first, the move from the panel too, which copied without it and emptied
a database a running jukecord used. Something between
jukecord and the server (a proxy, a load balancer, a NAT that forgot the flow) can cut a connection on jukecord's side
alone, and the server then keeps the session, its lock with it: each hold remembers which session of the server's took
its lock (PostgreSQL's backend and when it started, MySQL's connection id and when the server started, as a server
started again gives the ids again), so the acting hold, finding its lock held as it takes it again, ends that session
of its own and takes the lock back, where it took itself for another jukecord and stopped; and a start soon after
(`acting.json` in the data folder names that session) waits for the server to end it, saying so, rather than refuse.

## Redis or Valkey, through one small client

The bus and the shared cache use one server: Redis (6.2 or newer, for `GETDEL`) or Valkey, which speaks the same
protocol. The client is `@redis/client`, node-redis's core with no dependencies of its own; the `redis` package around
it adds four module clients jukecord never calls. A call fails at once while the server is away instead of waiting in
a queue, each has a two-second limit, and jukecord pings every three seconds: a connection the server left without
closing it kept a call written to it waiting for ever.

A full server should drop the least often used keys (`allkeys-lfu`), as the Compose split's Valkey does. With
`allkeys-lru` and 2 MB, a flood of 50,000 keys each written once pushed out a name's failed-login count; with
`allkeys-lfu` the flood went first and the count, added to on every try, read 20 after it.
The core's lease, renewed every few seconds, stays the same way. The cache in jukecord's own memory keeps its counters
apart from its entries, bounded on their own, so no number of entries pushes a count out there either.

## Rates that fail open

When the shared cache does not answer, the rate limits let requests through and say so in the log once a minute.
Turning everyone away while the cache is down would be what the limits are there to prevent.

## Logins with no password kept

jukecord keeps no password. The host proves itself by being able to read the host token in the data directory (its
command line does that) and hands browsers one-time links. Everyone else logs in with Discord, asking only for their
identity (membership and roles come through the bot), or through the host's own identity provider or directory, which
checks who they are. Every secret jukecord makes is 32 random bytes stored as a SHA-256 hash.

## The host's identity provider, through OpenID Connect

`openid-client`, a certified implementation in plain JavaScript: discovery, the authorization code flow with PKCE, state
and nonce, and the ID token's signature checked against the issuer's keys. What a login needs while the browser is at
the provider waits in the shared cache under the state's hash, for ten minutes and one use, so the browser may come
back to any edge; a cookie ties it to the browser that left. Nothing of the provider's (no token, no claim) is kept once
the person is in. SAML is not built in: a broker such as Keycloak signs people in with a SAML provider and hands them
on over OpenID Connect.

## Directory accounts: found by the service, checked by a bind

`ldapts`, in TypeScript with no native parts. The service account finds the person, the typed name escaped into the
filter, and reads their groups; a bind as the person then checks the password, so jukecord never reads a password hash.
An empty password, which many directories take for an anonymous bind, is refused before the directory is asked.
Active Directory's nested groups are a choice of the host's, since OpenLDAP answers that rule with nothing. A directory
that takes passwords over an encrypted connection only refuses a plain bind, and jukecord says to use `ldaps://` or
StartTLS instead of calling the directory unreachable.

A right password that Active Directory refuses (expired, to be changed first, the account off or locked) is answered
as a wrong one, the reason only in the log, so the form tells nobody which accounts exist or are off. Each try is
counted before the directory is asked, by the address, by the name as directories compare names (case, widths and
invisible characters aside) and by the account found, and a login that works takes its try back: sixty tries sent at
once cost twenty binds.

## Members are people of the data, by their groups

A member has a key of their own in jukecord's data (`oidc:` or `ldap:` and 15 hex digits of a SHA-256 over the
provider, its issuer and the subject), never a Discord ID, so what they add, like and make shows their name, and the
subject itself is not kept. Groups decide every login through a provider, the ones linked to a Discord account too:
someone in none of the lists is refused, and a host who wants everyone in writes `*`. Members make no API tokens, and
a member's login lasts eight hours: groups are read at a login, and a token or a long login would outlast what they
say at the next one. The host, and an admin member, can end any login sooner.

A claim that names a Discord account is only as good as whoever may edit the attribute behind it. So an SSO login
becomes that Discord user only once the person has proved it at Discord, through Discord's own login, and the pair is
then kept (`member_links`); until then, or without Discord login, the person comes in as a member.

## The settings and the login links stay the host's

A member at the admin level may do what the host may in every server, but neither sees nor changes jukecord's own
settings, which hold the secrets and say where the database and the logins are, nor makes login links. A link makes a
host's session, and from it a token that never expires, or a friend's of thirty days: either would outlive the level a
member's groups gave them at their login.

## Settings from the environment, then saved, then the default

Every setting is defined once (`src/settings/definitions.ts`: its name, group, kind, limits, default, and whether it
applies at once), and the start, the page, the command, the API and the guide's table all come from that table. A value
in the environment wins, so a deployment that sets one (a Compose `.env`, a chart's values) stays in charge and the page
shows it locked. An empty variable counts as unset, as Compose writes an empty line of `.env`; the examples leave the
defaults empty, so a copied example locks nothing. A saved value is checked by the rules the start uses, a section's
changes all or none, with the revision each was read at, so two people saving at once do not undo each other.

What jukecord needs before its database opens (where it listens, the database's address, the shared cache, the
certificate authorities) cannot come from that database, so it is kept in `settings.json` in the data folder. The
saved secrets go there too, never into the database: a backup, a `db copy` or a database server's dump never carries
one. In a split every service reads these from its own environment, where the deployment put them, and the database
holds only what every service shares.

## A restart is an exit for what runs jukecord

A restart stops jukecord as SIGTERM does and exits with code 75, for what runs it to start it again: Docker's restart
policy, the kubelet, systemd, or the program's launcher. 75 is `EX_TEMPFAIL`; 0 would leave a systemd unit with
`Restart=on-failure` stopped. jukecord tells which runs it from its environment: `KUBERNETES_SERVICE_HOST` in every
pod, `JUKECORD_SUPERVISOR` set by `compose.yaml`, the launcher, or a systemd unit of the host's. Not systemd's own
`INVOCATION_ID`: every unit's process has one, and systemd's default, `Restart=no`, would leave jukecord stopped after a
restart it had offered. Where nothing would start it again, as in a terminal, the restart is refused, since it would
only stop jukecord.

## A database move copies twice

The page moves jukecord to another database while the music plays. The copy reads from a connection of its own, as one
moment's view (never the store's one SQLite connection, which a long read would hold), and shows its progress. The
switch then stops jukecord, copies again once every part that writes has stopped, so nothing written after the first
copy is left behind, writes the new address to `settings.json`, and starts again on it. Every stop halts the players
before anything else: their clocks, their timers and the fetches under way stop where they are, so no track ends and
nothing is written between the last save and the database closing (a copy into a server waits on the network, and the
players' timers would run meanwhile, writing what the last copy never sees). A last copy that fails writes nothing, and
jukecord starts again on the database it used, the page saying why. The address is no field of the page: a new address
alone would leave the data behind.

## One file of authorities for every connection

A private authority (a company's, a cluster's) is trusted once, for every TLS connection jukecord makes:
`JUKECORD_CA_FILE` is added to Node's default list at the start of every role and of the command, before any
connection. Every client jukecord uses passes no authority of its own unless its own setting names one, so each
trusts that list; a connection that names one (the database's `sslrootcert`, `JUKECORD_LDAP_CA_FILE`) trusts that
alone, as before. Node's `NODE_EXTRA_CA_CERTS` does the same from the environment, but it has no effect from the
`.env` file the programs read. yt-dlp and FFmpeg are programs of their own and keep their builds' authorities.

## The queue is the server's, not the voice channel's

The player keeps going without a voice connection, so a server can listen in browsers only, the bot can leave an
empty channel without stopping the music, and jukecord runs without any bot at all (browser-only). Leaving voice only
stops sending sound nobody is there to hear.

## Four ways in, one list of actions

Features that appear in only one place are the usual way a bot's panel and its commands drift apart. Making every
feature an action, and checking at compile time and in tests that each way in offers every action, makes that drift a
failing build instead of a bug report.

## Glass, lit by the music

The panel is frosted glass over a field of light, and the light is the music's own: the cover of the track playing,
blurred far out of shape behind the cards and again as a glow behind the turning disc. Nothing playing, the field
rests near grey. So the panel has colour without a colour scheme of its own to wear out, and what plays now is the
first thing seen. The rainbow of the mark means one thing, "playing now": it travels round the disc's rim and runs
along the progress bar, and rests white when paused. Other colour is kept for meaning: the state of the player and the
connection, and removing.

The cards carry no backdrop blur. The only thing behind a card is the field, which is blurred already; blurring it
again under every card would cost a phone its smooth scrolling for nothing seen. The bars and the sheets, which content
passes under, do blur. The field's picture is drawn at a tenth of the window and scaled up, since blurring a small
picture costs far less than a large one, and it changes only when the track does. Everything that moves all the time
(the disc, its rim, the glow's slow breathing) changes only position, size and opacity, which a browser animates
without drawing anything again; the menu's motion switch and the system's own setting stop all of it, and the system's
setting for less transparency turns the glass solid.

## A type scale whose lines centre the letters

A browser rounds a face's ascent and descent to whole pixels and splits the room left in a line into whole pixels too,
the odd one going under the letters. At 13 px Pretendard (12 above the baseline, 3 below) on a line of 1.45 (18.85
px), every word stood 0.9 px above the middle of its key, and so above the icon beside it, which the key centred
exactly. Each size of the panel's type scale has a line height that leaves an even room (11/15, 12/18, 13/19, 15/22,
20/28, 24/31, measured for every size at one and two device pixels per pixel), so a key, a label or a row centres the
letters themselves; and an icon is as tall as a line of its words, its drawing in the middle, so it stands on their
first line whether a row centres its items or lines them up at their tops. Trimming a line to the capitals (CSS
`text-box`) does the same, but only on an element that holds the words, and not in Firefox. The layout instrument
holds icons to the centre of their words, and a row's controls to one height and one centre, to half a pixel.

## Live messages made once, not compressed per connection

A thousand-track queue is about 350 KB of JSON. With the WebSocket's per-message compression, every change was
compressed again for every panel (about 3 ms of a processor each) and every connection kept a compressor (about a
quarter of a MiB): on two cores, 200 panels at three changes a second used the machine up and the slowest panels were
cut off. So the queue's messages are combined (at most four a second) and each message is compressed once, as gzip
that the browser unpacks itself (`DecompressionStream`), and sent as the same bytes to every panel; a client that
cannot unpack gzip gets the JSON as text.

The queue went whole with every change all the same, which kept the panel simple and always right, but the bytes grew
with the queue and the crowd: 42 KB of gzip per panel per change with a thousand tracks (a thousand panels at three
changes a second: 125 MB a second), 415 KB with ten thousand (two hundred panels: 247 MB a second and half of two
cores). Now a panel gets the queue whole in its state and then only what changed: a patch from the version it holds
to the new one, worked out from the two queues (so a burst of changes, and a title found meanwhile, are one patch),
the items that keep their order being the longest run of them in the same order in both (a move to the front is one
move). Applying patches in order is the panel's work, and a patch from another version than the one it holds is a gap
it closes by asking for the whole state again; jukecord itself sends the whole queue to a panel holding another version,
and for a shuffle or a clear, which touch most of the queue. A client that does not ask for patches (a script, an
overlay, a panel from before them) gets the whole queue with every change, as it always did.

## Rates per login and address, and shedding by the event loop's delay

One script, or a crowd pressing skip, could make jukecord do more than one process can: each skip starts yt-dlp and
ffmpeg, and each change goes out to every panel. Changes are held to a rate per login and per address, so one source
cannot crowd out the others, and the host itself (its own command line, its browsers) is not held to it. A token the
host makes for something else (a dashboard, an overlay, a friend's script) is: it runs where the host cannot watch it,
and one leaked or looping held to nothing could take every place there is. When jukecord is behind anyway,
the measure is the event loop's delay rather than the processor's use: a busy processor is fine while the loop keeps
up, and the loop's delay is what the voice of every server and every panel feel. Work that can be asked for again in
a moment (audio, changes) is then turned away at once with 503, which costs almost nothing, instead of being queued
behind work nobody can see.

## Metrics in Prometheus's format, without a library

The format is small, and `prom-client` would have meant a second registry beside the one the store, the bus and the
cache report into. Names follow Prometheus's rules, checked when a family is declared: a counter ends in `_total` and
nothing else does, no label comes twice, and no label is one a scrape adds itself (a `job` label arrived as
`exported_job`, so the media programs' runs are labelled by `task`). 0.3's names stay; the one renamed keeps its old
name beside the new until 0.5. A gauge has no series until it is set, so a jukecord without a bot reports no gateway
latency of 0.

## /metrics for the scraper beside jukecord, or one with the token

The figures need no login, so by default only a scraper on jukecord's own machine or network reads them: a request
through a proxy, or from a public address, gets the 404 of an unknown path, which tells the internet nothing. A
Prometheus elsewhere shows a token, compared by its digest in constant time. A wrong token is told so (401), since
whoever sent one meant to be let in and is better off knowing why they were not.

## Readiness by parts

`/readyz` names each part and its state, so a probe and a person see which part is down. The database, the bus and
the shared cache decide it, and for an edge its core: without them nothing can be served. Discord and the media
programs are reported without deciding it, as in 0.3: the panel still serves without them and says what is wrong,
where a pod taken out of its Service would show nothing at all. An answer is kept for a second, so a storm of probes
costs one check a second.

## Covers through jukecord

A track's picture is fetched by jukecord, once, and the panel shows it from jukecord's own address. Before, every
browser fetched each picture from the site it is on: every listener's address went to the image hosts, the content
security policy had to allow pictures from anywhere, and a picture from another origin cannot be drawn into a canvas
that is then read back, which Wrapped's "Save as picture" does. Fetching through jukecord costs one request per track,
under the same rule as every other fetch (the name resolved by jukecord, public addresses only, the connection made to
the address checked, a redirect checked again) and with limits of its own (2 MiB, ten seconds, a few at once, picture
formats told by their own bytes, never SVG, which can carry script). The pictures live in the media cache beside the
audio and count towards its limit, each by its own last use: the history and Wrapped show covers of tracks whose audio
went long ago. A search's results show their pictures the same way before anything is added, each kept under the key
of the track it becomes, so the content security policy allows pictures from jukecord and from Discord's own address
(people's avatars, the servers' icons) only. Discord's cards keep the site's address: Discord fetches pictures itself,
through its own proxy, and cannot reach jukecord.

## What counts as a play

A play goes into the history, which Recently played, the statistics, Wrapped and autoplay's past plays are counted
from, once it has played 30 seconds, or half of a track shorter than a minute (so a short one played to its end always
counts). It counted from one second, so a skip after two was a play, and a track skipped again and again filled the
lists. How far it played is its place in the track, which a restart keeps: a track brought back after one and played
on is the same play, written once when it ends. jukecord's stop hands the play to the next start (it no longer moves
on to the next track meanwhile), which wrote it twice before: once as the stop went on, once at the end of the rest.

## The song of the year

Wrapped's song of the year is the track played on the most days, then the most times. The most played track already
leads the top five; a track played fifty times in one night would lead by plays, while the one that came back week
after week is the one people mean. Wrapped is counted from the history, which keeps a server's newest 10,000 plays, so
for a busier server a year may start later than its first day; the page, the card and the command say from when.

## Reads per person, changes per login and address

Many people often share one address (a household, an office, Docker's bridge, a proxy not told about): counted by it,
fifteen panels opening at once there had a third of their reads refused. So a logged-in read counts against the
person behind it alone, all their logins and tokens together, and a read without a login against its address.
Changes keep both, the login's and the address's: they cost more, and a refusal after a lookup (a search that found
nothing) keeps its share of the address spent, so several tokens behind one address do not take the address's brake
away.

## Resting pauses, and only people play on

A server nobody hears anywhere (the bot out of voice, no browser playing along) went on fetching tracks and counting
plays for nobody. After two minutes of that its player pauses with a notice saying why. It does not play on by itself
when someone comes back (the bot joining voice, a browser pressing Listen here): sound starting by itself surprises
people, the reason a restart comes back paused too, and pressing play is one step. A bot that stays in voice sounds in
the channel, which counts as heard.

## Coming back to voice where people are

After a restart the bot goes back to the voice channel it was in only when people are in it at that moment. Going
back later, when someone happens to enter the channel hours after a reboot, would be the bot turning up by surprise;
so a kept channel with nobody in it is forgotten. A server that asked the bot to stay in voice (its stay setting) is
the exception: there the bot goes back with nobody in the channel, since it would have stayed had jukecord not
restarted.

## Alerts once an hour, in a channel the server chooses

Trouble used to be in the log alone, which the people of a Discord server do not read. Each server chooses a channel
(or none, the default), and jukecord says there what happened, with the figures and nothing more: each kind at most
once an hour per server, and a state that lasts (YouTube's check for bots) once as it starts and once as it ends, so a
bad day is a few lines, not one per failed fetch. A webhook was the other choice; a channel the bot posts in needs no
secret to keep, and the bot is there already.

## Lyrics from LRCLIB

LRCLIB is free, needs no key, keeps timed lyrics (LRC) beside the plain ones, and asks only that a client says what it
is and goes gently. The other sources either need an account and a key per installation, or answer with plain words
only, or scrape pages. jukecord asks for the track playing only when someone opens its lyrics (never ahead, never for a
track nobody plays), once per track: what LRCLIB found is kept in the database for good, and that it found nothing for
a week, after which it is asked again (LRCLIB fills in songs it lacked). It sends the song's title, artist, album and
length: what YouTube says the recording is when it says (yt-dlp's `track`, `artist` and `album`), else what the title
and the channel give with the usual decorations taken off. LRCLIB matches the length within two seconds, which keeps a
guess from finding another song's words. Requests go one at a time, a third of a second apart, and a 429 or 503 holds
them all for as long as it says; they leave through the same address guard as yt-dlp's (a CONNECT tunnel, TLS inside
it to LRCLIB itself), so jukecord reaches only public addresses whoever asks. `JUKECORD_LYRICS=off` turns all of it
off. The panel and the API are given the lines with their times; a person who may change the music can seek to one.

## Listening links for guests

Listening along without Discord was what a host link gave, with every right. A listening link gives the least that
listening needs: one server, the player, the queue and the lyrics, the audio of what plays or is queued there, for 1, 7
or 30 days. A guest is a login of its own kind, with its own table of sessions (in the sessions table a login without
a user is the host's, so a guest there would have been one row's mistake from every right), and the server answers a
guest's request for any other operation with a refusal before anything else looks at it: an allow-list, not a list of
what is forbidden, so a new operation is closed to guests until it is opened. The code is 32 random bytes kept as a
hash; it travels after a `#` in the link, which browsers never send to a server, so it never lands in a server's or a
reverse proxy's log, and the panel's page sends it to jukecord in a request of its own (from the panel's own pages
only). A link takes 25 browsers at most, a server keeps 50 links at most, and failed codes count against an address as
failed logins do. Revoking deletes the link and its guests' sessions, and their live connections end at once. A link
is often posted where anyone finds it, so a guest is told nothing of the server's people but their names: who added a
track by name, with `addedBy` as "someone" in place of the Discord ID, and of who listens in browsers only how many,
with no names, IDs or pictures; the voice channel is said to be there, not named.

## Friends let in by the host

In browser-only mode every friend needed the host's own link. A login link can now be made for a friend who may only
look and listen, or also change the music: a session of kind `friend` with that scope, never Manage Server, never
tokens, and held to the rates and the caps on live connections as anyone but the host is. It is the host's way in, so
it reaches every server the host has, and what a friend adds counts as the host's.

## A light that follows the music, read without touching the sound

The light needs the music's low end, which only WebAudio can measure. Routing the panel's audio element through an
AudioContext (createMediaElementSource) would make the sound itself depend on WebAudio: on a phone that suspends audio
contexts in the background, listening on a locked screen would stop. So the analyser reads a copy of the element's
stream (captureStream), and the sound plays as it always did. Browsers without it (Safari, and Firefox, whose
mozCaptureStream silences the element it copies) keep the glow's slow breathing. Only opacity changes, 20 times a second
at most, on a timer, and only when the change shows: the glow seems to swell because a wider layer of it fades in on the
loudest beats. Measured in Chromium on a GPU (ten seconds of listening, a bass line playing), a first version that
changed opacity and scale at every animation frame took the main thread 1.5 to 1.9 s, against 0.2 s for the panel
without it: asking for every frame made the browser run its style and layer passes 60 times a second whether or not
anything had changed, and each change of scale made it sort its layers anew. This one took 0.54 s in the same
conditions, with about 18 style passes a second (8 without it, 64 for the first version) and the same frames, paints and
layouts as without it; on a busy machine its time stays within the spread of the panel's own. Nothing runs, the audio
context suspended, while the tab is hidden, the music is paused or not heard here, or motion is off: at rest the panel
does exactly what it did before (paused: no frames, style passes, layouts or paints, as without it).

A sound for the voice channel (see below) has a browser hand its audio element to WebAudio, and an element can be handed
over only once. From then on the light reads the music there, in the page's one AudioContext, with the sound on it and
before the browser's own volume (as the copy of the stream was); the copy is stopped, and the context stays awake for
the music while the light rests. One context for both, not one each: every running context is a stream of its own to the
sound hardware, and a phone's battery pays for each. A browser without captureStream gets the light this way too, once a
sound is on.

## Safari gets its own container, and is moved with care

A browser that listens follows the server's clock, and Safari did not: measured on macOS 15 and 26 by recording what the
computer played (a track whose pitch tells the place), 0.7.3 was heard 3 to 5.7 s away from the server, and the sound
broke off every two seconds. There were three reasons, and an answer to each.

- **Ogg has no table of places.** Safari guesses one from the bitrate: it read 74 s for a file of 60, and after a seek
  played seconds away from the place its own clock gave. CAF, Apple's container, carries such a table, Safari plays Opus
  from it, and the sound lands within a tenth of a second. An MP3 would too, at half again the size and after a second
  encoding. FFmpeg's newer versions refuse to write Opus into CAF, so `src/media/caf.ts` does it: the packets are copied
  as they are, in 20 ms for a track of four minutes.
- **A seek takes 0.4 s to sound.** That is more than the 0.3 s a browser may be off, so the panel sought again at every
  look. It now puts the element that far ahead, and times each start for the next.
- **WebAudio keeps what it was given.** Once a sound is on, what Safari is heard playing after a seek or a pause is up to
  3 s old, while the element's clock reads as if it were in place. Loaded again, put at its place before it plays, and
  played from there, it is in time; so there the element is moved only like that, and its clock is compared with itself.
  On a busy Mac WebAudio's sound also breaks off for moments, and what is heard falls behind by each (0.7 s in half a
  minute on a CI machine), which WebAudio's own clock shows: that is watched too.

In the same recording it is now within about 0.3 s of the server, mostly 0.15 s, through seeks, pauses, sounds put on and taken
off, and track changes. Chrome and Firefox play the Ogg file as before, with no seek more than they had.

## The panel as an app

A web app manifest with icons drawn from the mark, and a service worker that keeps only the panel's own files: never
the API, the audio or the logins. It asks jukecord first for each file and uses its copy only when jukecord cannot be
reached, so a new version shows at once as it did without a worker (the panel's "updated: reload" message stays the way
to take it), and an installed panel opened while jukecord is away says so instead of showing the browser's error. The
manifest's share target sends what another app shares to a page of the panel, which adds it on a press of a key: a
page any site can send a browser to must not change the queue by itself.

## The voice channel's sound: ffmpeg only while it is not plain

The cached file goes to Discord as it is: that costs no processor and loses nothing (see Ogg Opus through to
Discord). A volume other than 100 % or a sound (more bass, clearer voices, brighter, night mode) changes the sound
itself, which has to be decoded, filtered and encoded again. ffmpeg does that, for that server's voice stream only and
only while its sound is not plain, from the place the track is: the process a seek already starts, with the sound's
filters added. @discordjs/voice can change a volume itself, but only of sound it decodes and encodes again in the
process, with an Opus encoder there (a native module, or a slower WebAssembly one), which the image does without.

In the image on two processor cores, a stream with a sound took 16 to 23 ms of processor per second of sound when
encoded as fast as it goes, and 1.9 to 2.9 % of one core read at the voice channel's pace (the most with the limiter
above 100 %); a stream from the middle of a track, which a seek has always started, 14.6 ms and 1.7 %; a plain one,
none (`node tests/perf/sound.ts <folder>`). Opus encoded a second time at 128 kbit/s is not heard.

A change starts the voice stream again where the player's clock is, with the seek's short fade in: the new stream's
first sound is ready about 20 ms after it starts in the image (0.2 s with an older FFmpeg on a busy machine). Changes
closer together than 0.4 s (a volume moved step by step) are one, the last. Changing the filters of the ffmpeg
already running would be heard only after the seconds of sound already encoded and waiting in the pipe.

The sounds are a gain and the Audio EQ Cookbook's shelves and peak, which ffmpeg's `lowshelf`, `highshelf` and
`equalizer` and the browsers' `BiquadFilterNode` compute with the same formulas, so a browser listening along hears
the curve the voice channel hears (ffmpeg's is checked against the formulas, within 0.15 dB at seven frequencies, in
`tests/integration/sound.test.ts`). A compressor for the night sound was left out: ffmpeg's and the browsers'
compressors work differently, so the two would not sound the same, and the cached tracks' loudness range is held to
11 LU already. A sound that lifts a band lowers everything first, by the lift less 1 dB, so what it plays stays under
0 dB (the cached peaks are under -1 dB); above 100 % the voice channel's volume passes a limiter at -1 dB. A browser
hands its audio to WebAudio only once a sound is on, and keeps it there (an element can be handed over once); its own
volume then comes after the sound, as the voice channel's volume does.

## Search shows what it found, in the add card

Adding the first result of a search blindly was the usual way a wrong song started. Words now show YouTube's results
under the field a moment after typing stops, and Discord's suggestions under `/play` and `/add` show the same. A search
is one flat listing by yt-dlp (titles, channels, lengths and pictures in one request, about a second and a half), in the
resolver's lookup slots and at a rate of its own; it is kept for half an hour by its words and shared while it runs, and
one nobody waits for any more (the next key was typed) is stopped, so typing does not use up the slots. A result picked
is added from what the search learned, with nothing fetched until it plays. The list is part of the add card rather
than a layer over the page, as the panel's other parts are: under the field, in the card above the queue, and the
field stays where the eyes are. In two columns, where the page does not scroll, the list shares its column with the
queue while five results and three of the queue's rows both fit; on a shorter window it stands in the queue's place
until it closes (a line saying nothing was found takes only what it needs). It is an ARIA combobox and listbox, so the
keyboard and screen readers move through it from the field.

## Autoplay from the server's own plays

When the queue runs out, a recommender service would know what plays and when; jukecord already knows what each server
played and liked. "Past plays" draws a track from its history, more often the ones played more and liked by more people,
none of the last thirty plays, so it sounds like that server and asks nobody; a server whose every track is among those
plays (a new one) gets one of the older half of them, so its music goes on too. "Related to the last track" asks YouTube
(through yt-dlp, which the tracks come through anyway) for its mix of the track playing, for a server that wants
something new, and falls back to the history. One track is queued when the last one starts, so it is fetched in time;
its row says Autoplay, people's tracks added at the end go before it, and statistics and Wrapped leave it out of whose
picks played most. It is nobody's turn when people take turns (its tracks stay after people's), and the limit of tracks
per person does not count it. A Stop ends it until a track starts again: the music does not start by itself after
someone stopped it, and a stop asked for after this track is a Stop too. It picks only while the music goes on: a player
paused by a person, or resting with nobody listening, gets its pick when it plays again.

## Likes belong to a login, and show only what a server shows

A like is a person's, so it needs no DJ role, and the list is theirs in every server they open, as a library is. A track
may be liked only where it plays, waits, played or is saved in a playlist of the server: likes are listed with their
titles, and a like by track number alone would let anyone read what other servers played. A login keeps up to a
thousand. A friend the host let in likes as the host, as what it adds counts as the host's; a guest of a listening link
has no likes.

## Links of other services are found on YouTube

Deezer, Spotify and Apple Music do not let a self-hosted program play their audio, and yt-dlp cannot either; their
links still say exactly which songs are meant. jukecord reads the link (Deezer's public API, Spotify's Web API with the
host's own app or a track's public page, an Apple Music track's public page) for each track's title, artists and
length, and searches YouTube for it, keeping the recording within a few seconds of the length (a different length is
usually a live take or a video with a long intro), an official audio upload first, and nothing that names another
version (live, cover, remix) the track does not. A link gives at most a hundred tracks, searched three at a time in
turns shared with imported playlists, apart from the lookups people wait for; the first one plays while the rest are
found.

## A playlist file describes, the site says

A jukecord playlist file, and an M3U's `#EXTINF` lines, say each track's title, uploader, picture and length, so a file
of two thousand tracks (the most a playlist holds, saved or imported) is imported with no lookup. What a file says of an
address jukecord does not know yet stays with the importing server's playlist: it is not that address's own track, which
every server's adds of the address are answered from. A file made that track before, so whoever added the address
afterwards, in any server, got the file's words and picture for good, and a length made up let a longer track past the
limit. The address's own track is made by a lookup on its site: when someone adds the address, or when the described
entry is got ready to play, which then plays as the track the site says it is, its real length held to the limit of
tracks.

## jukecord's own requests follow yt-dlp's address rule

Reading a Deezer answer, a Spotify or Apple Music page, or a file attached to `/playlist import` is jukecord fetching
an address someone gave. Those requests resolve the name themselves, refuse it when any of its addresses is on a
private network, connect to the very address checked, and check each redirect again, as the proxy in front of yt-dlp
does; each has a time and a size limit. `JUKECORD_ALLOW_PRIVATE_ADDRESSES` turns the rule off for them as for yt-dlp.
