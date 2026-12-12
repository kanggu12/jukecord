# jukecord without the internet

For hosts whose machine or cluster cannot reach the internet: what still works, and how to bring the image, the chart
and the data in.

| Works                                                  | Needs the internet                                             |
| :----------------------------------------------------- | :------------------------------------------------------------- |
| the panel, the API and the `jukecord` command          | adding new tracks (yt-dlp asks the site)                       |
| playing tracks already in the media cache, in browsers | Discord: the bot, voice, slash commands, Discord login         |
| the queue, history, playlists and statistics           | thumbnails and avatars (they come from the sites)              |
| the host's login links                                 | checking for a newer yt-dlp (`doctor` says it could not check) |

A network whose only way out is a proxy is not without the internet: give jukecord the proxy
([behind a proxy](INSTALL.md#behind-a-proxy)). Without a bot token jukecord runs browser-only and needs no Discord at
all, which is also how its tests run. A database
server, Redis or Valkey, and an identity provider or directory for logins all work on your own network, without the
internet.

## A program from the release

A release's program for the machine ([without Docker](INSTALL.md#without-docker)) carries its Node.js, FFmpeg and
yt-dlp. Download it on a machine with access and check it against the release's checksums:

```bash
curl -fLO https://github.com/kanggu12/jukecord/releases/download/v0.7.3/jukecord-0.7.3-linux-arm64.tar.gz
curl -fLO https://github.com/kanggu12/jukecord/releases/download/v0.7.3/jukecord-0.7.3-checksums.txt
sha256sum -c --ignore-missing jukecord-0.7.3-checksums.txt
```

On macOS, `shasum -a 256` takes the place of `sha256sum`. Carry it over, and unpack and start it on the other machine:

```bash
tar -xzf jukecord-0.7.3-linux-arm64.tar.gz && cd jukecord-0.7.3-linux-arm64 && ./jukecord start
```

## Building the image without the internet

The build downloads the Node base image, FFmpeg's source and the libraries it is built with, the npm packages and
yt-dlp's release. Build on a machine with access, and carry the image over with a copy of this repository:

```bash
docker build -f deploy/docker/Dockerfile -t jukecord-jukecord:local .
docker save jukecord-jukecord:local | gzip > jukecord.tar.gz
```

On the other machine, in the copy of the repository:

```bash
gunzip -c jukecord.tar.gz | docker load
./jukecord up
```

`compose.yaml` names the image `jukecord-jukecord:local` (a second copy's has its `COMPOSE_PROJECT_NAME` in front),
so `./jukecord up` runs the loaded image without building it, as long as it is the version of the copy here.

A released image works the same way: `docker pull ghcr.io/kanggu12/jukecord:0.7.3` where there is access, save and
load it as above, and set `JUKECORD_IMAGE=ghcr.io/kanggu12/jukecord:0.7.3` in `.env`. The image is built for amd64 and
arm64; for a machine of the other kind, pull it with `--platform linux/arm64` (or `linux/amd64`).

## On Kubernetes without the internet

Fetch the chart and the image where there is access:

```bash
helm pull oci://ghcr.io/kanggu12/charts/jukecord --version 0.7.3
docker pull ghcr.io/kanggu12/jukecord:0.7.3
docker save ghcr.io/kanggu12/jukecord:0.7.3 | gzip > jukecord-image.tar.gz
```

Then, inside, where the cluster's registry is, put the image in that registry and install the chart:

```bash
gunzip -c jukecord-image.tar.gz | docker load
docker tag ghcr.io/kanggu12/jukecord:0.7.3 registry.example.internal/jukecord:0.7.3
docker push registry.example.internal/jukecord:0.7.3
helm install jukecord ./jukecord-0.7.3.tgz -n jukecord --create-namespace \
  --set image.repository=registry.example.internal/jukecord
```

## A split, a database and monitoring

The drivers for PostgreSQL, MySQL/MariaDB and Redis/Valkey are inside jukecord's image and programs already. What the
Compose files run beside jukecord (PostgreSQL or MySQL, Valkey and Caddy for the split; Prometheus and Grafana for
monitoring) are images of their own, each pinned by version and digest in its file. Listed, pulled and saved where there
is access, in the checkout (the split's list needs its `deploy/split/.env` made first):

```bash
(docker compose -f deploy/split/compose.yaml config --images
  docker compose -f deploy/split/compose.yaml -f deploy/split/compose.mysql.yaml config --images
  docker compose -f deploy/monitoring/compose.yaml config --images) | grep -v '^jukecord' | sort -u > jukecord-services.txt
xargs -n 1 docker pull < jukecord-services.txt
xargs docker save < jukecord-services.txt | gzip > jukecord-services.tar.gz
```

And loaded on the other machine as jukecord's image is:

```bash
gunzip -c jukecord-services.tar.gz | docker load
```

The split runs jukecord's image under a name of its own, `jukecord-split-jukecord:local` (a second split's with its
`COMPOSE_PROJECT_NAME` in front), which the image loaded above takes too; the split then starts with `up -d`, without
`--build`, which would need the internet:

```bash
docker tag jukecord-jukecord:local jukecord-split-jukecord:local
docker compose -f deploy/split/compose.yaml up -d
```

## Moving the data

The data is one folder: `/data` in the container, the `jukecord_jukecord-data` volume with Compose. `./jukecord backup`
makes a copy of the database to carry, a SQLite file whatever the database is; the cache can stay behind, since tracks
are fetched again when played.
