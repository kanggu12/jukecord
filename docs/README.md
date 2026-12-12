# Using jukecord

For people who use a running jukecord: the panel, logging in and who may do what, each server's settings, the slash
commands, the `jukecord` command and every setting. [Installing](INSTALL.md) gets it running.

jukecord keeps one queue per Discord server and plays it in that server's voice channel. Anyone who presses **Listen
here** hears it in their browser too, at the same place in the track. The panel, the slash commands, the `jukecord`
command and the [HTTP API](API.md) all do the same things.

## The panel

On the machine running jukecord, `./jukecord open` makes a login link and opens it. Everyone else opens the panel's
address, whose login page offers the ways the host set up: Discord, the host's own sign-in (SSO), a directory account
with a name and a password, or a login link from the host ([who may do what](#who-may-do-what)).

### Playing

- **⋯** in the player's head lists what else there is for the track playing. **Stop after this track**: the player
  stops for everyone when the track ends, and the queue stays; the player says so under the track, with **Keep
  playing** beside it. **Remove this track** skips it without counting it as played. **Open the source** opens the
  track's page where it plays from, as each queued and played track's **⋯** does (on a touch screen a track's title is
  its row's words, not a link).
- **Lyrics** in the player's head shows the track's words from LRCLIB. If you may change the music, choose a line to
  play from there. When LRCLIB has none, a short message says so.
- **Listen here**, at the bottom, plays the music in this browser in step with the voice channel, at this browser's
  own volume. The media keys and the lock screen control it. Whoever has no keys to change the music (a guest, a login
  that may only look) has it in the player instead while a track plays, until this browser listens.
- **The sleep timer**, beside **Listen here**, stops this browser alone after 15, 30 or 60 minutes or at the end of the
  track, fading out.

### The queue

- Drag a track by its handle to move it. In a narrow window, each track's keys and moves are under its **⋯**, and the
  queue's tools are behind the key beside **Shuffle**.
- The list shows a hundred tracks at a time; its search covers the whole queue.
- **Autoplay** (**∞**, beside the queue's title) chooses what plays when the queue runs out:

| Mode                      | Plays                                                                                    |
| :------------------------ | :--------------------------------------------------------------------------------------- |
| Off                       | nothing                                                                                  |
| Past plays                | a track played here before, none of the last 30 played; more plays and likes, more often |
| Related to the last track | a track from YouTube's mix of it, or from past plays when there is no mix                |

Autoplay queues one track when the last one starts ("added by Autoplay"). A track you add at the end goes before it,
**Stop** ends autoplay until a track starts again, and autoplay waits while a repeat is on. A server whose every track
is among its last 30 plays gets one of the tracks it heard longest ago.

### Adding tracks

Paste an address into **Add** (a video, a playlist, a SoundCloud page, a Deezer, Spotify or Apple Music link) or type
search words. A link pasted anywhere on the page, or dropped on it, is added too.

- **Add** puts it at the end, **Play next** after the track playing, **Play now** plays it at once. In the search
  results, the arrows choose and <kbd>Enter</kbd> adds; with <kbd>Shift</kbd> it plays next, with <kbd>Ctrl</kbd> now.
  On a phone each result has its add key, and a tap on a result chooses it for **Play next** and **Play now**.
- A Deezer track, album or playlist, a Spotify track or an Apple Music track is read for its titles, artists and
  lengths, and each track is found on YouTube: a recording within a few seconds of its length, an official audio
  upload first. A link brings at most 100 tracks; the first plays while the rest are found. Spotify albums and
  playlists need the host's Spotify app ([settings](#settings)).

### Likes, playlists and statistics

- **Liked**, beside **Recently played**: likes are each login's own, in every server it opens. **Add all** queues them.
- **Saved playlists** (**Playlists**) export as a text file of addresses, an M3U, or jukecord's own file, which keeps
  titles, lengths and pictures. **Import** takes any of those, or a pasted list: a line that is not an address is
  searched on YouTube, up to a hundred lines. What a file says of a track jukecord does not know yet stays with that
  playlist, and the track is looked up on its site when it plays (its real length held to the longest track). A
  playlist holds at most 2000 tracks: a longer queue is not saved, and an import keeps a file's first 2000 and says so.
- **Statistics** (top bar) cover 7, 30 or 90 days or a year, and each chart has a table view.
- A play counts, in **Recently played**, the statistics, Wrapped and autoplay's past plays, once it has played 30
  seconds, or half of a track shorter than a minute: a skip in the first seconds is no listen. A track brought back
  after a restart and played on is one play, counted once.
- **Wrapped**, a key on the statistics, is the server's year in music, a month, or the last 12 months; its song of
  the year is the track played on the most days. **Save as picture** makes a story (1080 by 1920) or square (1080 by
  1080) PNG, which **Share** hands on from a phone. The address names the time: `/stats/wrapped?period=2026-03`.

### The rest of the page

- **Invite** (in the voice card and the menu) makes a listening link for guests and, for the host, a login link for
  a friend, each with a QR code ([friends and guests](#friends-and-guests)). Without a public address, a link made in
  a browser on jukecord's own computer opens on that computer only: the dialog says so, with no QR code, and the host
  sets the address under **Settings** › **Server and network** › **Public address**.
- **The menu** (your name, top right) has the theme, language, motion, API tokens and keyboard shortcuts, and for people
  who can manage the server, its settings, under its name. The host's menu also has **Logins**: every panel login that
  has not ended, the most recently seen first, each with **End**, which logs that browser out at once (a member at the
  admin level sees **Logins** too). A member's name says how they logged in: **SSO login** or **Directory account**.
- **Log** (the host only) is jukecord's log, filtered by level and part.
- **Settings** (the host itself only) is every setting of jukecord ([the settings page](#the-settings-page)): a page
  of the bar on a wide window, of the menu's pages on a narrow one.
- **As an app**: where the browser offers it (Chrome's or Edge's install button, Safari's **Add to Home Screen** on an
  iPhone or iPad and **File > Add to Dock** on a Mac), the panel installs and opens in its own window, also when
  jukecord cannot be reached, saying so. On Android it is then among the apps a video can be shared to, and the shared
  address opens a page that queues it.

Keyboard: <kbd>Space</kbd> play or pause, <kbd>←</kbd> <kbd>→</kbd> 10 seconds back or forward, <kbd>N</kbd> next
track, <kbd>Alt</kbd> <kbd>↑</kbd> <kbd>↓</kbd> move the queue row in focus, <kbd>/</kbd> add a track (then
<kbd>Enter</kbd> adds it, <kbd>Shift</kbd> <kbd>Enter</kbd> plays it next, <kbd>Ctrl</kbd> <kbd>Enter</kbd> now),
<kbd>?</kbd> the list of shortcuts. On a Mac, <kbd>Option</kbd> and <kbd>Cmd</kbd> stand for <kbd>Alt</kbd> and
<kbd>Ctrl</kbd>.

## Who may do what

- **The host** may do everything: the machine jukecord runs on, its `jukecord` command and the login links it makes.
- **Anyone who logs in with Discord** opens the servers they share with the bot.
- **Members** log in through the host's identity provider (SSO) or directory, at the level their groups give
  ([below](#members)).
- **A DJ role**, when a server sets one, lets only its members and the people who can manage the server change the
  music; everyone else looks and listens. A DJ role deleted in Discord counts as none.
- **Friends and guests** come in with links, without Discord ([below](#friends-and-guests)).

### Members

A host can let people log in through the host's own identity provider (OpenID Connect: Keycloak, Authentik, Entra ID,
Okta, Google) or with an account of the host's directory (LDAP, Active Directory)
([setting it up](INSTALL.md#logging-in-through-your-own-accounts)). Their groups give them a level at each login:

| Level   | May                                                                                                                                 |
| :------ | :---------------------------------------------------------------------------------------------------------------------------------- |
| admin   | what the host may in every server and its settings, the log, backups, the self-check, and every login and API token, to see and end |
| control | change the music in every server, never settings or tokens                                                                          |
| read    | look and listen                                                                                                                     |

- Login links and jukecord's own **Settings** stay the host's: a member at the admin level makes no login link and does
  not see the settings page.
- Someone in none of the host's groups is refused, and the login page says to ask the host.
- What a member adds, likes and saves shows their name.
- A member's login lasts eight hours; the host (and a member at the admin level) can end any login sooner, under the
  menu's **Logins**. A level changes at the person's next login.
- Members make no API tokens.
- A login through SSO whose provider names the person's Discord account becomes that Discord user, with their roles in
  each server and the level where it gives more, once the person has proved it at Discord a first time. Until then, and
  without Discord login, they come in as a member.
- Logging out of jukecord logs out of the host's sign-in too, when it offers that.

### Voting to skip

Where a server has a DJ role and **Vote to skip** on, **Skip** from anyone else is a vote:

- The track goes when half of the listeners have voted, rounded up, at least one.
- The listeners are the people in the bot's voice channel and the browsers listening along: the host counts once,
  each friend's browser once, and guests not at all.
- Only listeners vote. A vote counts while its person listens, and the votes end with the track.
- With **Vote to skip** off, Skip needs the role. With no DJ role there is nothing to vote on: the menu shows the
  switch off until a role is chosen.

### Friends and guests

A **friend** gets a login link from the host: **Invite**, or `jukecord link --scope read` or `--scope control`. It
works once, in one browser, within ten minutes. The friend may then look and listen (**View**) or also change the
music (**Control**) in every server here, never settings or tokens. What a friend adds and likes counts as the host's.

A **guest** gets a listening link from anyone who may change the music: **Invite**, `/share create` or
`jukecord share`.

- The link lets up to 25 browsers listen along to its one server for 1, 7 or 30 days. A guest sees the player, the
  queue and the lyrics, and changes nothing.
- It is shown once: jukecord keeps only its hash, and the code after the `#` never reaches a server's or a proxy's log.
- Each person sees and revokes their own links, and people who can manage the server all of the server's. Revoking a
  link ends its guests' connections at once.

## The server's settings

People who can manage the server, and the host, change these in the panel's menu, with a slash command or with the
`jukecord` command. Anyone may look with `jukecord settings`.

| Setting           | Default  | What it does                                                  | Change it with                                |
| :---------------- | :------: | :------------------------------------------------------------ | :-------------------------------------------- |
| DJ role           |   none   | who may change the music ([above](#who-may-do-what))          | `/dj set`, `jukecord dj <role ID>`            |
| Vote to skip      |    on    | with a DJ role, Skip from others is a [vote](#voting-to-skip) | `/voteskip`, `jukecord voteskip on`           |
| Take turns        |   off    | people's tracks go in turns                                   | `/turns set`, `jukecord turns on`             |
| Tracks per person | no limit | the most tracks one person may have in the queue              | `/limit`, `jukecord limit 5`                  |
| Stay in voice     |   off    | the bot stays in its voice channel when everyone has left     | `/stay`, `jukecord stay on`                   |
| Alerts channel    |   none   | where jukecord says something went wrong                      | `/alerts set`, `jukecord alerts <channel ID>` |

- **Take turns** puts a track added at the end after the last track of the first round in which its person has none
  yet; the track playing counts as its person's turn. **Take turns now** (the queue's tools, `/turns now`,
  `jukecord turns now`) does it once, with the setting on or off, and needs the DJ role where one is set.
- **Tracks per person**: what an add brings over the limit is left out, and the answer says how many. The host has no
  limit.
- Autoplay's tracks are nobody's: they count toward no limit and stay after people's turns.
- **The alerts channel** hears, at most once an hour for each kind and in the log too: YouTube refusing jukecord (its
  check for bots) and that ending, jukecord restarting itself, less than 1 GiB free for its data, a track leaving a
  looping queue, connections turned away at a cap, and a scheduled backup failing.

## The voice channel's sound

The voice card sets the voice channel's **volume**, 0 to 200 % (100 % is the track as it is), and its **sound**: more
bass, clearer voices, brighter, or night mode (less low end, gentler highs, 4 dB quieter). So do `/volume`,
`/sound`, `jukecord volume 80` and `jukecord sound night`, for whoever may change the music. A change is heard within a
moment, from the same place in the track. Browsers listening along apply the same sound, each at its own volume.

At 100 % with the original sound, the voice channel gets each cached track as it is. Otherwise jukecord decodes, filters
and encodes it again
([why, and what it costs](DECISIONS.md#the-voice-channels-sound-ffmpeg-only-while-it-is-not-plain)).

## Slash commands

| Command                                      | Does                                                                      |
| :------------------------------------------- | :------------------------------------------------------------------------ |
| `/play`                                      | play an address or search words now, skipping the current track           |
| `/add`                                       | add to the queue, at the end or next                                      |
| `/skip` `/pause` `/resume` `/stop`           | the player (`/resume` also starts the queue after a stop)                 |
| `/stop after-track:`                         | True: stop when this track ends; False: play on after it                  |
| `/drop`                                      | remove the track playing without adding it to the history                 |
| `/seek`                                      | go to a place: `83`, `1:23` or `1m23s`                                    |
| `/repeat`                                    | repeat off, this track, or the queue                                      |
| `/np`                                        | what is playing, with pause and skip buttons                              |
| `/queue`                                     | the queue, ten to a page                                                  |
| `/jump` `/remove` `/move`                    | a queued track by its number: play it now, remove it, move it             |
| `/shuffle` `/dedupe` `/clear`                | the whole queue                                                           |
| `/autoplay`                                  | when the queue runs out: off, past plays, related tracks                  |
| `/history`                                   | recently played                                                           |
| `/playlist save, load, list, rename, delete` | saved playlists; load puts one at the end or next                         |
| `/playlist export, import`                   | a saved playlist as a file, and a playlist from an attached file          |
| `/like`, `/likes show, add, remove`          | like the track playing; your likes: the list, all into the queue, one off |
| `/lyrics`                                    | the lyrics of the track playing, a page at a time                         |
| `/join` `/leave`                             | the voice channel: yours, or the one you name                             |
| `/volume` `/sound`                           | the voice channel's [volume and sound](#the-voice-channels-sound)         |
| `/listen`                                    | the panel's link, to listen in a browser                                  |
| `/share create, list, revoke`                | listening links for guests                                                |
| `/stats` `/wrapped`                          | listening figures; the year in music, a month or the last 12 months       |
| `/turns now`                                 | put the queue in turns, once                                              |
| `/dj` `/alerts` (show, set, clear)           | [the server's settings](#the-servers-settings), with Manage Server        |
| `/stay` `/voteskip` `/turns set` `/limit`    | the same                                                                  |
| `/version`                                   | the version                                                               |

In Discord:

- Commands and answers are in Korean for people whose Discord is in Korean, in English for everyone else.
- Lookups (`/queue`, `/history`, `/stats`, `/lyrics`, `/likes show`, `/version` and the like), `/share` and `/like`
  answer you alone.
- While you type in `/play` or `/add`, Discord suggests what YouTube finds; a suggestion adds exactly that track.
- Playing something while the bot is in no voice channel makes it join yours.
- The bot leaves a channel nobody is in after five minutes (`JUKECORD_VOICE_IDLE`) unless **Stay in voice** is on;
  browsers play on.
- A server nobody hears for two minutes (`JUKECORD_REST_AFTER`), with the bot in no voice channel and no browser
  along, pauses and says so, instead of fetching tracks and counting plays for nobody.
- After a restart (an update, a crash), the bot goes back to its voice channel when people are there, or in any case
  with **Stay in voice** on, and posts the now-playing card there, paused.
- The newest now-playing card in a server (from `/np`, `/pause` and the like, or its keys) is kept current, with the
  votes to skip, at most once every five seconds.

## The jukecord command

On the machine running jukecord, `./jukecord <command>` runs it inside the container. Anywhere else, run it from a
checkout with the panel's address and an API token (**API tokens** in the panel's menu, or `jukecord token create`):

```bash
export JUKECORD_URL=https://music.example.com JUKECORD_TOKEN=jkc_...
npm ci --omit=dev
node src/cli/main.ts np
```

`jukecord --help` lists every command, and `jukecord help <command>` (or `<command> --help`) shows one. Through the
front door, `./jukecord help <command>` asks the running jukecord. A few:

```bash
./jukecord add never gonna give you up --next
./jukecord queue
./jukecord jump 3
./jukecord stats --days 7
./jukecord token create phone --scope control
./jukecord wrapped --month 2026-03
./jukecord lyrics --synced
./jukecord stop --after-track
./jukecord share --days 30
./jukecord search never gonna give you up
./jukecord autoplay history
./jukecord playlist export "Friday night" --format m3u > friday.m3u
./jukecord playlist import "Friday again" friday.m3u
```

With more than one server, `--guild <server ID>` or `JUKECORD_GUILD` says which. `--json` prints the API's answer as
it is, and a failure as `{"error":{"code","message"}}` on stderr.

| Exit code | Means                                                                                                     |
| --------: | :-------------------------------------------------------------------------------------------------------- |
|         0 | done                                                                                                      |
|         1 | refused; the message says why                                                                             |
|         2 | a typing mistake                                                                                          |
|         3 | jukecord did not answer                                                                                   |
|         4 | jukecord said to try again later (a rate limit, a busy moment, a site or the network that did not answer) |

`jukecord db` works on the database itself, from where it runs, so it also works while jukecord is stopped
([the database](INSTALL.md#the-database)); `jukecord auth` says how people may log in here, and checks the settings of
the host's own sign-in and directory without logging anyone in
([your own accounts](INSTALL.md#logging-in-through-your-own-accounts)):

```bash
./jukecord db status
./jukecord db copy sqlite:/data/jukecord.db
./jukecord auth methods
./jukecord auth test-discord
./jukecord auth test-oidc
./jukecord auth test-ldap mina
```

`db status` describes the database jukecord uses: its kind, version, schema, size and rows; `db copy` copies every row
of that file into it. `auth test-discord` tries the Discord login's application (its ID and secret, nobody logged
in), and `auth test-ldap mina` also looks a person up: their groups and level, without their password.

`jukecord session list` shows every panel login that has not ended, `jukecord session end <login ID>` logs one out and
`jukecord session end --all` every one (`DELETE /api/v1/sessions`, which keeps the login of a browser that asks);
`jukecord settings list` and the commands after it show and change jukecord's own settings
([the command](#the-command)).

## Health and metrics

For a monitoring system, without a login: `/healthz` answers while jukecord runs, `/readyz` says part by part
whether it can serve (the database, the bus and cache, Discord, ffmpeg and yt-dlp), and `/metrics` has its figures
for Prometheus, for a scraper on jukecord's own network or one that shows the metrics token
([monitoring](INSTALL.md#monitoring), [the answers](API.md#health-and-metrics)).

## Settings

Every setting has a default, so each one is optional. A value set as an environment variable (with Docker Compose, a
line of `.env`) wins over a value saved from the panel, the command or the API, which wins over the default. jukecord
checks every setting when it starts and when one is saved, and lists every problem at once. `jukecord doctor` shows the
settings in effect, secrets only as set or not set. Installing explains
[where they are kept and how a restart comes back](INSTALL.md#settings-and-restarts), and the groups that take more
than a line: [the database](INSTALL.md#the-database),
[logins through your own accounts](INSTALL.md#logging-in-through-your-own-accounts),
[certificate authorities](INSTALL.md#your-own-certificate-authorities),
[a split into services](INSTALL.md#split-into-services) and [monitoring](INSTALL.md#monitoring).

### The settings page

**Settings**, a page of the host itself (a login link from `jukecord open`, or the host's token), opens on a tile for
each area of jukecord's settings: Server and network, Discord, Logins, Database, Cache and bus, Certificate
authorities, Media and limits, Backups, and Logging and monitoring (in a split, Services first). A member at the admin
level does not see it.

- **Each tile** says what is in use in a sentence, with two or three facts, a lamp where the area has a state (the bot
  connected, the database in use, a change waiting for a restart), and one key that says what it does: **Set up the
  bot**, **Change the address**, **Move to another database** and so on. Where there is no bot yet, **Set up the bot**
  is the page's main key and its tile is marked as the next thing to set up (while a change waits for a restart,
  **Restart** is the main key).
- **Details** lists every setting of an area: its value in words and units, where it comes from (its default, saved
  here with what its default is, or the environment with the variable's name, locked), and whether a change applies at
  once or after a restart; a saved change that waits for one says so, with the value in use until then. A row opens the
  change of that setting alone, and **Back to every default** puts back every value saved in the area in one change.
  A value saved here under one the environment sets (it would come back once the environment no longer set it) is
  said too, with **Remove the saved value**. Settings that go back to their defaults only together (an identity
  provider's address and its client) are named when one is put back alone, with a key that puts them all back.
- **A change** happens in a sheet at the window's edge (rising from the bottom on a phone), in steps: a big choice
  first where there is one (how people open the panel, where the music plays, which way of logging in, where the cache
  is kept), then a few fields with what holds now filled in, the rest behind **More settings** and each saved value
  with a key back to its default. **Check** runs by itself: the rules jukecord holds each value to, and the real test
  where there is one (the shared cache's address, a way of logging in, the bot's token tried at Discord). A field the
  choice needs, left empty, is said at the field, and the step does not go on without it.
  Under it, what will happen: each change from what it was to what it becomes, in words and units, and whether it
  applies at once or after a restart. **Save** saves it all or none; a value jukecord refuses is said at its field,
  one no field holds as a failed check (with the key that puts back together what goes back only together), and a
  setting someone changed meanwhile is refused too, the page reading the new values. Enter in a field goes on to the
  next step. Leaving with changes not saved (the sheet's close key, Escape, Back, a page of the bar, the keyboard's
  reload) asks first whether to keep editing or discard them. What is typed and not saved stays in the tab: after the
  browser's own reload, a phone's pull to refresh, a tab closed and opened again, or Back out of the panel and Forward,
  the sheet opens where it stood with the values back in their fields, and says so. Secrets are never kept in the
  browser: their fields come back empty, to be typed again. A value someone changed meanwhile shows its new value.
- **The bot**: **Set up the bot** takes the bot's token, asks Discord whether it takes it (and which bot it is), gives
  the link that adds the bot to a server with the permissions it needs (View Channels, Connect and Speak), and restarts
  jukecord, waiting until the bot is connected. The token goes to Discord's own address only, and nothing is saved by
  the check. On the player, the voice channel's card offers the host the same **Set up the bot** while there is none.
- **Secrets** show as set or not set, never as their value, with **Set** (**Change** once set) and **Remove**.
- **Logins** has three ways, Discord, an identity provider (SSO through OpenID Connect) and a directory (LDAP, Active
  Directory), each tested before it is saved, logging nobody in. A test that finds a certificate signed by an authority
  jukecord does not trust offers a place for that authority's certificate, which the test trusts at once and the save
  keeps.
- **The restart**: while a saved change waits for a restart, a line under the title says how many do, with a key to
  each and **Restart**, and the last step of a change offers the restart too. jukecord stops as it does on SIGTERM and
  what runs it starts it again (Docker, Kubernetes, systemd or the program's launcher): the music
  comes back paused where it was, and the page waits for jukecord and comes back with it. Where nothing would start it again (jukecord run by
  hand in a terminal), the page says so and offers no restart.
- **The database**: its tile names the database in use, and **Move to another database** takes four steps in the
  sheet. **Kind**: SQLite, PostgreSQL, or MySQL and MariaDB (the kind in use marked). **Address**: the address and a
  server's password, each a field with its name, tested before going on; a database that already holds jukecord's
  data is emptied first only when asked, and one holding another program's tables is refused. **Copy**: every row,
  while jukecord plays on, with the copy's progress, which can be stopped and started again; closing the sheet leaves
  the copy going, and **Continue the move** comes back to it. **Switch**: jukecord stops, copies what changed since,
  saves the new address and starts again on it, the music pausing meanwhile; the old database stays as it was. Where
  nothing would start jukecord again (jukecord run by hand), the move is refused before it copies a row, as a
  restart is, since it ends in one: the tile and the sheet say so, and the sheet gives the move by hand, the whole
  `db copy` command as it is typed there with the database in use filled in, then `JUKECORD_DATABASE_URL` set to the
  new address and jukecord started again ([moving to another database](INSTALL.md#moving-to-another-database)).
- **Certificate authorities**: where the ones jukecord trusts besides the built-in ones come from (built in only, saved
  here, or the environment's file) and each certificate (whom it names, who signed it, until when). A PEM pasted or
  picked is checked (it holds certificates and no private key), kept as a file of the data folder (0600) and applied
  at the next restart; **Remove them** puts it away.
- **Services**, in a split only: the core and each edge, with its version, how long it has run and whether it is
  ready. What each service reads from its own environment (the addresses, the port, the secrets) is locked there, and
  shown with the value of the edge the page is served by.

A change of what the next start connects to is tried before it is saved, as the page's tests try it: a shared cache
that does not answer, or certificate authorities that would leave the database or a cache over TLS unverified, are
refused with the test's words, and nothing is saved (such a change kept jukecord from starting, with no page left to
mend it).

A saved value is kept in `settings.json` in the data folder (0600) when jukecord needs it before the database opens
(where it listens, the database's address, the shared cache, the certificate authorities) or when it is a secret:
secrets never go into the database, so a backup or a copy of the database never carries them. Every other saved
value is kept in the database.

### The command

`jukecord settings` with a word after it is the same page, for the host on the command line (`jukecord settings`
alone stays the server's own settings: [above](#the-servers-settings)). A name is the variable's, with or without
`JUKECORD_`, in any case:

```bash
./jukecord settings list
./jukecord settings get queue-max
./jukecord settings set queue-max 2000 log-level debug
./jukecord settings reset log-level
./jukecord settings test-database postgres://jukecord:...@db.example.internal/jukecord
./jukecord settings test-bot -
./jukecord settings ca
./jukecord settings move-database postgres://jukecord:...@db.example.internal/jukecord
./jukecord settings move-status
./jukecord restart
```

`settings list` shows every setting by group, its value and where it is from. `settings set` changes all the names it
is given or none, and `-` in place of a value reads that one from the standard input; `settings reset` takes several
names, which are put back together (`oidc-issuer oidc-client-id ...`), all but one that cannot be by itself (the
database's address, which moves), which it names with why, failing. `test-database` has `test-cache` and `test-bus`
beside it; `test-bot` asks Discord whether it takes a bot's token (`-` reads it from the standard input; none, the
token in use) and fails when Discord does not; `settings ca` shows the certificate authorities (`ca import <file>` and
`ca remove` change them), and
`move-status` is followed by `move-switch` or `move-cancel`. With Compose, `./jukecord restart` restarts the container
itself.

The tests (`test-database`, `test-cache`, `test-bus`, and `auth test-oidc` and `test-ldap`) take `--ca <file>`, more
authorities to trust for that test alone. `move-database` takes `--replace` to empty a target that holds data; it is the
one way to another database (`settings set database-url` is refused: a new address alone would leave the data behind).
The [API](API.md#the-hosts-settings) offers the same.

### Every setting

<!-- settings:start -->

| Variable                                                                |            Default             | Applies | What it sets                                                                                                                                                       |
| :---------------------------------------------------------------------- | :----------------------------: | :------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Server and network**                                                  |                                |         |                                                                                                                                                                    |
| `JUKECORD_HOST`                                                         |          `127.0.0.1`           | restart | The address the panel and the API listen on; 0.0.0.0 is every network                                                                                              |
| `JUKECORD_PORT`                                                         |             `8795`             | restart | The port the panel and the API listen on                                                                                                                           |
| `JUKECORD_PUBLISHED_PORT`                                               |            the port            | restart | The port links use to reach jukecord when there is no public address; Compose sets it to the one it publishes                                                      |
| `JUKECORD_PUBLIC_URL`                                                   |                                | restart | The address people open the panel at from other machines; logins and links use it                                                                                  |
| `JUKECORD_TRUST_PROXY`                                                  |            `false`             | restart | How many reverse proxies stand in front of jukecord, or their addresses: jukecord reads each browser’s own address from what they pass on                          |
| `JUKECORD_LIVE_MAX`                                                     |             `1000`             | at once | How many panels may be open at once; also ten for each login and twenty for each address                                                                           |
| `JUKECORD_DATA_DIR`                                                     |            `./data`            | restart | Where the database, the media cache, the logs, the backups and settings.json are                                                                                   |
| `JUKECORD_SUPERVISOR`                                                   |     found out at the start     | restart | What starts jukecord again when it restarts itself: docker, kubernetes, systemd, launcher or none                                                                  |
| **Discord**                                                             |                                |         |                                                                                                                                                                    |
| `JUKECORD_DISCORD_TOKEN`, `JUKECORD_DISCORD_TOKEN_FILE`                 |                                | restart | The Discord bot's token; without it jukecord plays in browsers only                                                                                                |
| `JUKECORD_VOICE_IDLE`                                                   |              `5m`              | at once | How long the bot stays alone in a voice channel before it leaves; turned off, it stays                                                                             |
| **Logins: Discord login**                                               |                                |         |                                                                                                                                                                    |
| `JUKECORD_DISCORD_CLIENT_ID`                                            |                                | restart | The Discord application's ID, for logging in with Discord                                                                                                          |
| `JUKECORD_DISCORD_CLIENT_SECRET`, `JUKECORD_DISCORD_CLIENT_SECRET_FILE` |                                | restart | The application's OAuth2 client secret, for logging in with Discord                                                                                                |
| **Logins: SSO (OIDC)**                                                  |                                |         |                                                                                                                                                                    |
| `JUKECORD_OIDC_ISSUER`                                                  |                                | restart | The identity provider's issuer address; SSO is on once it is set                                                                                                   |
| `JUKECORD_OIDC_CLIENT_ID`                                               |                                | restart | jukecord’s client ID at the provider                                                                                                                               |
| `JUKECORD_OIDC_CLIENT_SECRET`, `JUKECORD_OIDC_CLIENT_SECRET_FILE`       |                                | restart | The client's secret; none for a public client, which proves itself with PKCE                                                                                       |
| `JUKECORD_OIDC_SCOPES`                                                  |        `openid profile`        | restart | The scopes asked for; openid always, and first                                                                                                                     |
| `JUKECORD_OIDC_GROUPS_CLAIM`                                            |            `groups`            | restart | Where the groups or roles are among the claims: a name, or a path like realm_access.roles                                                                          |
| `JUKECORD_OIDC_ADMIN_GROUPS`                                            |                                | restart | Groups whose people may do what the host may; * is everyone the provider lets in                                                                                   |
| `JUKECORD_OIDC_CONTROL_GROUPS`                                          |                                | restart | Groups whose people change the music in every server                                                                                                               |
| `JUKECORD_OIDC_READ_GROUPS`                                             |                                | restart | Groups whose people look and listen                                                                                                                                |
| `JUKECORD_OIDC_LABEL`                                                   |        Log in with SSO         | restart | What the login page’s button for SSO says, in your own words (“Log in with Keycloak”)                                                                              |
| `JUKECORD_OIDC_DISCORD_CLAIM`                                           |                                | restart | A claim with a Discord user ID: a login that has one is that Discord user                                                                                          |
| **Logins: Directory (LDAP, Active Directory)**                          |                                |         |                                                                                                                                                                    |
| `JUKECORD_LDAP_URL`                                                     |                                | restart | The directory's address, ldap:// or ldaps://; setting it turns directory logins on                                                                                 |
| `JUKECORD_LDAP_STARTTLS`                                                |              `no`              | restart | Encrypts an ldap:// connection before anything is sent                                                                                                             |
| `JUKECORD_LDAP_CA_FILE`                                                 |  built-in and the host’s own   | restart | A PEM file of the authorities that signed the directory's certificate, used for it in place of every connection's                                                  |
| `JUKECORD_LDAP_BIND_DN`                                                 |      an anonymous search       | restart | The account that finds people: a DN, or name@domain for Active Directory                                                                                           |
| `JUKECORD_LDAP_BIND_PASSWORD`, `JUKECORD_LDAP_BIND_PASSWORD_FILE`       |                                | restart | Set together with the service account; neither when the directory is searched without logging in                                                                   |
| `JUKECORD_LDAP_BASE_DN`                                                 |                                | restart | Where people are looked for                                                                                                                                        |
| `JUKECORD_LDAP_USER_FILTER`                                             |       `(uid={username})`       | restart | The filter that finds one person, {username} where the name typed goes (Active Directory's: (sAMAccountName={username}))                                           |
| `JUKECORD_LDAP_GROUP_FILTER`                                            |            memberOf            | restart | A filter that finds a person's groups, with {dn} or {username}, in place of their memberOf                                                                         |
| `JUKECORD_LDAP_GROUP_BASE_DN`                                           |          the base DN           | restart | Where groups are looked for                                                                                                                                        |
| `JUKECORD_LDAP_NESTED_GROUPS`                                           |              `no`              | restart | Reads groups inside groups, by Active Directory's own rule                                                                                                         |
| `JUKECORD_LDAP_ADMIN_GROUPS`                                            |                                | restart | Groups (DNs or names) whose people may do what the host may; * is everyone the directory knows                                                                     |
| `JUKECORD_LDAP_CONTROL_GROUPS`                                          |                                | restart | Groups (DNs or names) whose people change the music in every server                                                                                                |
| `JUKECORD_LDAP_READ_GROUPS`                                             |                                | restart | Groups (DNs or names) whose people look and listen                                                                                                                 |
| `JUKECORD_LDAP_TIMEOUT`                                                 |             `10s`              | restart | How long connecting and each request after it may take                                                                                                             |
| `JUKECORD_LDAP_LABEL`                                                   |        the panel’s own         | restart | What the login page’s button for directory accounts says, in your own words                                                                                        |
| **Database**                                                            |                                |         |                                                                                                                                                                    |
| `JUKECORD_DATABASE_URL`, `JUKECORD_DATABASE_URL_FILE`                   |           `sqlite:`            | restart | Where the data is: sqlite: (the data folder’s file), sqlite:/a/file.db, postgres://… or mysql://…                                                                  |
| `JUKECORD_DATABASE_POOL`                                                |              `10`              | restart | How many connections jukecord opens to a database server at most; SQLite uses one                                                                                  |
| **Cache and bus**                                                       |                                |         |                                                                                                                                                                    |
| `JUKECORD_BUS_URL`, `JUKECORD_BUS_URL_FILE`                             |                                | restart | The Redis or Valkey server the services of a split jukecord talk through (redis://, rediss:// for TLS)                                                             |
| `JUKECORD_CACHE_URL`, `JUKECORD_CACHE_URL_FILE`                         |            `memory`            | restart | Where the rates, logins and searches are kept between requests: in memory, or on a Redis or Valkey server                                                          |
| `JUKECORD_KEY_PREFIX`                                                   |           `jukecord`           | restart | Put before the name of every key and channel jukecord keeps on that server, so several jukecords can share one                                                     |
| **Certificate authorities**                                             |                                |         |                                                                                                                                                                    |
| `JUKECORD_CA_FILE`                                                      |         built-in only          | restart | A PEM file of certificate authorities every TLS connection trusts besides the built-in ones: the database, the bus and cache, the identity provider, the directory |
| **Media and limits**                                                    |                                |         |                                                                                                                                                                    |
| `JUKECORD_QUEUE_MAX`                                                    |             `1000`             | at once | The most tracks a server's queue holds                                                                                                                             |
| `JUKECORD_TRACK_MAX`                                                    |              `3h`              | at once | The longest track that may be added                                                                                                                                |
| `JUKECORD_REST_AFTER`                                                   |              `2m`              | at once | How long a server nobody hears plays on before it pauses; turned off, it plays on                                                                                  |
| `JUKECORD_CACHE_MAX`                                                    |             `2GiB`             | at once | The most the media cache holds; the tracks played longest ago go first                                                                                             |
| `JUKECORD_FETCH_TIMEOUT`                                                |             `60s`              | restart | How long getting one track may take                                                                                                                                |
| `JUKECORD_PREFETCH`                                                     |              `2`               | at once | How many of the next tracks are fetched ahead of time                                                                                                              |
| `JUKECORD_ALLOW_PRIVATE_ADDRESSES`                                      |            `false`             | restart | Also fetches from addresses on private networks (a media server on the local network)                                                                              |
| `JUKECORD_YTDLP_COOKIES`                                                |                                | restart | A cookies file for YouTube's sign-in check; yt-dlp gets a copy of it                                                                                               |
| `JUKECORD_YTDLP`                                                        |            `yt-dlp`            | restart | The yt-dlp program jukecord runs                                                                                                                                   |
| `JUKECORD_FFMPEG`                                                       |            `ffmpeg`            | restart | The ffmpeg program jukecord runs                                                                                                                                   |
| `JUKECORD_LYRICS`                                                       |              `on`              | at once | Lyrics of the track playing, from LRCLIB; turned off, LRCLIB is asked nothing                                                                                      |
| `JUKECORD_LINK_SERVICES`                                                | `deezer, spotify, apple-music` | at once | The music services whose links jukecord reads and finds on YouTube                                                                                                 |
| `JUKECORD_SPOTIFY_CLIENT_ID`                                            |                                | at once | Your own Spotify app’s client ID, for Spotify albums and playlists                                                                                                 |
| `JUKECORD_SPOTIFY_CLIENT_SECRET`, `JUKECORD_SPOTIFY_CLIENT_SECRET_FILE` |                                | at once | Set together with the client ID: the two are one Spotify app’s                                                                                                     |
| **Backups**                                                             |                                |         |                                                                                                                                                                    |
| `JUKECORD_BACKUP_AT`                                                    |             `off`              | at once | A backup of the database every day at this time, in jukecord’s time zone; turned off, none is made                                                                 |
| `JUKECORD_BACKUP_KEEP`                                                  |              `7`               | at once | How many backups the backups folder keeps; the oldest go first                                                                                                     |
| **Logging and monitoring**                                              |                                |         |                                                                                                                                                                    |
| `JUKECORD_LOG_LEVEL`                                                    |             `info`             | at once | How much the log keeps: every detail, the usual, or warnings and errors only                                                                                       |
| `JUKECORD_LOG_FORMAT`                                                   |             `text`             | at once | The console's lines as text, or as JSON for a log shipper; the log files are JSON either way                                                                       |
| `JUKECORD_LOG_MAX`                                                      |             `5MiB`             | at once | The size at which a log file is put aside for a new one                                                                                                            |
| `JUKECORD_LOG_FILES`                                                    |              `5`               | at once | How many log files are kept, the current one included                                                                                                              |
| `JUKECORD_METRICS_TOKEN`, `JUKECORD_METRICS_TOKEN_FILE`                 |                                | at once | A token that lets a scraper read /metrics from anywhere (Authorization: Bearer)                                                                                    |
| **Services**                                                            |                                |         |                                                                                                                                                                    |
| `JUKECORD_ROLE`                                                         |             `all`              | restart | One process does everything; or a core (Discord, the players and the media) and edges (the panel and the API)                                                      |
| `JUKECORD_INTERNAL_PORT`                                                |             `8796`             | restart | The core's port for its edges: the audio and the covers, for edges only                                                                                            |
| `JUKECORD_INTERNAL_SECRET`, `JUKECORD_INTERNAL_SECRET_FILE`             |                                | restart | The secret the core and its edges share, 32 characters or more                                                                                                     |
| `JUKECORD_CORE_URL`                                                     |                                | restart | Where an edge reaches the core's internal port (http://core:8796)                                                                                                  |

<!-- settings:end -->

Docker Compose also reads `JUKECORD_BIND` and `JUKECORD_IMAGE` ([installing](INSTALL.md#docker-compose)).
