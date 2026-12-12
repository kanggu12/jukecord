# Installing jukecord

For the person who hosts jukecord: Docker Compose step by step, an address for friends, logging in with Discord,
starting with the machine, a Raspberry Pi, the release's programs without Docker, running from source, behind a
proxy, settings and restarts, the database, logins through your own accounts, your own certificate authorities, a split into services,
monitoring, updates and backups. [Kubernetes](KUBERNETES.md) has the Helm chart.

## Docker Compose

On Linux, macOS, or Windows with WSL, with Docker and its Compose plugin 2.24 or newer (`docker compose version` says
which):

```bash
git clone https://github.com/kanggu12/jukecord.git && cd jukecord
./jukecord up
```

1. The first `up` makes `.env` from `.env.example` and builds the image, which carries Node, ffmpeg and yt-dlp. It
   compiles FFmpeg: about two minutes on a fast desktop, six on four cores, longer on a small machine.
2. `./jukecord open` makes a login link and opens the panel, on this machine only until you give it
   [an address for friends](#friends-on-other-machines).
3. For Discord, make the bot ([making the bot](../README.md#the-discord-bot)), then in the panel open **Settings** and
   **Set up the bot**: it takes the token, asks Discord whether it takes it, gives the link that adds the bot to your
   server and restarts jukecord. Or put the token in `.env` as `JUKECORD_DISCORD_TOKEN` and run `./jukecord up` again
   (`./jukecord settings test-bot` asks Discord about the token in use).

The build leaves about 800 MB of build cache (FFmpeg's compilers, the panel's build tools) for the next
`./jukecord update`. To see it, then remove it without touching other projects' cache:

```bash
docker buildx du --filter description~=jukecord
docker buildx prune --filter description~=jukecord
```

| Command                     | Does                                                                                                     |
| :-------------------------- | :------------------------------------------------------------------------------------------------------- |
| `./jukecord status`         | whether it runs, the version, the database, whether Discord is connected (`./jukecord version` too)      |
| `./jukecord logs`           | jukecord's log (its console's last lines while it does not run); `-f` follows it                         |
| `./jukecord doctor`         | checks Docker, the settings, the database, ffmpeg, yt-dlp, the cache and Discord; exits 1 when one fails |
| `./jukecord update`         | rebuilds the image from this checkout, or pulls a released image, and restarts                           |
| `./jukecord restart`        | stops and starts it; a changed `.env` needs `./jukecord up` instead                                      |
| `./jukecord backup`         | a copy of the database in `./backups` ([backups](#backups))                                              |
| `./jukecord restore <file>` | puts a backup back                                                                                       |
| `./jukecord db ...`         | the database itself, also while jukecord is stopped ([the database](#the-database))                      |
| `./jukecord down`           | stops it; the data stays in the `jukecord_jukecord-data` volume                                          |
| `./jukecord <command>`      | the [jukecord command](README.md#the-jukecord-command): `np`, `add`, `token create` ...                  |

### A released image

To run a released image instead of building one, set it in `.env`:

```bash
JUKECORD_IMAGE=ghcr.io/kanggu12/jukecord:0.7.3
```

This checks that GitHub signed it as built by this repository's release workflow (the chart's `.tgz` from the release
page is checked the same way):

```bash
gh attestation verify oci://ghcr.io/kanggu12/jukecord:0.7.3 --repo kanggu12/jukecord
```

### A second copy on the same machine

Compose names the container, its network and the `jukecord_jukecord-data` volume after the project, `jukecord`. A
second checkout needs a name and a port of its own, in its own `.env`:

```bash
COMPOSE_PROJECT_NAME=jukecord-second
JUKECORD_PORT=8796
```

Its data is then in the `jukecord-second_jukecord-data` volume. Each copy needs its own bot: Discord lets one token
hold one connection. Without a name of its own, `./jukecord` in the second checkout stops and names the folder of the
first: what it did would be done to that copy and its data.

### Friends on other machines

The panel is published on 127.0.0.1, this machine only. For friends to log in and listen, set one of these in
`.env`:

| Friends reach it through                           | Set                                                                                   |
| :------------------------------------------------- | :------------------------------------------------------------------------------------ |
| A reverse proxy with HTTPS (Caddy, nginx, Traefik) | `JUKECORD_PUBLIC_URL` to the proxy's address, and `JUKECORD_TRUST_PROXY=1`            |
| The same network only                              | `JUKECORD_BIND=0.0.0.0` and `JUKECORD_PUBLIC_URL=http://<the machine's address>:8795` |

- With `JUKECORD_TRUST_PROXY=1` jukecord believes the `X-Forwarded-For` and `X-Forwarded-Proto` of one proxy.
- The proxy passes WebSocket upgrades for `/api/v1/events`, with a long read timeout: the panel keeps that connection
  open.
- `/metrics` needs no login, so jukecord answers it only for this machine and its network: a request with a header a
  proxy adds (`X-Forwarded-For`, `Forwarded`, `X-Real-IP`, `Via`, `X-Forwarded-Host`, `X-Forwarded-Proto`), or from a
  public address, gets a 404 ([monitoring](#monitoring)). The examples below refuse it at the proxy too.

Caddy, which gets the certificate itself:

```
music.example.com {
  # The figures for Prometheus stay on this machine.
  respond /metrics 404
  reverse_proxy 127.0.0.1:8795
}
```

nginx, with a certificate of yours (certbot's paths here):

```nginx
# In the http block (nginx.conf, or a file in conf.d): Connection follows the browser's Upgrade header.
map $http_upgrade $connection_upgrade {
  default upgrade;
  ''      close;
}

server {
  listen 443 ssl;
  server_name music.example.com;
  ssl_certificate     /etc/letsencrypt/live/music.example.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/music.example.com/privkey.pem;

  # The figures for Prometheus stay on this machine.
  location = /metrics {
    return 404;
  }

  location / {
    proxy_pass http://127.0.0.1:8795;
    # WebSocket needs HTTP/1.1, and the Upgrade and Connection headers passed on.
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    # Who asked, and whether over https, for JUKECORD_TRUST_PROXY=1.
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    # The panel's live connection stays open for hours.
    proxy_read_timeout 1h;
    proxy_send_timeout 1h;
  }
}
```

### Logging in with Discord

The host logs in with `./jukecord open`. For everyone else:

1. Set `JUKECORD_DISCORD_CLIENT_ID` and `JUKECORD_DISCORD_CLIENT_SECRET` in `.env`, from the application's **OAuth2**
   page.
2. Add `<JUKECORD_PUBLIC_URL>/auth/callback` to the application's **Redirects**; without a public address,
   `http://localhost:<JUKECORD_PORT>/auth/callback`.
3. Run `./jukecord up`.

`./jukecord auth test-discord` tries the application's ID and secret at Discord and says the address it must list,
logging nobody in (the panel's **Settings** page runs the same test when Discord's login is set up under **Logins**).

jukecord asks Discord for the `identify` scope only; who is in which server is asked through the bot. A login page
can offer your own identity provider or directory as well ([your own accounts](#logging-in-through-your-own-accounts)).

### Starting with the machine

Docker's restart policy (`unless-stopped`) brings jukecord back after a crash or a restart, as long as Docker starts
at boot (`sudo systemctl enable docker` on most Linux systems; Docker Desktop has its own setting). When Docker stops,
jukecord has 15 seconds to save where every server was and leave voice. A Mac that goes to sleep takes Docker and the
music with it: [on macOS](#starting-with-the-machine-on-macos) says what keeps it awake.

The systemd unit also starts jukecord after Docker at every boot, even after a `./jukecord down`, and stops it before
Docker at shutdown, which matters when Docker's `live-restore` keeps containers running past Docker. It starts it with
`./jukecord up --no-build --no-wait`: in this machine's time zone, on the image that is there, without building it or
waiting for jukecord to answer. When that image is not the checkout's (after a `git pull`, say), the journal says so,
and `./jukecord update` builds the checkout's. So run `./jukecord up` once first. Then, in the checkout (again over a
unit an older guide installed, whose `docker compose up -d` started jukecord in UTC at every boot):

```bash
sudo sed "s#/opt/jukecord#$PWD#" deploy/systemd/jukecord.service | sudo tee /etc/systemd/system/jukecord.service >/dev/null
sudo systemctl daemon-reload && sudo systemctl enable --now jukecord
```

`systemctl status jukecord` says what the unit did at its start, not whether jukecord runs now: after a
`./jukecord down` it still reads `active (exited)`. `./jukecord status` says whether it runs, and
`sudo systemctl restart jukecord` starts it again. `journalctl -u jukecord` shows what `./jukecord up` said at the
start.

### Raspberry Pi and other arm64 machines

The same commands work on a Raspberry Pi 4 or 5 with a 64-bit system and on ARM servers: the image is built for arm64
too. Building it on a Pi compiles FFmpeg, which takes a long while; a [released image](#a-released-image) skips that.
The cache holds up to 2 GiB by default; `JUKECORD_CACHE_MAX` sets a size that fits the card or disk.

## Without Docker

Each release has jukecord for Linux, macOS and Windows, on x64 and on arm64: one folder with its own Node.js, FFmpeg
and yt-dlp, so nothing else is installed. It runs on Linux with glibc 2.28 or newer (Debian 10, Ubuntu 20.04, a
64-bit Raspberry Pi OS and later), on macOS 13.5 or newer and on Windows 10 or newer. Alpine and other systems built on
musl have no glibc: there, jukecord runs with [Docker Compose](#docker-compose) or [from source](#from-source), and
the programs say so when started.

**Linux** (x64; on a Raspberry Pi 4 or 5 and other ARM machines, `x64` becomes `arm64`)

```bash
curl -fL https://github.com/kanggu12/jukecord/releases/download/v0.7.3/jukecord-0.7.3-linux-x64.tar.gz | tar -xz
cd jukecord-0.7.3-linux-x64 && ./jukecord start
```

**macOS** (Apple silicon; on Intel, `arm64` becomes `x64`)

```bash
curl -fL https://github.com/kanggu12/jukecord/releases/download/v0.7.3/jukecord-0.7.3-macos-arm64.tar.gz | tar -xz
cd jukecord-0.7.3-macos-arm64 && ./jukecord start
```

**Windows** (PowerShell; on Arm, `x64` becomes `arm64`)

```powershell
iwr https://github.com/kanggu12/jukecord/releases/download/v0.7.3/jukecord-0.7.3-windows-x64.zip -OutFile jukecord-0.7.3-windows-x64.zip -UseBasicParsing
tar -xf jukecord-0.7.3-windows-x64.zip
cd jukecord-0.7.3-windows-x64; .\jukecord start
```

`jukecord start` runs jukecord in that terminal until Ctrl+C, or on Linux and macOS until `./jukecord down` in
another. In a second terminal in the same folder, `./jukecord open` (`.\jukecord open` on Windows) logs this
computer's browser in to the panel, and every other [jukecord command](README.md#the-jukecord-command) works the same
way: `./jukecord np`, `./jukecord add <address or words>`.

- **Settings**: copy `.env.example` to `.env` in the folder. It takes the settings of Compose's `.env`
  (`JUKECORD_DISCORD_TOKEN` for the bot); `JUKECORD_HOST=0.0.0.0` opens the panel to the network, and
  `JUKECORD_PUBLIC_URL=http://<this machine's address>:8795` puts that address in every link. Without it the start's
  line names this machine's addresses (`network=`) and `./jukecord open` gives the login link at each of them besides
  localhost. The panel's **Settings** page changes the others while jukecord runs, and `jukecord start` starts it
  again when it restarts ([settings and restarts](#settings-and-restarts)).
- **Data**: the database, the saved settings, the cache, the logs and the backups are in `~/.local/share/jukecord` on
  Linux, `~/Library/Application Support/jukecord` on macOS and `%LOCALAPPDATA%\jukecord` on Windows.
  `JUKECORD_DATA_DIR` puts them elsewhere, and `JUKECORD_DATABASE_URL` puts the database on a server
  ([the database](#the-database)). One jukecord runs on one data folder: a second copy on the same machine needs a
  `JUKECORD_DATA_DIR` and a `JUKECORD_PORT` of its own, or it is refused, naming the one that runs there.
- **Updating**: back up first (`./jukecord backup`), then stop the jukecord that runs: Ctrl+C where it runs,
  `systemctl --user stop jukecord` for [the service on Linux](#starting-with-the-machine-on-linux), or on Linux and
  macOS `./jukecord down` in its folder (0.4.0 has none). Then unpack the newer release beside the folder, copy `.env` into
  it and start it there. It finds the same data, and the database moves to the newer schema on the first start, as
  with Compose; the older release cannot use it again, so the backup is the way back.
- **Downloaded with a browser**, macOS keeps the programs in the folder from starting until they are let through:
  `xattr -dr com.apple.quarantine jukecord-0.7.3-macos-arm64`. curl, as above, leaves no such mark.

On Windows it runs while its terminal is open; for a machine that plays around the clock, Docker Compose (Docker
Desktop starts with the machine), Linux or macOS suits better.

### Starting with the machine, on Linux

A systemd user service keeps it running and starts it at boot. It names one path, so a link points at the release in
use (after an update, point the link at the new folder and restart the service):

```bash
ln -sfn "$PWD/jukecord-0.7.3-linux-x64" ~/jukecord
mkdir -p ~/.config/systemd/user && cat > ~/.config/systemd/user/jukecord.service <<'EOF'
[Unit]
Description=jukecord

[Service]
ExecStart=%h/jukecord/jukecord start
Restart=on-failure

[Install]
WantedBy=default.target
EOF
systemctl --user enable --now jukecord
sudo loginctl enable-linger "$USER"
```

`loginctl enable-linger` starts it from boot, before anyone logs in. `journalctl --user -u jukecord` shows its console;
`systemctl --user stop jukecord` stops it, saving where every server was.

### Starting with the machine, on macOS

A launch agent keeps it running and starts it when you log in. Unpack the release outside **Downloads**, **Documents**
and **Desktop** (in your home folder, say): macOS keeps what a launch agent starts out of those three. The agent names
one path, so a link points at the release in use (after an update, point the link at the new folder and start it again):

```bash
ln -sfn "$PWD/jukecord-0.7.3-macos-arm64" ~/jukecord
mkdir -p ~/Library/LaunchAgents && cat > ~/Library/LaunchAgents/jukecord.plist <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>jukecord</string>
  <key>ProgramArguments</key><array><string>$HOME/jukecord/jukecord</string><string>start</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
EOF
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/jukecord.plist
```

`~/jukecord/jukecord down` stops it until the next login, saving where every server was, and
`launchctl kickstart "gui/$(id -u)/jukecord"` starts it again. `launchctl bootout "gui/$(id -u)/jukecord"` and removing
the file take the agent away. `~/jukecord/jukecord status` says whether it runs, and its log is in the data folder.

A Mac left alone goes to sleep, and jukecord with it. While music plays, jukecord started this way or in a terminal
keeps the Mac awake, as a player on it does. For the bot and the panel to answer at any hour, and for Docker, turn on
**Prevent automatic sleeping when the display is off** in **System Settings**, **Energy** (on a laptop **Battery**,
**Options**, for the power adapter). A laptop with its lid closed sleeps all the same.

### What each file of a release is

| File                                                                   | What it is                                                                                         |
| :--------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------- |
| `jukecord-0.7.3-linux-x64.tar.gz`, `jukecord-0.7.3-linux-arm64.tar.gz` | jukecord for Linux on x64, and on arm64 (a Raspberry Pi 4 or 5, an ARM server)                     |
| `jukecord-0.7.3-macos-arm64.tar.gz`, `jukecord-0.7.3-macos-x64.tar.gz` | jukecord for macOS on Apple silicon, and on Intel                                                  |
| `jukecord-0.7.3-windows-x64.zip`, `jukecord-0.7.3-windows-arm64.zip`   | jukecord for Windows on x64, and on Arm                                                            |
| `jukecord-0.7.3-helm-chart.tgz`                                        | the Helm chart, the same as `oci://ghcr.io/kanggu12/charts/jukecord` ([Kubernetes](KUBERNETES.md)) |
| `jukecord-0.7.3-checksums.txt`                                         | the SHA-256 of every file above                                                                    |

The image is not a file of the release but `ghcr.io/kanggu12/jukecord:0.7.3` ([a released image](#a-released-image)).

### Checking a download

The checksums file has a SHA-256 for each file, and GitHub keeps a signed record of where each was built:

```bash
sha256sum -c --ignore-missing jukecord-0.7.3-checksums.txt
gh attestation verify jukecord-0.7.3-linux-x64.tar.gz --repo kanggu12/jukecord
```

On macOS `shasum -a 256 -c --ignore-missing` checks the same; on Windows, compare
`Get-FileHash jukecord-0.7.3-windows-x64.zip` with its line. Each program is unpacked and run on its own system and
processor (a track played through yt-dlp and FFmpeg) before a release is published, and again from the published
release's addresses after.

## From source

With Node 24.11 or newer, ffmpeg built with libopus and libmp3lame, and yt-dlp (on macOS,
`brew install node ffmpeg yt-dlp` brings all three):

```bash
export JUKECORD_DISCORD_TOKEN=YOUR_BOT_TOKEN
git clone https://github.com/kanggu12/jukecord.git && cd jukecord
npm ci && npm run build
npm start
```

Without the token it runs browser-only. The data goes to `./data`, with the host token in `./data/host-token`, so
`node src/cli/main.ts link` in the same folder makes a login link (the start says so too).

YouTube needs yt-dlp 2025.11.12 or newer, which runs YouTube's scripts with a JavaScript runtime: jukecord passes it
its own Node. A distribution's package is often older (Debian 13 has 2025.04.30, Ubuntu 24.04 2024.04.09): it plays
direct links and the other sites, and `node src/cli/main.ts doctor` and the start say it is too old for YouTube. A
newer one comes from `pipx install yt-dlp`, or as yt-dlp's own program from its
[releases](https://github.com/yt-dlp/yt-dlp/releases) (`JUKECORD_YTDLP` names it when it is not on the `PATH`).

## Behind a proxy

On a network whose way out is a proxy (a school's, an office's), jukecord reads it from its environment as curl does:
`HTTPS_PROXY` for https addresses, `HTTP_PROXY` for http ones (in lowercase too), `ALL_PROXY` for either, and
`NO_PROXY` for the hosts it reaches directly. Set them in `.env` with Compose and the release's programs, in the
environment from source, and in the chart's `env` on Kubernetes:

```bash
HTTPS_PROXY=http://proxy.example.internal:3128
HTTP_PROXY=http://proxy.example.internal:3128
NO_PROXY=localhost,127.0.0.1,.example.internal,10.0.0.0/8
```

- With Compose, the image's build (the first `./jukecord up`) downloads through them too; the split's build takes them
  from `deploy/split/.env` or the shell. Docker pulls the images themselves (the build's base, a released image)
  through a proxy of its own: `proxies` in `/etc/docker/daemon.json` on Linux, then `sudo systemctl restart docker`, or
  Docker Desktop's **Settings**, **Resources**, **Proxies**.
- What goes through it: yt-dlp's fetches, the covers, the lyrics, other services' links, and `doctor`'s look at
  yt-dlp's releases. The start says `jukecord reaches the internet through a proxy`, with which, and `doctor` asks
  the https one for a connection with a short limit (one that does not answer fails it).
- Each address is checked first, as without a proxy: one on a private network, or a name this machine's name servers
  place on one, is refused before the proxy hears of it. A name they cannot look up goes to the proxy by its name.
- `NO_PROXY` takes names (each with the names under it: `.example.internal` and `example.internal` alike), addresses
  and ranges (`10.0.0.0/8`), a port after a name, and `*` for every host.
- The proxy is an `http://` or `https://` address, with a user and password in it when it asks for them
  (`http://user:password@proxy.example.internal:3128`, percent-encoded as in any address). A SOCKS proxy is not one
  jukecord speaks: the start says so, and connects directly.
- Discord does not go through it: the bot's connection and its voice (UDP, which an HTTP proxy cannot carry) need a
  way out of their own, and so does logging in with Discord or with an identity provider outside. Browser-only,
  jukecord needs no more than the proxy.

## Settings and restarts

Each setting is taken from the first of three places that has it:

1. **The environment**: `.env` with Compose and with the release's programs, a systemd unit's `Environment=`, a pod's
   variables. The panel's **Settings** page shows such a setting locked, with its variable, and does not change it. An
   empty variable (`NAME=`, as `.env.example` leaves the defaults) counts as unset.
2. **A saved value**, from the **Settings** page ([the guide](README.md#the-settings-page)), `jukecord settings set`
   or the API.
3. **Its default** ([every setting](README.md#every-setting)).

`.env` takes one setting a line, `NAME=value`; spaces around the `=` and an `export` before the name are fine. A line
that starts with `#` is a comment, and so is the rest of a line after a space and a `#`. A value with `#` or `$` in it
goes in single quotes (`'pa#ss$word'`), and a path is written whole: `~` and `$HOME` are not expanded. A Windows path
goes unquoted or in single quotes (`D:\music`, `'D:\new folder'`): in double quotes, `\n` is a line break. A
byte-order mark at the start and Windows line endings (Windows PowerShell 5.1's `Set-Content -Encoding utf8`) are
read as Compose reads them. The release's programs stop at a line Node.js would read otherwise than written (a `#`
inside a value, a `~`, a file saved as UTF-16), and say its number and what to change; a Windows path in double quotes
that holds `\n` they say without stopping.

The saved values jukecord needs before its database opens (where it listens, the database's address and pool, the
shared cache, the certificate authorities) are kept in `settings.json` in the data folder, and so is every saved
secret, so that no backup or copy of the database carries one. Only jukecord's user may read the file (0600), and
jukecord writes it whole before putting it in place. The other saved values are kept in the database. A
`settings.json` that cannot be read keeps jukecord from starting (exit code 2), naming the file and what is wrong; a
saved value that the start refuses is left out, the page saying why, and its default applies meanwhile.

A change marked "at once" applies when it is saved; the others wait for a restart, and the page says which. Restarting
from the page, with `jukecord restart` or through the API stops jukecord as SIGTERM does (each server's place saved,
the panels told) and exits with code 75, for what runs jukecord to start it again. The music comes
back paused where it was.

| Where jukecord runs                          | What starts it again                                                                                        |
| :------------------------------------------- | :---------------------------------------------------------------------------------------------------------- |
| Docker Compose                               | Docker, by the restart policy (`compose.yaml` sets `JUKECORD_SUPERVISOR=docker`)                            |
| Kubernetes                                   | the kubelet, as it does any container that ends                                                             |
| The release's programs                       | `jukecord start`, which starts jukecord again when it ends with code 75 (the unit above included)           |
| A systemd unit that runs Node.js itself      | systemd, when the unit has `Restart=on-failure` (or `always`) and `Environment=JUKECORD_SUPERVISOR=systemd` |
| A terminal (`npm start`, `node src/main.ts`) | nothing: the restart is refused, saying to stop jukecord and start it again                                 |

jukecord tells Kubernetes from where it runs; `JUKECORD_SUPERVISOR` (`docker`, `kubernetes`, `systemd`, `launcher` or
`none`) says the others, as Compose and the programs' launcher set it: a plain `docker run --restart unless-stopped`,
say, takes `-e JUKECORD_SUPERVISOR=docker`. systemd is never guessed: every unit's process looks the same, and a unit
without `Restart=` leaves jukecord stopped. In a split, a restart restarts every service: the core, and each edge a few seconds
apart from the others, so the front always has an edge to send browsers to.

## The database

jukecord keeps the queues, the history, the playlists, the logins and the tokens in one database. By default it is a
SQLite file in the data folder, `jukecord.db`, which needs nothing set up (only jukecord's user may read it, 0600, as
every SQLite file jukecord makes: a copy's target, a backup). A host who already runs PostgreSQL or
MySQL/MariaDB, wants the data on a database server with its own backups, or [splits jukecord into
services](#split-into-services) points `JUKECORD_DATABASE_URL` at one instead. The media cache, the logs and the
backups stay in the data folder either way.

| Database   | Versions           | Needs                                         |
| :--------- | :----------------- | :-------------------------------------------- |
| SQLite     | the one in Node.js | nothing: the default                          |
| PostgreSQL | 14 or newer        | a database in UTF-8, and a user that owns it  |
| MySQL      | 8.0 or newer       | a database, and a user with every right on it |
| MariaDB    | 10.11 or newer     | the same                                      |

CI runs the database's tests on the oldest and the newest of each: PostgreSQL 14 and 18, MySQL 8.0 and 8.4, MariaDB
10.11 and 11.8.

### PostgreSQL

As a superuser (`psql -U postgres`), make a user and a database it owns:

```sql
CREATE ROLE jukecord LOGIN PASSWORD 'choose-a-password';
-- UTF-8 whatever the server's own locale is.
CREATE DATABASE jukecord OWNER jukecord ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0;
```

```bash
JUKECORD_DATABASE_URL=postgres://jukecord:choose-a-password@db.example.internal:5432/jukecord
```

jukecord makes its tables at its first start. `?schema=music` at the end of the address keeps them in a schema of
their own, made when it is missing. A database in another encoding is refused, and so is one that already has tables
of jukecord's names that jukecord did not make.

### MySQL and MariaDB

As the server's root:

```sql
CREATE DATABASE jukecord CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
CREATE USER 'jukecord'@'%' IDENTIFIED BY 'choose-a-password';
GRANT ALL PRIVILEGES ON jukecord.* TO 'jukecord'@'%';
```

```bash
JUKECORD_DATABASE_URL=mysql://jukecord:choose-a-password@db.example.internal:3306/jukecord
```

`mariadb://` names a MariaDB the same way. jukecord sets each connection up itself (its SQL mode, utf8mb4 with names
that differ only by case or accent kept apart, transactions at `READ COMMITTED`), whatever the server's defaults are.
A server that keeps a binary log (MySQL 8 does by default) needs `binlog_format` at `ROW` or `MIXED`, the defaults of
MySQL and MariaDB: at `STATEMENT` the server refuses jukecord's writes
([troubleshooting](TROUBLESHOOTING.md#impossible-to-write-to-binary-log)).

### The address

`JUKECORD_DATABASE_URL` takes:

| Address                                       | The database                                                      |
| :-------------------------------------------- | :---------------------------------------------------------------- |
| `sqlite:` (the default)                       | `jukecord.db` in the data folder                                  |
| `sqlite:/var/lib/jukecord/music.db`           | a file of its own (a relative path is taken from the data folder) |
| `postgres://user:password@host:5432/database` | PostgreSQL (`postgresql://` too)                                  |
| `mysql://user:password@host:3306/database`    | MySQL, or MariaDB (`mariadb://` too)                              |

- **The password** is percent-encoded, as in any address: `@ : / ? # % [ ]` and a space are `%40 %3A %2F %3F %23 %25
  %5B %5D %20`. `openssl rand -hex 16` makes a password with none of them; this encodes one that has them, printing
  `pa%3Ass%40word%2F1`:

  ```bash
  python3 -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' 'pa:ss@word/1'
  ```

- **TLS** is asked for in the address, in PostgreSQL's words for both kinds of server (MySQL's own are taken too):

  | `sslmode=`              | `ssl-mode=`       | The connection                                                    |
  | :---------------------- | :---------------- | :---------------------------------------------------------------- |
  | `disable` (the default) | `DISABLED`        | not encrypted                                                     |
  | `require`               | `REQUIRED`        | encrypted, the server's certificate not checked                   |
  | `verify-ca`             | `VERIFY_CA`       | encrypted, the certificate signed by an authority jukecord trusts |
  | `verify-full`           | `VERIFY_IDENTITY` | that, and made out to the host name in the address                |

  `sslrootcert=/path/to/ca.crt` (or `ssl-ca=`) names the authority of a certificate no public authority signed, a file
  in the volume with Compose (`sslrootcert=/data/db-ca.pem`), and the connection then trusts that authority alone.
  Without it the server's certificate is checked against Node.js's authorities and
  [your own](#your-own-certificate-authorities) (`JUKECORD_CA_FILE`). `sslcert=` and `sslkey=` give jukecord a
  certificate of its own, for a server that asks for one. A mode that may fall back to no encryption (`prefer`,
  `allow`) is refused: the address says whether it wants TLS.
- **MySQL 8 without TLS** sends a password the server has not seen lately (after its restart) encrypted with the
  server's RSA public key, which jukecord asks the server for. `server-public-key-path=/data/mysql-public-key.pem`
  names that key instead, and it is never asked for: MySQL writes it as `public_key.pem` in its data folder, and
  `SHOW STATUS LIKE 'Caching_sha2_password_rsa_public_key'` prints it. With TLS, or over a socket, neither is needed.
- `connect_timeout=` (seconds, 10 by default), `schema=` (PostgreSQL), `host=` for PostgreSQL's socket folder
  (`postgres://jukecord@/jukecord?host=/run/postgresql`) and `socket=` for MySQL's socket are the other parameters.
  Any other is refused, so a misspelt one does not pass unseen.
- `JUKECORD_DATABASE_URL_FILE` reads the address from a file (a Docker or Kubernetes secret), since it holds a password.
  The log and `jukecord doctor` show the address without its user and password.
- `JUKECORD_DATABASE_POOL` (10) is the most connections jukecord opens to the server. A hosted database may allow few
  per user; each service of a split opens its own.
- A pooler between jukecord and the server (PgBouncer, a cloud database's proxy) must pool sessions: one that pools
  transactions cannot be used.

At its start, jukecord waits up to a minute for a database server that does not answer yet (a database container
started beside it, a name a cluster's DNS learns a moment late), and logs each try with the reason. A failure that
waiting cannot mend (a wrong password, no such database, a certificate refused) ends the wait at once. It then logs
`jukecord cannot reach its database`, with the reason, and exits 1; Docker's restart policy or Kubernetes starts it
again.

While jukecord runs, a database server that goes away (a restart, a network cut) turns away the requests that needed
it (the API answers 503 with `Retry-After`) and `/readyz` answers 503; jukecord keeps running, and opens new connections once the server
answers again. Connections send TCP keep-alives after 10 seconds of quiet, so one cut on the way (a NAT, a firewall)
is noticed in seconds. A statement may run for 30 seconds; on PostgreSQL, one whose answer has not come 10 seconds
after that fails, and its connection is closed. Text with the NUL character (U+0000) is refused on every database
(400), since PostgreSQL cannot keep it.

### A database beside jukecord, with Compose

Compose reads a `compose.override.yaml` beside `compose.yaml` by itself, so a PostgreSQL for jukecord is one more file
in the checkout. It holds the password, as `.env` does:

```yaml
# compose.override.yaml: a PostgreSQL for jukecord, on Compose's network only.
services:
  database:
    image: postgres:18-alpine
    environment:
      POSTGRES_USER: jukecord
      POSTGRES_DB: jukecord
      POSTGRES_PASSWORD: choose-a-password
    volumes:
      # Where PostgreSQL 18 and newer keep their data. With 14 to 17, mount it at /var/lib/postgresql/data instead:
      # here, their data would go to a volume of its own that `down` leaves behind, and the next `up` starts empty.
      - database-data:/var/lib/postgresql
    healthcheck:
      test: [CMD-SHELL, pg_isready -U jukecord -d jukecord]
      interval: 5s
      timeout: 3s
      retries: 20
    restart: unless-stopped
  jukecord:
    depends_on:
      database:
        condition: service_healthy
volumes:
  database-data:
```

In `.env`, with the same password:

```bash
JUKECORD_DATABASE_URL=postgres://jukecord:choose-a-password@database:5432/jukecord
```

`./jukecord up` and `./jukecord down` then start and stop the database with jukecord. A MySQL or MariaDB goes the
same way, with `JUKECORD_DATABASE_URL=mysql://jukecord:choose-a-password@database:3306/jukecord` in `.env`:

```yaml
# compose.override.yaml: a MySQL or MariaDB for jukecord, on Compose's network only.
services:
  database:
    # Or mysql:8.4. The health check asks whichever of the two programs the image has: MariaDB 11 has only
    # mariadb-admin, MySQL only mysqladmin.
    image: mariadb:11.8
    environment:
      MYSQL_DATABASE: jukecord
      MYSQL_USER: jukecord
      MYSQL_PASSWORD: choose-a-password
      # The root account gets a random password nobody needs: jukecord uses its own.
      MYSQL_RANDOM_ROOT_PASSWORD: "yes"
    volumes:
      - database-data:/var/lib/mysql
    healthcheck:
      test:
        [
          CMD-SHELL,
          '$$(command -v mariadb-admin || command -v mysqladmin) ping -h 127.0.0.1 -ujukecord -p"$$MYSQL_PASSWORD" --silent',
        ]
      interval: 5s
      timeout: 3s
      retries: 40
    restart: unless-stopped
  jukecord:
    depends_on:
      database:
        condition: service_healthy
volumes:
  database-data:
```

### Moving to another database

While jukecord runs, the host can move it from the panel: **Settings**, **Database**, **Move to another database**,
or `jukecord settings move-database <address>` ([the guide](README.md#the-settings-page)). It copies every row while
the music plays; the switch then stops jukecord, copies what changed since, saves the new address in `settings.json`
and starts again on it, by what runs jukecord ([settings and restarts](#settings-and-restarts)). Where nothing would
start it again (jukecord run by hand in a terminal), the move is refused before it copies a row, as a restart is, since
it ends in one: stop jukecord and copy with `jukecord db copy` below instead. The old database stays as it was. A
database address set in the environment stays in charge, so the move is refused then: change it there, with the copy
below. A database another jukecord plays on is refused too, by the test of its address: stop that one first.

`jukecord db copy <from> [<to>]` copies every row of one database into another, of the same kind or not. It reads the
source as one moment's view and never writes to it (a SQLite file is opened read-only), so jukecord may keep running on
it, and writes the target in one transaction: a copy that fails changes nothing, and a target file it made is removed. A
target that holds data is refused as it is, unless `--replace` empties it first in the same transaction (an older
jukecord's target is brought to this one's schema before that). A copy that loses its hold on a server target on the way
stops with nothing kept. Without `<to>`, or with the word `configured`, the target is the database jukecord is set to
use. A database a running jukecord uses is refused as a target ("a running jukecord uses ...: stop it before copying
into it"): every jukecord service holds its database while it runs (on SQLite, through the empty `jukecord.db.lock`
beside the file), so stop them all first, as the restores below do. A jukecord that starts while a copy goes into its
database waits for the copy to end.

With Docker Compose, from the SQLite file in the volume to the PostgreSQL above: back up the database as it is (to
come back to), and start the database alone:

```bash
./jukecord backup
./jukecord down
docker compose up -d database
```

Then, with `JUKECORD_DATABASE_URL=postgres://...` in `.env`:

```bash
./jukecord db copy sqlite:/data/jukecord.db
./jukecord up
```

```
Copied 12571 rows in 0.3 s
  from SQLite (/data/jukecord.db)
  to   PostgreSQL (database:5432, database jukecord, without TLS)
  tracks            1000
  ...
```

`./jukecord db ...` runs in jukecord's container, or in a container of its own while jukecord is stopped, so a SQLite
address there is a path inside the container, where `/data` is the volume. `./jukecord status` then says
`Database: PostgreSQL`. The SQLite file stays in the volume until you remove it, and the media cache stays where it
was. The file keeps a note of where its data went (`jukecord.db.copied-to.json` beside it), as after the panel's
move: a start on it later (the new address dropped), `db status` and the panel's Database tile say so. A copy made
before the new address is set leaves the note once jukecord starts on that address. A copy or a backup put back into
the file takes the note away, and so does a start after the file was removed.

- **The release's programs**: stop jukecord, set `JUKECORD_DATABASE_URL` in `.env`, run `./jukecord db copy sqlite:`
  (the data folder's file), and start it again.
- **Kubernetes**: [a database server](KUBERNETES.md#a-database-server) in the Kubernetes guide.

`jukecord db status [<address>]` says what a database holds, the one jukecord uses when no address is given:

```
Database: PostgreSQL (database:5432, database jukecord, without TLS)
Server: PostgreSQL 18.7
Schema: 11, this jukecord's
Size: 3.3 MiB
Round trip: 0.85 ms
Rows: 12571 (1000 tracks, 10000 plays, 1000 queued, 3 playlists)
```

Both end with the command's [exit codes](README.md#the-jukecord-command): 1 for a refusal (a target that holds data or
that a running jukecord uses, a schema of another jukecord, the same database twice, a password or a certificate the
database refuses), 2 for a typing mistake, 3 when the database does not answer (worth trying again later).
`--json` prints what they report as JSON.

## Logging in through your own accounts

Besides Discord and the host's login links, people can log in through your identity provider (OpenID Connect:
Keycloak, Authentik, Microsoft Entra ID, Okta, Google and others) or with an account of your directory (LDAP:
OpenLDAP, FreeIPA, Active Directory). Each way is off until its address is set, and the login page shows the ways that
are set up.

Someone who logs in this way is a **member**, at the level their groups give them at that login:

| Level     | May                                                                                                   |
| :-------- | :---------------------------------------------------------------------------------------------------- |
| `admin`   | every server and its settings, the log, backups, the self-check, and everyone's logins and API tokens |
| `control` | change the music in every server, as a friend with control                                            |
| `read`    | look and listen                                                                                       |

- The groups decide every login: someone in none of the three lists is refused, and `*` in a list gives its level to
  everyone the provider or the directory lets in. Someone in several gets the widest.
- Login links and jukecord's own **Settings** page stay the host's: an `admin` member makes no login link and does
  not see jukecord's settings.
- A member's login lasts eight hours, and a level changes at the person's next login. The host and `admin` members
  see every login under the menu's **Logins** (or with `jukecord session list`) and end any of them there (or with
  `jukecord session end <ID>`, or every one with `--all`): its browser is logged out at once. A member's login lets
  nobody in while its way of logging in is turned off, and the list says so; it lets in again once the way is back.
- What a member adds, likes and saves shows their name. jukecord keeps that name and the time of their last login,
  nothing else of theirs.
- Members make no API tokens, since a token would outlast what their groups say at the next login. An admin member
  sees and revokes everyone's.

### OpenID Connect

Register jukecord with the provider as a client whose redirect is `<JUKECORD_PUBLIC_URL>/auth/sso/callback`, and whose
address after logging out is `<JUKECORD_PUBLIC_URL>/login`. Then set:

| Setting                                                                                   | What it is                                                                                                                                                             |
| :---------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JUKECORD_OIDC_ISSUER`                                                                    | the issuer, exactly as the provider names itself (`https://sso.example.com/realms/home`)                                                                               |
| `JUKECORD_OIDC_CLIENT_ID`                                                                 | the client's ID                                                                                                                                                        |
| `JUKECORD_OIDC_CLIENT_SECRET` (or `_FILE`)                                                | the client's secret; none for a public client, which proves itself with PKCE alone                                                                                     |
| `JUKECORD_OIDC_SCOPES`                                                                    | the scopes asked for (`openid profile`)                                                                                                                                |
| `JUKECORD_OIDC_GROUPS_CLAIM`                                                              | the claim with the groups or roles: `groups`, or a dotted path such as `realm_access.roles`                                                                            |
| `JUKECORD_OIDC_ADMIN_GROUPS`, `JUKECORD_OIDC_CONTROL_GROUPS`, `JUKECORD_OIDC_READ_GROUPS` | the groups of each level, separated by commas                                                                                                                          |
| `JUKECORD_OIDC_LABEL`                                                                     | the words on the login key (`Log in with SSO`), 40 characters at most                                                                                                  |
| `JUKECORD_OIDC_DISCORD_CLAIM`                                                             | a claim with the person's Discord user ID, which makes the login that Discord user once the person has proved it at Discord ([below](#an-sso-login-as-a-discord-user)) |

jukecord finds the provider from the issuer's discovery document, sends the browser there with the authorization code
flow (PKCE, state and nonce), and checks the ID token's signature against the issuer's keys, with its issuer, audience,
expiry and nonce; it asks the provider's userinfo when the token carries too little. Nothing of the provider's is kept
once the person is in. Logging out of jukecord logs out at the provider too, when the provider offers it. Groups are
compared regardless of case, and a leading `/` (Keycloak's full group path) is the same as none.

#### An SSO login as a Discord user

With `JUKECORD_OIDC_DISCORD_CLAIM`, an SSO login whose claim names a Discord user ID can be that Discord user, with
their roles in each server and the level where it gives more. The first such login of a person goes on to Discord
([logging in with Discord](#logging-in-with-discord) must be set up), and jukecord links the two only when Discord says
the person is that user; anyone else, or a person who turns back, comes in as a member. From then on, that person's SSO
logins are that Discord user at once.

The claim must come from an attribute people cannot change on their own account, one only the provider's
administrators set: a claim they could edit would let them name anyone's ID. Without Discord login the claim links
nobody, and `./jukecord doctor` says so.

#### Keycloak, step by step

In the realm people log in to (`home` here), in Keycloak's admin console:

1. **Clients**, **Create client**: client type **OpenID Connect**, client ID `jukecord`. Next: **Client
   authentication** on and **Standard flow** on. Next: **Valid redirect URIs**
   `https://music.example.com/auth/sso/callback` and **Valid post logout redirect URIs**
   `https://music.example.com/login`. Save.
2. The client's **Credentials** tab shows its **Client Secret**.
3. **Groups**: make `jukecord-admins` and `jukecord-djs`, and put people in them (**Users**, a person, **Groups**,
   **Join Group**).
4. The groups in the tokens: the client's **Client scopes** tab, `jukecord-dedicated`, **Configure a new mapper**,
   **Group Membership**. Name and **Token Claim Name** `groups`, **Full group path** off, **Add to ID token** and **Add
   to userinfo** on. Save.
5. In `.env`, then `./jukecord up`:

   ```bash
   JUKECORD_PUBLIC_URL=https://music.example.com
   JUKECORD_OIDC_ISSUER=https://sso.example.com/realms/home
   JUKECORD_OIDC_CLIENT_ID=jukecord
   JUKECORD_OIDC_CLIENT_SECRET=<the client secret>
   JUKECORD_OIDC_LABEL=Log in with Home SSO
   JUKECORD_OIDC_ADMIN_GROUPS=jukecord-admins
   JUKECORD_OIDC_CONTROL_GROUPS=jukecord-djs
   JUKECORD_OIDC_READ_GROUPS=*
   ```

6. `./jukecord auth test-oidc` reads the provider's document and keys and tries the client's secret, logging nobody
   in. The login page then has a **Log in with Home SSO** key.

Keycloak's realm roles in place of groups: `JUKECORD_OIDC_GROUPS_CLAIM=realm_access.roles`, and in **Client scopes**,
`roles`, **Mappers**, `realm roles`, turn **Add to userinfo** on (Keycloak puts realm roles in the access token alone
unless told). A wrong client secret is Keycloak's `unauthorized_client`.

Other providers take the same two addresses. Set `JUKECORD_OIDC_GROUPS_CLAIM` to the claim their tokens carry the
groups or roles in, and add the scope that brings it to `JUKECORD_OIDC_SCOPES` when the provider wants one asked for.
A provider that speaks only SAML can reach jukecord through a broker that speaks both, such as Keycloak.

### LDAP and Active Directory

jukecord's service account finds the person under the base DN with the user filter and reads their groups; then the
directory checks the person's password, by a bind as them. The login page's form sends the name and the password to
jukecord, which never logs or keeps either.

| Setting                                                                                   | What it is                                                                                                                           |
| :---------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------- |
| `JUKECORD_LDAP_URL`                                                                       | `ldaps://host` (encrypted) or `ldap://host`, with a port when not the usual                                                          |
| `JUKECORD_LDAP_STARTTLS`                                                                  | `yes` encrypts an `ldap://` connection before anything is sent                                                                       |
| `JUKECORD_LDAP_CA_FILE`                                                                   | the certificates (PEM) the directory's alone is checked against, in place of [every connection's](#your-own-certificate-authorities) |
| `JUKECORD_LDAP_BIND_DN`, `JUKECORD_LDAP_BIND_PASSWORD` (or `_FILE`)                       | the service account: a DN, or for Active Directory `jukecord@corp.example.com` or `CORP\jukecord`; neither for an anonymous search   |
| `JUKECORD_LDAP_BASE_DN`                                                                   | where people are looked for                                                                                                          |
| `JUKECORD_LDAP_USER_FILTER`                                                               | the filter that finds one person, `{username}` where the typed name goes (`(uid={username})`)                                        |
| `JUKECORD_LDAP_GROUP_FILTER`, `JUKECORD_LDAP_GROUP_BASE_DN`                               | groups from a search, `(member={dn})` say, in place of the person's `memberOf`                                                       |
| `JUKECORD_LDAP_NESTED_GROUPS`                                                             | `yes`: Active Directory's nested groups, a group inside a group counting too                                                         |
| `JUKECORD_LDAP_ADMIN_GROUPS`, `JUKECORD_LDAP_CONTROL_GROUPS`, `JUKECORD_LDAP_READ_GROUPS` | the groups of each level, by DN or by name, separated by semicolons                                                                  |
| `JUKECORD_LDAP_TIMEOUT`                                                                   | how long each request may take (`10s`)                                                                                               |
| `JUKECORD_LDAP_LABEL`                                                                     | the words on the form's key, 40 characters at most                                                                                   |

The typed name is escaped before it goes into a filter, and an empty password is refused before the directory is
asked. Failed logins count against the address, against the name (compared as directories compare names) and against
the account it finds: twenty block them for ten minutes.

A group in the lists is a DN or a plain name. A DN matches that group alone; a plain name matches a group of that name
anywhere in the directory. Where others can make groups (the admins of an Active Directory OU, say), write DNs: with a
plain name, anyone who can make a group of the same name elsewhere and join it gets that level.

OpenLDAP, with groups read from the person's `memberOf` (its memberof overlay keeps it):

```bash
JUKECORD_LDAP_URL=ldaps://ldap.example.org
JUKECORD_LDAP_BIND_DN=cn=jukecord,ou=services,dc=example,dc=org
JUKECORD_LDAP_BIND_PASSWORD=<the service account's password>
JUKECORD_LDAP_BASE_DN=ou=people,dc=example,dc=org
JUKECORD_LDAP_ADMIN_GROUPS=jukecord-admins
JUKECORD_LDAP_CONTROL_GROUPS=jukecord-djs
JUKECORD_LDAP_READ_GROUPS=*
```

A directory without `memberOf` finds the groups by a search instead:
`JUKECORD_LDAP_GROUP_FILTER=(uniqueMember={dn})` (or `(member={dn})`, or `(memberUid={username})` for POSIX groups)
with `JUKECORD_LDAP_GROUP_BASE_DN=ou=groups,dc=example,dc=org`. The service account needs to read people and groups,
never passwords.

Active Directory:

```bash
JUKECORD_LDAP_URL=ldaps://dc1.corp.example.com
JUKECORD_LDAP_CA_FILE=/data/corp-ca.pem
JUKECORD_LDAP_BIND_DN=jukecord@corp.example.com
JUKECORD_LDAP_BIND_PASSWORD=<the service account's password>
JUKECORD_LDAP_BASE_DN=OU=People,DC=corp,DC=example,DC=com
JUKECORD_LDAP_USER_FILTER=(sAMAccountName={username})
JUKECORD_LDAP_NESTED_GROUPS=yes
JUKECORD_LDAP_ADMIN_GROUPS=CN=Music Admins,OU=Groups,DC=corp,DC=example,DC=com
JUKECORD_LDAP_CONTROL_GROUPS=CN=DJs,OU=Groups,DC=corp,DC=example,DC=com
JUKECORD_LDAP_READ_GROUPS=*
```

- A domain controller that requires LDAP signing (Samba does by default) takes passwords over an encrypted connection
  only: `ldaps://`, or `ldap://` with `JUKECORD_LDAP_STARTTLS=yes`. Its certificate is usually signed by the domain's
  own authority. `JUKECORD_LDAP_CA_FILE` names that authority's certificate for the directory alone, or
  `JUKECORD_CA_FILE` for every connection ([your own certificate authorities](#your-own-certificate-authorities));
  with Compose the file goes into the volume, readable:
  `chmod 644 corp-ca.pem && docker compose cp corp-ca.pem jukecord:/data/corp-ca.pem`.
- A right password that Active Directory refuses (expired, to be changed first, or the account turned off, expired or
  locked) gets the answer a wrong one gets, so the form tells nobody which accounts exist. The log says why: `a
  directory login did not go through`, with `reason=expired` or `reason=disabled`.
- `JUKECORD_LDAP_NESTED_GROUPS` is Active Directory's rule; OpenLDAP answers it with no groups at all.

`./jukecord auth test-ldap` connects, binds as the service account and reads the base DN;
`./jukecord auth test-ldap mina` also finds that person and says their groups and the level those give, without their
password.

## Your own certificate authorities

A database, a Redis or Valkey, an identity provider or a directory whose certificate a private authority signed (a
company's, a cluster's, your own) is reached once jukecord trusts that authority. `JUKECORD_CA_FILE` names a PEM file
with the certificates of one or more authorities, and every TLS connection jukecord makes then trusts them besides the
ones Node.js ships with. The file is read when jukecord starts, so a change applies at the next start. `jukecord db`
trusts the same file, wherever it was set (the environment, or the page's `settings.json`).

- **The panel**, in one process: **Settings**, **Certificate authorities**, **Add authorities** takes a PEM pasted or
  from a file and checks it, and the area's details show each certificate in it: whom it names, who signed it, until
  when. A private key is refused. A test on the page that meets a certificate jukecord does not trust offers a place
  for its authority, saved with the change it tested. jukecord keeps it as a file of the data folder that only its
  user may read (0600), names that file in `settings.json` and trusts it after a restart.
  `jukecord settings ca import ca.pem` does the same, `jukecord settings ca` shows what is trusted, and
  `jukecord settings ca remove` puts it away.
- **Docker Compose**: the file goes into the volume, readable, before the first start too (`docker compose create`
  makes jukecord's container and its volume without starting it, and changes nothing after a start):
  `chmod 644 ca.pem && docker compose create jukecord && docker compose cp ca.pem jukecord:/data/ca.pem`, then
  `JUKECORD_CA_FILE=/data/ca.pem` in `.env` and `./jukecord up`.
- **The Compose split**: the file goes in `deploy/split/ca/`, which the core and every edge mount at
  `/run/jukecord-ca` (an edge's data folder lasts only as long as its container), and
  `JUKECORD_CA_FILE=/run/jukecord-ca/ca.pem` in the checkout's `.env`.
- **The release's programs**: `JUKECORD_CA_FILE=/path/to/ca.pem` in the folder's `.env`. Node.js's own
  `NODE_EXTRA_CA_CERTS` has no effect from that file.
- **Kubernetes**: the chart's `ca` ([Kubernetes](KUBERNETES.md#your-own-certificate-authorities)).

A connection given an authority of its own trusts that one alone: the database's `sslrootcert=` and the directory's
`JUKECORD_LDAP_CA_FILE`. yt-dlp and FFmpeg are programs of their own and trust what their builds trust. The start's
first log line and `./jukecord doctor` say what was added:
`1 extra authority from /data/ca.pem, besides Node's own`.

## Split into services

jukecord runs as one process by default, which suits a group of friends. The same image can also run as one **core**
and any number of **edges**:

- **The core**, exactly one: Discord's gateway and voice, every server's player and queue, the media and its cache
  (the one volume), the daily backup and the alerts.
- **An edge**, as many as you like: the panel, the API, the live updates, the logins, and the browsers' audio, which it
  streams from the core.

They share a PostgreSQL or MySQL/MariaDB database (a SQLite file belongs to one process) and a Redis or Valkey server
(Redis 6.2 or newer). That server carries the bus between them, each change the core announces and each command an
edge sends it, and the shared cache: the rate limits, the login links, the logins under way through SSO, the
searches. Edges come and go while the core plays on: one restarted or drained leaves the others serving. The core
stays one, since a bot token holds one Discord connection: restarting it pauses the music as restarting one process
does, and the panels reconnect to the new one by themselves.

| Setting                                 | For           | What it is                                                                                        |
| :-------------------------------------- | :------------ | :------------------------------------------------------------------------------------------------ |
| `JUKECORD_ROLE`                         | every service | `core` or `edge` (`all`, one process, by default)                                                 |
| `JUKECORD_DATABASE_URL`                 | every service | the database they share, on a server                                                              |
| `JUKECORD_BUS_URL` (or `_FILE`)         | every service | the Redis or Valkey server: `redis://valkey:6379`, `rediss://` for TLS, a password in the address |
| `JUKECORD_CACHE_URL` (or `_FILE`)       | every service | the shared cache, on the bus's server unless this names another                                   |
| `JUKECORD_KEY_PREFIX`                   | every service | what jukecord's keys and channels go under (`jukecord`), so several jukecords share one server    |
| `JUKECORD_INTERNAL_SECRET` (or `_FILE`) | every service | the secret the core and its edges share, 32 characters or more                                    |
| `JUKECORD_INTERNAL_PORT`                | the core      | its port for the edges, the audio and the covers (`8796`)                                         |
| `JUKECORD_CORE_URL`                     | an edge       | where that port is (`http://core:8796`)                                                           |

The core's `JUKECORD_PORT` answers `/healthz`, `/readyz` and `/metrics` only, and its internal port only requests that
carry the secret; an edge's `JUKECORD_PORT` is the panel's. One process may keep its cache on Redis or Valkey too, with
`JUKECORD_CACHE_URL` alone: the searches and the matches of other services' links then outlast a restart.

In a split, what `settings.json` would hold (where each service listens, the database's and the bus's addresses, the
secrets, the certificate authorities) comes from each service's environment only, and the **Settings** page shows it
locked. The other settings are saved in the database the services share, and each change reaches every service.

A Redis or Valkey of your own wants a memory limit with `maxmemory-policy allkeys-lfu`, as the Compose split's Valkey
has (256 MB): when it is full, the least often used keys go first, so a flood of keys each used once cannot push out a
name's failed-login count, which every try adds to, or the core's lease, renewed every few seconds. Under
`allkeys-lru` such a flood pushed the count out: 50,000 one-off keys did, in 2 MB.

### A split with Docker Compose

`deploy/split/compose.yaml` runs a core, two edges, PostgreSQL, Valkey, and Caddy in front, which spreads browsers
over the edges. In the checkout, the split's own settings come from their example:

```bash
cp deploy/split/split.env.example deploy/split/.env
```

Set `JUKECORD_DB_PASSWORD` and `JUKECORD_INTERNAL_SECRET` in it (`openssl rand -hex 32` makes each), and `TZ` to this
machine's time zone (`Europe/Berlin`, say; `timedatectl show -p Timezone --value` gives it on Linux), which the split
does not take by itself as `./jukecord` does: without it the times and the daily backup's hour are UTC. Then start the
split and make a login link:

```bash
docker compose -f deploy/split/compose.yaml up -d --build
docker compose -f deploy/split/compose.yaml exec edge1 jukecord link
```

- Every service reads jukecord's settings from the checkout's `.env`, the one process's own, so a jukecord that grows
  into services keeps them. `deploy/split/.env` has the split's own: the two secrets, the port, the image. In
  `deploy/split` itself, a plain `docker compose` finds `compose.yaml` and that `.env`.
- Only the front is published, on `JUKECORD_BIND` and `JUKECORD_PORT` (127.0.0.1:8795).
- A released image (`JUKECORD_IMAGE` in `deploy/split/.env`) is pulled, never built: start the split, and take a newer
  one, with `pull`, then `up -d`, without `--build`. A pull that fails says why. With `--build`, or when `up -d` cannot
  pull the image, Compose stops at once, naming `JUKECORD_IMAGE-is-a-released-image-pulled-not-built`, rather than
  build this checkout under the release's name.
- With MySQL in place of PostgreSQL, every command also takes `-f deploy/split/compose.mysql.yaml`.
- The `jukecord` command runs in an edge: `docker compose -f deploy/split/compose.yaml exec edge1 jukecord status`.
  `./jukecord` is the one process's front door.

A one-process jukecord's data moves in before the split's first start, from a backup made while it runs: whatever
its database (the volume's SQLite file, or a server it was moved to from the panel), and whatever its project's name.
The split's `deploy/split/.env` is set up first, `TZ` included, as above. The split's image is its own
(`jukecord-split-jukecord:local`), built here first; a released one is pulled in its place (`pull` for `build`). The
copy runs in the core's place, into the split's database, once the database answers (`--wait`); `./jukecord backup`
prints the backup's whole path, in `./backups`:

```bash
./jukecord backup
./jukecord down
docker compose -f deploy/split/compose.yaml build
docker compose -f deploy/split/compose.yaml up -d --wait database
docker compose -f deploy/split/compose.yaml run --rm --no-deps -T --entrypoint sh core -c 'cat > /data/restore.db' < backups/jukecord-<time>.db
docker compose -f deploy/split/compose.yaml run --rm --no-deps core jukecord db copy sqlite:/data/restore.db
docker compose -f deploy/split/compose.yaml run --rm --no-deps --entrypoint rm core /data/restore.db
docker compose -f deploy/split/compose.yaml up -d
```

`exec edge1 jukecord backup` makes a backup in the core's volume (the core makes it), as `JUKECORD_BACKUP_AT` does
every day; `docker compose -f deploy/split/compose.yaml cp core:/data/backups/<file> .` copies one out. To put one
back, stop what writes to the database, bring the file in as jukecord's own user (a file copied in with `cp` keeps
this machine's owner, which that user cannot read), copy it into the database, and start again:

```bash
docker compose -f deploy/split/compose.yaml stop core edge1 edge2
docker compose -f deploy/split/compose.yaml run --rm --no-deps -T --entrypoint sh core -c 'cat > /data/restore.db' < jukecord-<time>.db
docker compose -f deploy/split/compose.yaml run --rm --no-deps core jukecord db copy sqlite:/data/restore.db --replace
docker compose -f deploy/split/compose.yaml run --rm --no-deps --entrypoint rm core /data/restore.db
docker compose -f deploy/split/compose.yaml up -d
```

A backup still in the core's `/data/backups` needs no copying in or removing: the copy takes it from there
(`sqlite:/data/backups/<file>`). On Kubernetes, the chart's `mode: split` runs the same
([Kubernetes](KUBERNETES.md#split-into-services)).

## Monitoring

### Metrics

`/metrics` answers in Prometheus's text format, or in OpenMetrics when asked for it: the players by state, the queues,
the fetches and the media cache, the HTTP answers and their times, the live connections, the database's statements and
connections, the shared cache, the logins, Discord's gateway, the bus between services, and the process's and Node.js's
own figures ([every family](API.md#metrics)).

It needs no login, so jukecord answers it only to a scraper on this machine or its private network that asks
directly: a request that came through a reverse proxy (it carries a header a proxy adds: `X-Forwarded-For`,
`Forwarded`, `X-Real-IP`, `Via`, `X-Forwarded-Host` or `X-Forwarded-Proto`), or from a public address, gets a 404. A
Prometheus elsewhere shows a token instead:

```bash
JUKECORD_METRICS_TOKEN=<openssl rand -hex 32>
```

```yaml
scrape_configs:
  - job_name: jukecord
    static_configs:
      - targets: ["jukecord.example.internal:8795"]
    authorization:
      credentials_file: /etc/prometheus/jukecord-metrics-token
```

A request that shows the right token is let in from anywhere, one with a wrong token gets a 401, and one with none
falls back to the address rule. The token is one word of 16 characters or more; `JUKECORD_METRICS_TOKEN_FILE` reads it
from a file.

### Readiness, health and logs

`/healthz` answers 200 while the process runs. `/readyz` says, part by part, whether jukecord can serve:

```json
{
  "ready": true,
  "discord": false,
  "parts": {
    "database": { "state": "ok", "required": true, "kind": "postgres" },
    "bus": { "state": "ok", "required": true, "kind": "in-process" },
    "cache": { "state": "ok", "required": true, "kind": "memory" },
    "ffmpeg": { "state": "ok", "required": false },
    "yt-dlp": { "state": "ok", "required": false }
  }
}
```

It answers 503 while a required part does not work: the database, the bus, the shared cache, and for an edge its core.
Discord and the media programs are reported without deciding it, so the panel still loads and says what is wrong.

`JUKECORD_LOG_FORMAT=json` writes the console's lines as JSON, one object a line, for a log shipper (Loki,
Elasticsearch, CloudWatch); the log files in the data folder are JSON either way.

### Prometheus and Grafana beside jukecord

`deploy/monitoring` runs both with Compose, beside a running jukecord:

```bash
cd deploy/monitoring
docker compose up -d
```

- Grafana opens on jukecord's dashboard at http://127.0.0.1:3000 (anyone on this machine may look; log in as `admin`,
  password `admin` the first time, to change anything), and Prometheus is at http://127.0.0.1:9090 with jukecord's
  alert rules loaded.
- Both join jukecord's Compose network and scrape it there, from a private address, so no metrics token is needed. A
  jukecord under another project name is reached with `JUKECORD_NETWORK=<project>_default`; `GRAFANA_PORT` and
  `PROMETHEUS_PORT` move the two ports.
- For the Compose split: `JUKECORD_NETWORK=jukecord-split_default`, and in `prometheus.yml` the targets
  `["core:8795", "edge1:8795", "edge2:8795"]`.
- `docker compose down` stops them; their data stays in two volumes until `docker compose down -v`.

The dashboard (`grafana-dashboard.json`) imports into a Grafana of your own: it asks which Prometheus to read, then
which jukecord jobs and instances. The rules (`alerts.yaml`) load into a Prometheus with `rule_files`, or into a
PrometheusRule for the Prometheus Operator:

| Alert                           | Fires when                                                                             |
| :------------------------------ | :------------------------------------------------------------------------------------- |
| `JukecordDown`                  | Prometheus has not scraped jukecord for five minutes                                   |
| `JukecordNotReady`              | `/readyz` has answered 503 for five minutes                                            |
| `JukecordDiscordDisconnected`   | the bot has been away from Discord for ten minutes                                     |
| `JukecordFetchFailuresClimbing` | most of the last half hour's fetches failed, five at least                             |
| `JukecordCacheFull`             | the media cache is over its limit, or the disk under it has less than 1 GiB free       |
| `JukecordEventLoopStalling`     | jukecord has been behind for a quarter of the time for five minutes                    |
| `JukecordNoEdges`               | a split's core has heard from no edge for ten minutes                                  |
| `JukecordCoreNotAnswering`      | most of an edge's commands to the core went unanswered in ten minutes, twenty at least |

## Everyday use

| To                   | With Docker Compose                                                        | With the release's programs                                                 |
| :------------------- | :------------------------------------------------------------------------- | :-------------------------------------------------------------------------- |
| Start                | `./jukecord up`                                                            | `./jukecord start` (or `up`), in a terminal of its own                      |
| Open the panel       | `./jukecord open`                                                          | the same                                                                    |
| See how it runs      | `./jukecord status`, and `./jukecord doctor` to check every part           | the same                                                                    |
| Read the log         | `./jukecord logs`, or the **Log** page in the panel                        | the same; the console is in the terminal it runs in                         |
| Change a setting     | the panel's **Settings** page, or `./jukecord settings set <name> <value>` | the same, or `.env` and a restart                                           |
| Back up the database | `./jukecord backup`, into `./backups`                                      | `./jukecord backup`, into the data folder's `backups`                       |
| Put a backup back    | `./jukecord restore <file>`                                                | `./jukecord restore <file>`, once jukecord is stopped                       |
| Update               | `./jukecord backup && git pull && ./jukecord update`                       | back up, stop it, then a newer release beside it ([above](#without-docker)) |
| Stop                 | `./jukecord down`; the data stays                                          | `./jukecord down`, or Ctrl+C where it runs; the data stays                  |
| Start over           | `./jukecord down -v`: the data volume goes too; the next `up` starts empty | stop it, and move the data folder away                                      |

Any other word goes to the `jukecord` command: `./jukecord np`, `./jukecord add <address or words>`
([the jukecord command](README.md#the-jukecord-command)); `stop` among them stops the music. On Kubernetes it runs
through `kubectl exec`.

## Updating

```bash
./jukecord backup && git pull && ./jukecord update
```

- With `JUKECORD_IMAGE` set to a version, set the new version's tag first.
- The image a checkout builds is named for its Compose project, `jukecord-jukecord:local` (a second copy's with its
  name in front), and `./jukecord up` builds it again, saying so, when the one under that name is from another version
  or revision (after a `git pull` without `update`, say). Before 0.5.0 every copy built and ran `jukecord:local`, so an
  update in one copy changed what another ran: `docker image rm jukecord:local` removes it once no older copy runs it.
- The database moves to a newer schema by itself on the first start of a newer jukecord. A SQLite database is copied
  first, as it was, into the data folder's `backups` (`jukecord-before-schema-<n>-<time>.db`, under that name once it is
  whole), and the start says so; a database server is not copied by jukecord: back it up first (`./jukecord backup`, or
  its own dump). A database server is moved under a lock, so the services of a split starting at once wait for the
  first.
- An older jukecord refuses a database a newer one has written: to go back, restore the backup made before the update.
  In a split, every service runs the same version.

## Backups

`./jukecord backup` writes a consistent copy of the database while the music and the panel go on, however big the
database, and prints its whole path; when it cannot, it says why and ends with the jukecord command's
[exit code](README.md#the-jukecord-command). The media cache stays out: tracks are fetched again when played. The
settings saved in the database come with it, and `settings.json` does not, since it holds the secrets: to carry those,
copy that file of the data folder too. To put one back:

```bash
./jukecord restore backups/jukecord-<time>.db
```

- It stops jukecord, puts the copy back and starts it again, also after `./jukecord down`.
- A relative name counts from the folder the command is typed in; the whole path that `backup` printed works from
  anywhere.
- The database it replaces stays in the volume as `jukecord.db.before-restore-<time>`.
- A file that is not a whole jukecord backup (another file, or a backup cut short) is refused before anything stops,
  whatever its size.

With the release's programs (and from source, `node src/cli/main.ts restore`), stop jukecord (`./jukecord down`, or
Ctrl+C where it runs), then:

```bash
./jukecord restore ~/.local/share/jukecord/backups/jukecord-<time>.db
```

It checks the file whole first, and is refused while jukecord runs on the data folder. The database it replaces stays
beside it, as `jukecord.db.before-restore-<time>` (on a database server, `jukecord-before-restore-<time>.db` in the
data folder); a jukecord started meanwhile waits for it to end.

### On a database server

A backup of PostgreSQL or MySQL/MariaDB is a SQLite file of the whole database too, read as one moment's view, so any
backup goes back into any kind of database. The server's own tools (`pg_dump`, `mysqldump`, a hosted database's
snapshots) work beside it.

- With `JUKECORD_DATABASE_URL` in `.env`, `./jukecord restore <file>` copies the backup into that database in one
  transaction, all of it or nothing. What the database held is saved in the volume first, as
  `jukecord-before-restore-<time>.db`.
- With the release's programs, stop jukecord, and `./jukecord restore <file>` does the same: what the database holds
  is saved in the data folder first, and the backup goes in in one transaction.
- On Kubernetes, [backup and restore](KUBERNETES.md#backup-and-restore) has both kinds.

### Every day

`JUKECORD_BACKUP_AT=04:30` in `.env`, then `./jukecord up`, makes a backup every day at that time in this machine's
time zone (`TZ` in `.env` sets another), or on the first start after that time on a day without one. The volume's
`backups` folder keeps the newest `JUKECORD_BACKUP_KEEP` (7) of jukecord's own, `jukecord-<time>.db`; a file put there
under another name is left alone and not counted. `./jukecord doctor` says how old the newest backup is and how big
the database is; a failed one is in the log and the alerts channels. To copy one out of the volume:

```bash
docker compose cp jukecord:/data/backups/<file> .
```
