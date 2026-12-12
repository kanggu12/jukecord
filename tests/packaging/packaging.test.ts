/**
 * What ships around the code: one version everywhere, the changelog, the API document, the image's pins, the
 * Compose file, the chart, the workflows, the front door and the settings examples. The chart is linted, rendered and
 * validated with helm and kubeconform when they are installed (CI installs both).
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import { LIVE_ACTIONS, PANEL_ACTIONS } from '../../panel/src/api.ts';
import { withTable } from '../../scripts/api-doc.ts';
import { notesFor } from '../../scripts/release-notes.ts';
import { withSettingsTable } from '../../scripts/settings-doc.ts';
import { ACTIONS } from '../../src/app/actions.ts';
import { COMMANDS } from '../../src/cli/commands.ts';
import { DEPLOYMENT_VARIABLES, KNOWN_VARIABLES } from '../../src/settings/definitions.ts';
import { VERSION } from '../../src/version.ts';

const read = (file: string) => fs.readFileSync(file, 'utf8');

// Whether a program is on the PATH.
function have(program: string): boolean {
  try {
    execFileSync(program, ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('versions', () => {
  it('names one version in src/version.ts, package.json and the chart', () => {
    assert.match(VERSION, /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/);
    assert.equal((JSON.parse(read('package.json')) as { version: string }).version, VERSION);
    const chart = read('deploy/helm/jukecord/Chart.yaml');
    assert.match(chart, new RegExp(`^version: ${VERSION.replace(/\./g, '\\.')}$`, 'm'));
    assert.match(chart, new RegExp(`^appVersion: "${VERSION.replace(/\./g, '\\.')}"$`, 'm'));
    // The image Artifact Hub scans is this version's.
    assert.match(chart, new RegExp(`^ {6}image: ghcr\\.io/kanggu12/jukecord:${VERSION.replace(/\./g, '\\.')}$`, 'm'));
  });

  it('has notes for the version in CHANGELOG.md, or an Unreleased section on its way to it', () => {
    const changelog = read('CHANGELOG.md');
    assert.ok(notesFor(changelog, VERSION) ?? notesFor(changelog, 'Unreleased'), 'no notes for this version');
    // The parser takes one section and stops at the next.
    assert.equal(notesFor('## [1.0.0] - 2026-01-01\n\n- a\n\n## [0.9.0]\n\n- b\n', '1.0.0'), '- a');
    assert.equal(notesFor('## [1.0.0]\n\n## [0.9.0]\n- b\n', '1.0.0'), null);
  });
});

describe('documents', () => {
  it('has an API document whose operations table matches the API', () => {
    const document = read('docs/API.md');
    assert.equal(withTable(document), document, 'docs/API.md is out of date: node scripts/api-doc.ts');
  });

  it('lists in the settings examples only settings jukecord knows', () => {
    // Every name of the settings table (and its _FILE twins, and the two Compose reads).
    for (const example of ['.env.example', 'deploy/bundle/env.example']) {
      for (const name of read(example).match(/^JUKECORD_[A-Z_]+(?==)/gm) ?? []) {
        assert.ok(KNOWN_VARIABLES.includes(name), `${name} in ${example} is not a setting`);
      }
    }
  });

  it('documents every setting jukecord reads (the guide’s table is made from the settings table)', () => {
    const guide = read('docs/README.md');
    assert.equal(withSettingsTable(guide), guide, 'docs/README.md is out of date: node scripts/settings-doc.ts');
    // The two read by compose.yaml only are in INSTALL.md.
    for (const name of KNOWN_VARIABLES.filter((setting) => !DEPLOYMENT_VARIABLES.includes(setting))) {
      assert.ok(guide.includes(name), `${name} is missing from the settings table in docs/README.md`);
    }
    for (const name of DEPLOYMENT_VARIABLES) assert.ok(read('docs/INSTALL.md').includes(name), name);
  });

  it('links only to files that exist', () => {
    for (const file of [
      'README.md',
      ...fs
        .readdirSync('docs')
        .filter((name) => name.endsWith('.md'))
        .map((name) => `docs/${name}`),
    ]) {
      for (const match of read(file).matchAll(/\]\(((?!https?:|#|mailto:)[^)#\s]+)(#[^)]*)?\)/g)) {
        const target = path.join(path.dirname(file), match[1] ?? '');
        assert.ok(fs.existsSync(target), `${file} links to ${match[1]}, which is not there`);
      }
    }
  });
});

describe('the image', () => {
  const dockerfile = read('deploy/docker/Dockerfile');

  it('pins its base by digest in FROM lines, where Dependabot reads it, and yt-dlp by version and checksum', () => {
    // The base stage and the two stages made on the build machine (for its own processor) name the same image.
    const bases = [...dockerfile.matchAll(/^FROM (?:--platform=\$BUILDPLATFORM )?(node:\S+) AS ([\w-]+)$/gm)];
    assert.deepEqual(
      bases.map((match) => match[2]),
      ['base', 'jukecord-panel', 'jukecord-source'],
    );
    assert.match(bases[0]?.[1] ?? '', /^node:26-[a-z-]+@sha256:[0-9a-f]{64}$/);
    for (const stage of bases.slice(1))
      assert.equal(stage[1], bases[0]?.[1], `the ${stage[2]} stage builds on another base`);
    // Every other stage starts from the base stage, so one line sets the base for all of them.
    for (const match of dockerfile.matchAll(/^FROM (?!node:|--platform)(\S+) AS [\w-]+$/gm))
      assert.equal(match[1], 'base');
    // Every stage with steps of its own has jukecord in its name, which the build-cache advice filters on.
    for (const match of dockerfile.matchAll(/^FROM .* AS ([\w-]+)$/gm)) {
      if (match[1] !== 'base') assert.match(match[1] ?? '', /^jukecord(-[a-z]+)?$/);
    }
    assert.match(dockerfile, /^ARG YTDLP_VERSION=\d{4}\.\d{2}\.\d{2}$/m);
    assert.match(dockerfile, /^ARG YTDLP_SHA256_AMD64=[0-9a-f]{64}$/m);
    assert.match(dockerfile, /^ARG YTDLP_SHA256_ARM64=[0-9a-f]{64}$/m);
    assert.match(dockerfile, /sha256sum -c -/);
    assert.doesNotMatch(dockerfile, /:latest\b/);
  });

  it('runs as a fixed non-root user with a health check, and carries the panel and the command', () => {
    assert.match(dockerfile, /^USER 10001:10001$/m);
    assert.match(dockerfile, /^HEALTHCHECK --interval=60s /m);
    assert.match(dockerfile, /COPY --from=jukecord-panel (--chmod=\S+ )?\/app\/panel\/dist \.\/panel\/dist/);
    assert.match(dockerfile, /\/usr\/local\/bin\/jukecord/);
  });

  it('carries its source as JavaScript, and starts nothing that would have its types taken out', () => {
    // The stage that takes the types out has the script and the source, and nothing else to wait for.
    const start = dockerfile.indexOf(' AS jukecord-source\n');
    const stage = dockerfile.slice(start, dockerfile.indexOf('\nFROM ', start));
    assert.deepEqual(stage.match(/^COPY .+$/gm), ['COPY scripts/strip-types.ts ./scripts/', 'COPY src ./src']);
    assert.match(stage, /node --disable-warning=ExperimentalWarning scripts\/strip-types\.ts src js$/m);
    // What runs gets that stage's output where the source is in a checkout, and the checkout's .ts files stay out.
    const runtime = dockerfile.slice(dockerfile.indexOf(' AS jukecord\n'));
    assert.match(runtime, /^COPY --from=jukecord-source --chmod=u=rwX,go=rX \/app\/js \.\/src$/m);
    assert.doesNotMatch(runtime, /^COPY (?!--from=).*\bsrc\b/m);
    // The server and the jukecord command are the .js files; no instruction names a .ts one.
    assert.match(runtime, /^CMD \["node", "--disable-warning=ExperimentalWarning", "src\/main\.js"\]$/m);
    assert.match(runtime, /exec node --disable-warning=ExperimentalWarning \/app\/src\/cli\/main\.js "\$@"/);
    const instructions = runtime
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .join('\n');
    assert.doesNotMatch(instructions, /\.ts\b/);
    assert.ok(fs.existsSync('src/main.ts') && fs.existsSync('src/cli/main.ts'));
  });

  it('copies its own files readable and not executable, and keeps no npm and no setuid program', () => {
    // The symbolic mode needs a newer Dockerfile frontend than the octal one; X is execute for folders only.
    assert.match(dockerfile, /^# syntax=docker\/dockerfile:1\n/);
    assert.doesNotMatch(dockerfile, /--chmod=0?7/);
    assert.equal(dockerfile.match(/^COPY (--from=[\w-]+ )?--chmod=u=rwX,go=rX /gm)?.length, 3);
    assert.match(
      dockerfile,
      /rm -rf \/usr\/local\/lib\/node_modules\/npm \/usr\/local\/bin\/npm \/usr\/local\/bin\/npx/,
    );
    assert.match(dockerfile, /find \/ -xdev -type f -perm \/6000 -exec chmod a-s \{\} \+/);
  });

  it('declares what changes with a release after the steps a release takes from the cache, and labels it fully', () => {
    // A build argument declared before a RUN is part of its cache key, so the release's version comes last.
    const lastRun = dockerfile.lastIndexOf('\nRUN ');
    for (const line of ['ARG VERSION=', 'ARG REVISION=', 'LABEL org.opencontainers.image.title=']) {
      assert.ok(dockerfile.indexOf(`\n${line}`) > lastRun, `${line} comes before a RUN`);
    }
    // A pinned version comes after the tools its stage installs, so a bump takes those from the cache.
    for (const [stage, pin] of [
      ['jukecord-ytdlp', 'YTDLP_VERSION'],
      ['jukecord-ffmpeg', 'FFMPEG_VERSION'],
    ]) {
      const from = dockerfile.indexOf(`AS ${stage}\n`);
      assert.ok(dockerfile.indexOf('apt-get install', from) < dockerfile.indexOf(`ARG ${pin}=`, from), stage);
    }
    for (const label of ['url', 'documentation', 'source', 'licenses', 'version', 'revision'])
      assert.match(dockerfile, new RegExp(`org\\.opencontainers\\.image\\.${label}=`));
    // What only the release knows: when, and on which base; the index of both architectures gets annotations.
    const release = read('.github/workflows/release.yml');
    for (const label of ['created', 'base\\.name', 'base\\.digest'])
      assert.match(release, new RegExp(`org\\.opencontainers\\.image\\.${label}=\\$\\{\\{ steps\\.v\\.outputs\\.`));
    for (const annotation of ['description', 'source'])
      assert.match(release, new RegExp(`--annotation "index:org\\.opencontainers\\.image\\.${annotation}=`));
  });

  it("copies into the panel's stage every file from outside panel/ that the panel imports", () => {
    // The panel's sources, then every file their relative imports reach, and those files' own imports in turn.
    // Type-only imports are left out: esbuild drops them without opening the file.
    const imports =
      /^\s*(?:import|export)\s+(?!type\s)(?:[^'"]*?\sfrom\s+)?['"](\.{1,2}\/[^'"]+)['"]|\bimport\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/gm;
    const pending = fs
      .readdirSync('panel/src', { recursive: true })
      .map(String)
      .filter((name) => name.endsWith('.ts'))
      .map((name) => path.join('panel/src', name));
    const seen = new Set<string>();
    const outside = new Set<string>();
    for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
      if (seen.has(file)) continue;
      seen.add(file);
      for (const match of read(file).matchAll(imports)) {
        const target = path.join(path.dirname(file), match[1] ?? match[2] ?? '');
        if (!target.startsWith(`panel${path.sep}`)) outside.add(target);
        if (fs.existsSync(target)) pending.push(target);
      }
    }
    // What the stage copies from the build context to the same place under its working folder, which is where a
    // relative import from panel/ looks for it.
    const start = dockerfile.indexOf(' AS jukecord-panel\n');
    const stage = dockerfile.slice(start, dockerfile.indexOf('\nFROM ', start));
    const copied: string[] = [];
    for (const match of stage.matchAll(/^COPY ((?:--\S+ )*)(.+)$/gm)) {
      if ((match[1] ?? '').includes('--from=')) continue;
      const parts = (match[2] ?? '').trim().split(/\s+/);
      const destination = parts.pop() ?? '';
      for (const source of parts) {
        // Several sources, or a destination ending in /, put each source into that folder under its own name.
        const into =
          parts.length > 1 || destination.endsWith('/') ? path.join(destination, path.basename(source)) : destination;
        if (path.normalize(into) === path.normalize(source)) copied.push(path.normalize(source));
      }
    }
    for (const file of outside) {
      assert.ok(
        copied.some((source) => file === source || file.startsWith(`${source}${path.sep}`)),
        `the panel imports ${file}, which the Dockerfile's panel stage does not copy (COPY ${file} ./${path.dirname(file)}/)`,
      );
    }
  });

  it('names jukecord first in each step of the stages that only build, which the build-cache advice filters on', () => {
    for (const stage of ['jukecord-ytdlp', 'jukecord-ffmpeg', 'jukecord-deps', 'jukecord-panel', 'jukecord-source']) {
      const start = dockerfile.indexOf(` AS ${stage}\n`);
      // The stage's instructions, each with its continuation lines joined and its comment lines left out.
      const instructions = dockerfile
        .slice(start, dockerfile.indexOf('\nFROM ', start))
        .split('\n')
        .filter((line) => !/^\s*#/.test(line))
        .join('\n')
        .replace(/\\\n/g, ' ')
        .split('\n');
      for (const run of instructions.filter((line) => line.startsWith('RUN '))) {
        assert.match(run, /^RUN (?:set -eu; +)?echo "jukecord: /, `${stage}: ${run.slice(0, 80)}`);
      }
    }
  });

  it('sends only what the build needs', () => {
    const ignore = read('.dockerignore');
    for (const entry of ['**', '!src/**', '!panel/**', '!scripts/**', 'panel/dist'])
      assert.ok(ignore.split('\n').includes(entry), entry);
  });
});

describe('Compose and the front door', () => {
  it('publishes the panel on this machine only by default, read-only, bounded and without privileges', () => {
    const compose = read('compose.yaml');
    assert.match(compose, /"\$\{JUKECORD_BIND:-127\.0\.0\.1\}:\$\{JUKECORD_PORT:-8795\}:8795"/);
    assert.match(compose, /read_only: true/);
    assert.match(compose, /no-new-privileges:true/);
    assert.match(compose, /jukecord-data:\/data/);
    // Memory without swap on top, a process count, and a /tmp that cannot grow into all of that memory.
    assert.match(compose, /^ {4}mem_limit: 1g$/m);
    assert.match(compose, /^ {4}memswap_limit: 1g$/m);
    assert.match(compose, /^ {4}pids_limit: \d+$/m);
    assert.match(compose, /^ {6}- \/tmp:size=\d+m$/m);
    // The host's time zone, which the front door sets: the statistics' "today" and the backups' time of day.
    assert.match(compose, /^ {6}TZ: "\$\{TZ:-UTC\}"$/m);
    assert.match(read('jukecord'), /^export TZ$/m);
    // Where the panel is published, passed in with the same default, for the settings page to say where jukecord is
    // reached (it said where it listens inside the container: every network, port 8795); the split's front as well.
    assert.match(compose, /^ {6}JUKECORD_PUBLISHED_PORT: "\$\{JUKECORD_PORT:-8795\}"$/m);
    assert.match(compose, /^ {6}JUKECORD_BIND: "\$\{JUKECORD_BIND:-127\.0\.0\.1\}"$/m);
    const split = read('deploy/split/compose.yaml');
    assert.match(split, /"\$\{JUKECORD_BIND:-127\.0\.0\.1\}:\$\{JUKECORD_PORT:-8795\}:80"/);
    assert.match(split, /^ {4}JUKECORD_BIND: "\$\{JUKECORD_BIND:-127\.0\.0\.1\}"$/m);
  });

  it('builds the image through the proxy jukecord is given, and names each without a value', () => {
    // The build downloads Debian's packages, yt-dlp, FFmpeg's source and the npm packages: behind a proxy that is the
    // only way out, the first ./jukecord up failed there, the proxy of .env reaching jukecord alone. Without a value,
    // a name goes to the build only when set (an empty value would hide Docker's own proxies from the build).
    const names = [
      'ALL_PROXY',
      'HTTPS_PROXY',
      'HTTP_PROXY',
      'NO_PROXY',
      'all_proxy',
      'http_proxy',
      'https_proxy',
      'no_proxy',
    ];
    for (const [file, indent] of [
      ['compose.yaml', 6],
      ['deploy/split/compose.yaml', 4],
    ] as const) {
      const args = new RegExp(`^ {${indent}}args:\\n((?: {${indent + 2}}- .*\\n)+)`, 'm').exec(read(file))?.[1] ?? '';
      assert.deepEqual(
        args
          .trim()
          .split('\n')
          .map((line) => line.trim().replace(/^- /, ''))
          .sort(),
        names,
        `${file} passes the build no proxy, or one with a value`,
      );
    }
  });

  it("passes the build the proxy of .env as this machine's Compose reads it, when there is one", (context) => {
    if (spawnSync('docker', ['compose', 'version']).status !== 0) return context.skip('no Docker Compose here');
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-proxy-'));
    // Compose run without this machine's own proxies, so only the folder's .env gives one.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/_proxy$/i.test(name)));
    // The build's arguments Compose works out (those it found no value for left out: 2.24 lists them as null).
    const args = () => {
      const config = spawnSync('docker', ['compose', 'config', '--format', 'json'], {
        cwd: folder,
        encoding: 'utf8',
        env,
      });
      assert.equal(config.status, 0, config.stderr);
      const parsed = JSON.parse(config.stdout) as {
        services: { jukecord: { build: { args?: Record<string, unknown> } } };
      };
      // The proxies alone: the source's version and revision (VERSION, REVISION) are the front door's to give.
      return Object.fromEntries(
        Object.entries(parsed.services.jukecord.build.args ?? {}).filter(([k, v]) => v !== null && /_proxy$/i.test(k)),
      );
    };
    try {
      fs.copyFileSync('compose.yaml', path.join(folder, 'compose.yaml'));
      assert.deepEqual(args(), {});
      fs.writeFileSync(
        path.join(folder, '.env'),
        'HTTPS_PROXY=http://proxy.example.internal:3128\nhttp_proxy = http://proxy.example.internal:3128\nNO_PROXY=localhost\n',
      );
      assert.deepEqual(args(), {
        HTTPS_PROXY: 'http://proxy.example.internal:3128',
        http_proxy: 'http://proxy.example.internal:3128',
        NO_PROXY: 'localhost',
      });
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  it('has a front door that runs and explains itself', () => {
    assert.ok(fs.statSync('jukecord').mode & 0o100, './jukecord is not executable');
    const help = execFileSync('bash', ['jukecord', 'help'], { encoding: 'utf8' });
    for (const command of [
      'up',
      'open',
      'status',
      'version',
      'logs',
      'doctor',
      'update',
      'restart',
      'backup',
      'restore',
      'down',
    ]) {
      assert.match(help, new RegExp(`\\./jukecord ${command}\\b`));
    }
  });
});

describe('the front door asked about one of its own words', () => {
  it('says what it does with --help after it, and does nothing', { skip: process.platform === 'win32' }, () => {
    const bin = stubDocker('      *) echo "compose $*" ;;');
    try {
      for (const word of ['up', 'down', 'restart', 'open', 'update', 'backup', 'restore', 'status', 'doctor'])
        for (const help of ['--help', '-h']) {
          const asked = door('bash', bin, [word, help]);
          assert.equal(asked.status, 0, `${word} ${help}: ${asked.stderr}`);
          assert.match(asked.stdout, new RegExp(`^ *\\./jukecord ${word}\\b`), `${word} ${help}`);
        }
      // restart --help restarted jukecord, update --help began the update: Docker is asked nothing here.
      assert.equal(fs.existsSync(path.join(bin, 'calls')), false);
    } finally {
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  it('finds its checkout through a symbolic link to it', { skip: process.platform === 'win32' }, () => {
    const folder = checkout();
    const bin = stubDocker('      *) ;;');
    try {
      // A link in a folder on the PATH, and one to that link: the link's folder was taken for the checkout.
      fs.symlinkSync(path.join(folder, 'jukecord'), path.join(bin, 'jukecord'));
      fs.symlinkSync('jukecord', path.join(bin, 'jc'));
      for (const link of ['jukecord', 'jc']) {
        const said = spawnSync('bash', [path.join(bin, link), 'np'], {
          encoding: 'utf8',
          env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` },
        });
        assert.equal(said.stderr, 'jukecord: jukecord is not running here (./jukecord up)\n', link);
      }
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe('the front door with jukecord not running', () => {
  it('says a mistyped command is not one, and a real one that jukecord is not running', () => {
    // A Docker that answers but runs nothing (no container is up), so nothing here reaches a real Docker.
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-docker-'));
    try {
      fs.writeFileSync(
        path.join(bin, 'docker'),
        '#!/bin/sh\ncase "$1" in info) echo 27.0.0 ;; compose) [ "$2" = version ] && echo v2.30.0 ;; esac\nexit 0\n',
        { mode: 0o755 },
      );
      const front = (word: string) =>
        spawnSync('bash', ['jukecord', word], {
          encoding: 'utf8',
          env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` },
        });
      const mistyped = front('foo');
      assert.equal(mistyped.status, 2);
      assert.equal(mistyped.stderr, 'jukecord: there is no command "foo" (./jukecord help)\n');
      // A command of the jukecord command's own (from the source beside the front door), with nothing running.
      const real = front('np');
      assert.equal(real.status, 1);
      assert.equal(real.stderr, 'jukecord: jukecord is not running here (./jukecord up)\n');
      // Every command whose name has a dash in it too (the words of names were read up to the first dash, and
      // "stop-after" was no command).
      const dashed = [...new Set(Object.values(COMMANDS).map((command) => command.name.split(' ')[0] ?? ''))].filter(
        (name) => name.includes('-'),
      );
      assert.ok(dashed.includes('stop-after'), `the names with a dash: ${dashed.join(', ')}`);
      for (const name of dashed) {
        const said = front(name);
        assert.equal(said.stderr, 'jukecord: jukecord is not running here (./jukecord up)\n', name);
      }
      // A backup the same: said once, and no path printed as if one had been made.
      const backup = front('backup');
      assert.equal(backup.status, 1);
      assert.equal(backup.stderr, 'jukecord: jukecord is not running here (./jukecord up)\n');
      assert.equal(backup.stdout, '');
    } finally {
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });
});

// Every bash the front door may meet here: the one on the PATH, /bin/bash when it is another (macOS's is 3.2), and
// those JUKECORD_TEST_BASH names (separated like the PATH), such as a bash 3.2 built for this machine.
function bashes(): string[] {
  const found = (name: string) =>
    spawnSync('sh', ['-c', 'command -v "$1"', 'sh', name], { encoding: 'utf8' }).stdout.trim();
  const listed = [
    found('bash'),
    fs.existsSync('/bin/bash') ? '/bin/bash' : '',
    ...(process.env.JUKECORD_TEST_BASH ?? '').split(path.delimiter),
  ];
  // Each program once, by where it really is (/bin/bash is the PATH's own on most Linux systems).
  const byPlace = new Map<string, string>();
  for (const file of listed.filter((name) => name !== '')) {
    const place = fs.existsSync(file) ? fs.realpathSync(file) : file;
    if (!byPlace.has(place)) byPlace.set(place, file);
  }
  return [...byPlace.values()];
}

// A folder with a docker that answers as given, for the front door: never a real Docker. `compose` is a shell case on
// what follows "compose" ($1 is its first word), and `other` one on docker's own first word; each comes before the
// answers every test needs (a Compose of a version that reads the settings, a Docker that answers), so it may replace
// them. Every call is written down in the folder's file "calls", one a line.
function stubDocker(compose: string, other = ''): string {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-docker-'));
  fs.writeFileSync(
    path.join(bin, 'docker'),
    [
      '#!/bin/sh',
      'printf "%s\\n" "$*" >> "$(dirname "$0")/calls"',
      'case "$1" in',
      '  compose)',
      '    shift',
      '    case "$1" in',
      compose,
      '      version) echo v2.30.0 ;;',
      '      config) ;;',
      '    esac ;;',
      other,
      '  info) echo 27.0.0 ;;',
      'esac',
      'exit 0',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return bin;
}

// A checkout's front door in a folder of its own, with what it reads beside it (compose.yaml, .env.example, the
// command's list), so that what it makes there (.env, backups) is not made in this checkout.
// Every such folder made here, removed when this file's tests end: a test that copies one away or fails midway leaves
// none behind in the system's temporary folder.
const checkouts: string[] = [];
after(() => {
  for (const folder of checkouts) fs.rmSync(folder, { recursive: true, force: true });
});
function checkout(): string {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-checkout-')));
  // Kept for the removal above.
  checkouts.push(folder);
  for (const file of ['jukecord', 'compose.yaml', '.env.example']) fs.copyFileSync(file, path.join(folder, file));
  fs.mkdirSync(path.join(folder, 'src', 'cli'), { recursive: true });
  fs.copyFileSync('src/cli/commands.ts', path.join(folder, 'src', 'cli', 'commands.ts'));
  return folder;
}

// The front door run by a bash, with that docker first on the PATH, in a terminal of its own when asked (script(1)
// gives one: util-linux's on Linux, the BSD one on macOS), with UTC as the time zone: this checkout's, or the one in
// the folder given.
function door(
  shell: string,
  bin: string,
  words: readonly string[],
  options: { terminal?: boolean; cwd?: string; env?: Record<string, string>; folder?: string } = {},
) {
  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`, TZ: 'UTC', ...options.env };
  const command = [shell, path.join(options.folder ?? path.resolve('.'), 'jukecord'), ...words];
  if (!options.terminal)
    return spawnSync(command[0] ?? 'bash', command.slice(1), { encoding: 'utf8', env, cwd: options.cwd });
  const quoted = command.map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(' ');
  const linux = spawnSync('script', ['--version']).status === 0;
  if (linux) return spawnSync('script', ['-qec', quoted, '/dev/null'], { encoding: 'utf8', env, cwd: options.cwd });
  // macOS's asks its input for a terminal's settings, and takes a pipe's "not a terminal" but not a socket's refusal,
  // which is what Node gives a program for its input: a pipe of the shell's, then.
  const piped = ['-c', 'true | script -q /dev/null "$@"', 'sh', ...command];
  const ran = spawnSync('/bin/sh', piped, { encoding: 'utf8', env, cwd: options.cwd });
  // The end of that empty input, which the terminal writes out as it takes it: ^D, and two steps back over it.
  return { ...ran, stdout: ran.stdout.replaceAll('^D\b\b', '') };
}

// The lines of a block of commands as the shell itself acts on them: quoted text (which may run over several lines, a
// program's own script in '...') becomes '' and an escaped character _, and a here-document's text, a file or a
// manifest the block writes, is left out. Each line says whether it starts outside quotes, as a command does.
function shellReads(block: string): { line: string; bare: string; starts: boolean }[] {
  const lines: { line: string; bare: string; starts: boolean }[] = [];
  let quote = '';
  let ending = '';
  for (const line of block.split('\n')) {
    if (ending) {
      if (line.trim() === ending) ending = '';
      continue;
    }
    const starts = quote === '';
    let bare = '';
    for (let at = 0; at < line.length; at += 1) {
      const char = line[at] ?? '';
      if (quote === "'") {
        if (char === "'") quote = '';
      } else if (quote === '"') {
        if (char === '\\') at += 1;
        else if (char === '"') quote = '';
      } else if (char === '\\') {
        bare += '_';
        at += 1;
      } else if (char === "'" || char === '"') {
        quote = char;
        bare += "''";
      } else bare += char;
    }
    lines.push({ line, bare, starts });
    // A here-document begins after its line: <<EOF, <<'EOF', <<-EOF.
    if (bare.includes('<<')) ending = /<<-?\s*['"]?(\w+)['"]?/.exec(line)?.[1] ?? '';
  }
  return lines;
}

describe('the guides beside the front door', () => {
  it("say the first build's time as the front door says it, as measured", () => {
    // Measured from an empty build cache: 2 min 17 s on a 32-thread desktop, 5 min 44 s on four of its cores. The guide
    // said "about a minute", the front door "a few minutes".
    const time = 'about two minutes on a fast desktop, six on four cores, longer on a small machine';
    assert.ok(read('jukecord').includes(`FFmpeg is compiled for audio: ${time}`));
    assert.ok(read('docs/INSTALL.md').includes(`compiles FFmpeg: ${time}.`));
  });

  it("say that the Compose unit's state is not whether jukecord runs", () => {
    // A oneshot unit that stays active: after ./jukecord down, systemctl status still said "active (exited)".
    const unit = read('deploy/systemd/jukecord.service');
    assert.match(unit, /^Type=oneshot$/m);
    assert.match(unit, /^# .*after \.\/jukecord down it still reads "active \(exited\)"/m);
    assert.match(
      read('docs/INSTALL.md'),
      /after a\n`\.\/jukecord down` it still reads `active \(exited\)`\. `\.\/jukecord status` says whether it runs/,
    );
  });

  it("start jukecord at boot with the front door's up, in this machine's time zone, from a folder of any name", {
    skip: process.platform === 'win32',
  }, () => {
    // The unit ran docker compose up -d, with no TZ at boot: Compose made the container again in UTC, and the daily
    // backup's time and "today" in the statistics moved, after every boot and every systemctl restart. The front door
    // gives Compose this machine's zone (it runs itself with bash when sh reads it).
    const unit = read('deploy/systemd/jukecord.service');
    assert.match(unit, /^ExecStart=\/bin\/sh \.\/jukecord up --no-build --no-wait$/m);
    // The guide's install fills in the checkout's folder, named once and whole, a space in it too.
    assert.match(
      read('docs/INSTALL.md'),
      /^sudo sed "s#\/opt\/jukecord#\$PWD#" deploy\/systemd\/jukecord\.service \| sudo tee \/etc\/systemd\/system\/jukecord\.service >\/dev\/null$/m,
    );
    const filled = execFileSync('sed', ['s#/opt/jukecord#/srv/my music#', 'deploy/systemd/jukecord.service'], {
      encoding: 'utf8',
    });
    assert.deepEqual(filled.match(/^(WorkingDirectory|ExecStart)=.*$/gm), [
      'WorkingDirectory=/srv/my music',
      'ExecStart=/bin/sh ./jukecord up --no-build --no-wait',
    ]);
  });

  it("start at boot what is there, without building or waiting, and say when the image is not the checkout's", {
    skip: process.platform === 'win32',
  }, () => {
    // The unit's ./jukecord up built the image again at boot after a git pull (killed at 600 s on a small machine), and
    // waited a minute for a database still coming up: the unit failed, and a unit whose start failed never runs its
    // stop, the one before Docker's at shutdown that it is there for.
    const folder = checkout();
    fs.writeFileSync(path.join(folder, 'src', 'version.ts'), "export const VERSION = '0.5.0';\n");
    const docker = (image: string) =>
      stubDocker(
        [
          '      config) [ "$2" = --images ] && echo jukecord-jukecord:local ;;',
          '      build) echo "compose build" ;;',
          '      up) echo "compose $*" ;;',
          '      ps) echo 0123456789ab ;;',
          '      exec) echo "compose exec" ;;',
          '      port) ;;',
        ].join('\n'),
        `  image) ${image} ;;`,
      );
    // An image of another version under the checkout's name, and none at all.
    const older = docker('echo "0.4.0 unknown"');
    const none = docker('exit 1');
    try {
      const boot = door('bash', older, ['up', '--no-build', '--no-wait'], { folder });
      assert.equal(boot.status, 0, boot.stderr);
      // Started as it is, Compose told to build nothing either, and nothing waited for.
      assert.doesNotMatch(boot.stdout, /^compose build/m);
      assert.doesNotMatch(boot.stdout, /^compose exec/m);
      assert.match(boot.stdout, /^compose up -d --no-build$/m);
      assert.match(
        boot.stderr,
        /^jukecord: the image here is from 0\.4\.0, not this checkout's 0\.5\.0: started as it is; \.\/jukecord update builds this checkout's$/m,
      );
      assert.match(boot.stdout, /^jukecord is starting: http:\/\/localhost:8795$/m);
      // No image: nothing to start, and nothing built at boot.
      const bare = door('bash', none, ['up', '--no-build', '--no-wait'], { folder });
      assert.equal(bare.status, 1);
      assert.match(
        bare.stderr,
        /^jukecord: the image is not built yet: \.\/jukecord up builds it \(this start builds nothing\)$/m,
      );
      assert.doesNotMatch(bare.stdout, /^compose (build|up)/m);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      for (const bin of [older, none]) fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  it("move a jukecord into the split from a backup, whatever its database and its project's name", () => {
    const guide = read('docs/INSTALL.md');
    const move = guide.slice(
      guide.indexOf("A one-process jukecord's data moves in"),
      guide.indexOf('`exec edge1 jukecord backup`'),
    );
    // The volume was named jukecord_jukecord-data, another project's name aside, and a jukecord on a database server
    // had no way at all.
    assert.doesNotMatch(move, /jukecord_jukecord-data/);
    assert.match(move, /^\.\/jukecord backup$/m);
    assert.match(
      move,
      /^docker compose -f deploy\/split\/compose\.yaml run --rm --no-deps core jukecord db copy sqlite:\/data\/restore\.db$/m,
    );
    // Started as a released image starts too: with --build, Compose refuses one.
    assert.match(move, /^docker compose -f deploy\/split\/compose\.yaml up -d\n```/m);
    // A second split on the machine names its own project.
    assert.match(read('deploy/split/split.env.example'), /^COMPOSE_PROJECT_NAME=$/m);
  });

  it('give commands that zsh runs as bash does, in every guide', () => {
    // zsh, macOS's shell, does not split a variable into words: each line of `$split run ...` failed with "command
    // not found: docker compose -f deploy/split/compose.yaml", and `docker save $images` was given one name of them all.
    // Typed or pasted, it takes # for a word unless INTERACTIVE_COMMENTS is set: "# the database alone" went to Compose
    // as services, and "# prints the backup's whole path" opened a quote that took in the lines after it. A glob
    // character no file matches stops it ("no matches found"), and in a parameter's pattern a ( opens a group.
    const guides = [
      'README.md',
      ...fs
        .readdirSync('docs')
        .filter((name) => name.endsWith('.md'))
        .map((name) => `docs/${name}`),
    ];
    let commands = 0;
    for (const file of guides) {
      const blocks = [...read(file).matchAll(/^```(?:bash|sh|shell|console|zsh)\n([\s\S]*?)^```$/gm)];
      for (const { line, bare, starts } of blocks.flatMap((match) => shellReads(match[1] ?? ''))) {
        commands += 1;
        const where = `${file}: ${line.trim()}`;
        assert.doesNotMatch(bare, /(^|\s)#/, `a comment in a command block, ${where}`);
        if (starts) assert.doesNotMatch(bare, /^\s*\$[A-Za-z_{]/, `a command from a variable, ${where}`);
        assert.doesNotMatch(
          bare,
          /(^|[\s;|&(])\$(\w+|\{[^}]*\})(?=$|[\s;|&)])/,
          `a variable that only bash splits into words, ${where}`,
        );
        for (const [expansion] of bare.matchAll(/\$\{[^}]*\}/g)) {
          assert.doesNotMatch(expansion, /\(/, `a ( in a pattern, ${where}`);
        }
        // The words that are no assignment, a parameter's pattern left out, and test's own [ and ].
        const words = bare
          .replace(/\$\{[^}]*\}/g, '')
          .split(/\s+/)
          .filter((word) => !/^\w+=/.test(word) && !/^(\[\[?|\]\]?)$/.test(word));
        for (const word of words) assert.doesNotMatch(word, /[*?]|\[[^\]]*\]/, `a glob character, ${where}`);
      }
    }
    assert.ok(commands > 100, 'no command blocks found in the guides');
  });
});

describe('the front door under each bash', () => {
  it('is run by bash when another shell reads it (sh ./jukecord)', { skip: process.platform === 'win32' }, () => {
    // A Docker that runs nothing, so the help is the front door's own.
    const bin = stubDocker('      ps) ;;');
    try {
      const bash = door('bash', bin, ['help']);
      // dash, Debian's and Ubuntu's sh, stopped at bash's first words ("set: Illegal option -o pipefail").
      const sh = door('sh', bin, ['help']);
      assert.equal(sh.status, 0, sh.stderr);
      assert.equal(sh.stdout, bash.stdout);
      assert.match(sh.stdout, /\.\/jukecord up /);
    } finally {
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  it('runs a db command in a container of its own while jukecord is stopped, with a terminal and without', {
    skip: process.platform === 'win32',
  }, () => {
    // Stopped: nothing runs, and what Compose is asked to run is said.
    const bin = stubDocker('      ps) ;;\n      run) echo "compose $*" ;;');
    try {
      for (const shell of bashes()) {
        for (const terminal of [true, false]) {
          const ran = door(shell, bin, ['db', 'status'], { terminal });
          const said = `${ran.stdout}${ran.stderr}`.replaceAll('\r', '');
          // bash before 4.4 stopped here with "tty[@]: unbound variable", in a terminal, before Docker was asked.
          assert.doesNotMatch(said, /unbound variable/, `${shell}${terminal ? ' in a terminal' : ''}: ${said}`);
          assert.match(
            said,
            terminal
              ? /^compose run --rm --no-deps -e TZ=UTC jukecord jukecord db status$/m
              : /^compose run --rm --no-deps -T -e TZ=UTC jukecord jukecord db status$/m,
            `${shell}${terminal ? ' in a terminal' : ''}: ${said}`,
          );
        }
      }
    } finally {
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe('the front door and Docker', () => {
  it('tells a socket this user may not use from a Docker that is not running', {
    skip: process.platform === 'win32',
  }, () => {
    const user = os.userInfo().username;
    // A Mac has no docker group: Docker Desktop's socket is the user's who started it.
    const way =
      process.platform === 'darwin'
        ? `another user of this Mac started Docker: quit it there, then start it as ${user}`
        : `add it to the docker group (sudo usermod -aG docker ${user}), then log in again`;
    const denied = stubDocker(
      '      ps) ;;',
      '  info) echo "permission denied while trying to connect to the docker API at unix:///var/run/docker.sock" >&2; exit 1 ;;',
    );
    const stopped = stubDocker(
      '      ps) ;;',
      '  info) echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?" >&2; exit 1 ;;',
    );
    try {
      const up = door('bash', denied, ['up']);
      assert.equal(up.status, 1);
      // Docker's own line, then what to do: "Docker is not answering; start it" sent people to start a running Docker.
      assert.equal(
        up.stderr,
        'permission denied while trying to connect to the docker API at unix:///var/run/docker.sock\n' +
          `jukecord: this user may not use Docker: ${way}\n`,
      );
      const checked =
        door('bash', denied, ['doctor'])
          .stdout.split('\n')
          .find((line) => line.startsWith('docker: ')) ?? '';
      assert.match(checked, /^docker: this user may not use it: permission denied /);
      assert.ok(checked.endsWith(`; ${way}`), checked);
      // Not running at all: start it, as before.
      assert.match(door('bash', stopped, ['up']).stderr, /^jukecord: Docker is not answering; start it/m);
      assert.match(
        door('bash', stopped, ['doctor']).stdout,
        /^docker: not answering: Cannot connect to the Docker daemon/m,
      );
    } finally {
      fs.rmSync(denied, { recursive: true, force: true });
      fs.rmSync(stopped, { recursive: true, force: true });
    }
  });
});

describe('the front door beside another checkout', () => {
  it("stops before it acts on another checkout's container, and goes on once that checkout is gone", {
    skip: process.platform === 'win32',
  }, () => {
    const folder = checkout();
    const other = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-first-')));
    // The project's container is there, made from the folder that OWNER names (Compose's labels say so).
    const bin = stubDocker(
      [
        '      config) [ "$2" = --images ] && echo ghcr.io/example/jukecord:9.9.9 ;;',
        '      ps) echo 0123456789ab ;;',
        '      up | exec | port) echo "compose $1" ;;',
      ].join('\n'),
      '  inspect) case "$3" in *working_dir*) echo "$OWNER" ;; *project*) echo jukecord ;; *) echo "running 0" ;; esac ;;',
    );
    try {
      for (const words of [['up'], ['status'], ['down']]) {
        const ran = door('bash', bin, words, { folder, env: { OWNER: other } });
        assert.equal(ran.status, 1, words.join(' '));
        assert.equal(
          ran.stderr,
          `jukecord: the Compose project "jukecord" belongs to the checkout in ${other}: what is done here would be done to that copy and its data\n` +
            'jukecord: for a second copy, set COMPOSE_PROJECT_NAME and JUKECORD_PORT of its own in this .env; to move jukecord here instead, run ./jukecord down there first\n',
        );
        // Nothing was asked of Compose: up took over the container and its volume.
        assert.doesNotMatch(fs.readFileSync(path.join(bin, 'calls'), 'utf8'), /^compose (up|down|exec)/m);
      }
      // This checkout's own container, by another path to it (a link), and one whose checkout is gone: on with it.
      const link = `${folder}-link`;
      fs.symlinkSync(folder, link);
      try {
        assert.equal(door('bash', bin, ['up'], { folder, env: { OWNER: link } }).status, 0);
      } finally {
        fs.unlinkSync(link);
      }
      fs.rmSync(other, { recursive: true });
      const gone = door('bash', bin, ['up'], { folder, env: { OWNER: other } });
      assert.equal(gone.status, 0, gone.stderr);
      assert.match(gone.stdout, /^compose up$/m);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.rmSync(other, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe('the front door with a jukecord that stops at each start', () => {
  // This project's container, which Docker starts again and again or not: its state as STATE ("status restarts"),
  // listed as running by Compose when UP is set, its console in the file "console" of the stub's folder. What the
  // command inside would be asked, and what Compose's logs is asked, are said.
  function container(console: string) {
    const bin = stubDocker(
      [
        '      config) [ "$2" = --images ] && echo ghcr.io/example/jukecord:9.9.9 ;;',
        '      ps) case " $* " in *" --status running "*) [ -n "$UP" ] && echo 0123456789ab ;; *) echo 0123456789ab ;; esac ;;',
        '      exec) echo "the command inside: $*" ;;',
        '      logs) echo "compose $*" ;;',
      ].join('\n'),
      [
        '  logs) cat "$(dirname "$0")/console" ;;',
        '  inspect) case "$3" in *working_dir*) ;; *State.Status*) echo "$STATE" ;; esac ;;',
      ].join('\n'),
    );
    fs.writeFileSync(path.join(bin, 'console'), console);
    return bin;
  }
  // Each start refused for a setting of .env (a word where a number goes), said by every start.
  const refused = [
    'jukecord cannot start with these settings:',
    '- JUKECORD_QUEUE_MAX: "lots" is not a whole number',
    'jukecord cannot start with these settings:',
    '- JUKECORD_QUEUE_MAX: "lots" is not a whole number',
    '',
  ].join('\n');
  // What every command says of it: that it stops at its start, why in its own words (once), and what to do.
  const stops = [
    'jukecord: jukecord stops at its start, and Docker starts it again and again:',
    '  jukecord cannot start with these settings:',
    '  - JUKECORD_QUEUE_MAX: "lots" is not a whole number',
    'jukecord: change what it says (a setting in .env, then ./jukecord up), or stop it with ./jukecord down; ./jukecord logs shows its console',
    '',
  ].join('\n');

  it('says so in status, open, doctor and any command, whether Docker has it restarting or up for a moment', {
    skip: process.platform === 'win32',
  }, () => {
    const folder = checkout();
    const bin = container(refused);
    try {
      // Between two starts, and up for the second one takes (it said "not running", Docker's "is restarting", or a
      // table that read "Up 1 second").
      for (const env of [{ STATE: 'restarting 4' }, { STATE: 'running 4', UP: '1' }]) {
        for (const words of [['status'], ['open'], ['np']]) {
          const said = door('bash', bin, words, { folder, env });
          assert.equal(said.status, 1, `${words.join(' ')} ${env.STATE}`);
          assert.equal(said.stderr, stops, `${words.join(' ')} ${env.STATE}`);
          assert.equal(said.stdout, '', `${words.join(' ')} ${env.STATE}`);
        }
        // doctor checks this machine, then says it instead of "not running, so only this machine was checked".
        const doctor = door('bash', bin, ['doctor'], { folder, env });
        assert.equal(doctor.status, 1);
        assert.match(doctor.stdout, /^docker: 27\.0\.0/);
        assert.equal(doctor.stderr, stops);
      }
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  it("shows its console's last lines with plain logs while it does not run, where logs refused", {
    skip: process.platform === 'win32',
  }, () => {
    const folder = checkout();
    const bin = container(refused);
    try {
      for (const env of [{ STATE: 'restarting 4' }, { STATE: 'running 4', UP: '1' }, { STATE: 'exited 2' }]) {
        const logs = door('bash', bin, ['logs'], { folder, env });
        assert.equal(logs.status, 0, logs.stderr);
        assert.equal(logs.stdout, 'compose logs --tail 100 jukecord\n', env.STATE);
      }
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  it('runs the command for a jukecord Docker started again whose last start went on, an error of its own aside', {
    skip: process.platform === 'win32',
  }, () => {
    const folder = checkout();
    // Refused once, then started (its database answered at last), and a lookup that failed since, while it runs.
    const bin = container(
      [
        refused,
        '2026-11-26T19:00:02.000Z info  jukecord: starting jukecord 0.5.1 data=/data database=SQLite (/data/jukecord.db) discord=browser-only',
        '2026-11-26T19:00:02.400Z info  jukecord: the panel and the API are up listen=0.0.0.0:8795 open=http://localhost:8795',
        '2026-11-26T19:10:00.000Z error lookup: a lookup failed input=search: some words reason=yt-dlp took longer than 60 s',
        '',
      ].join('\n'),
    );
    try {
      const status = door('bash', bin, ['status'], { folder, env: { STATE: 'running 1', UP: '1' } });
      assert.equal(status.status, 0, status.stderr);
      assert.equal(status.stderr, '');
      assert.match(status.stdout, /^the command inside: exec -T -e TZ=\S+ jukecord jukecord status$/m);
      const logs = door('bash', bin, ['logs'], { folder, env: { STATE: 'running 1', UP: '1' } });
      assert.match(logs.stdout, /^the command inside: exec -T -e TZ=\S+ jukecord jukecord logs$/m);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe('the front door waiting for jukecord to answer', () => {
  // A started container whose readiness check (exec) fails the first FAILS times, and whose console and state are as
  // given: the console in the file "console" of the stub's folder, the state as STATE ("status restarts").
  function starting(console: string) {
    const bin = stubDocker(
      [
        '      config) [ "$2" = --images ] && echo ghcr.io/example/jukecord:9.9.9 ;;',
        '      ps) echo 0123456789ab ;;',
        '      up | port) ;;',
        '      exec) n=$(cat "$(dirname "$0")/tries" 2>/dev/null || echo 0); echo $((n + 1)) > "$(dirname "$0")/tries"; [ "$n" -ge "$FAILS" ]; exit ;;',
      ].join('\n'),
      [
        '  logs) cat "$(dirname "$0")/console" ;;',
        '  inspect) case "$3" in *working_dir*) ;; *State.Status*) echo "$STATE" ;; *RestartCount*) echo 0 ;; esac ;;',
      ].join('\n'),
    );
    fs.writeFileSync(path.join(bin, 'console'), console);
    return bin;
  }
  const tries = (bin: string) => Number(fs.readFileSync(path.join(bin, 'tries'), 'utf8'));

  it('waits as long as the start says it waits for its own earlier connection, and says what for if it still waits', {
    skip: process.platform === 'win32',
  }, () => {
    const folder = checkout();
    // The start's own words for a restart soon after its connection to the database was cut on the way: it waits for
    // the server to end that session, up to its idle limit and a margin (75 s), longer than up's minute.
    const own =
      '2026-12-01T10:00:00.000Z warn  jukecord: this jukecord’s own earlier connection to the database still holds it (cut on the way; the server ends it once it has heard nothing on it for a while); jukecord waits for that, then starts seconds=60\n';
    const bin = starting(own);
    // A second of each wait is none here: the tries are counted, not the time.
    fs.writeFileSync(path.join(bin, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    try {
      // Up after 70 tries: it said that it did not answer within a minute, and jukecord came up by itself after.
      const up = door('bash', bin, ['up'], { folder, env: { FAILS: '70', STATE: 'running 0' } });
      assert.equal(up.status, 0, up.stderr);
      assert.match(up.stdout, /^jukecord is up: /m);
      assert.equal(tries(bin), 71);
      // Still waiting at the end of that: what for, as it said.
      fs.rmSync(path.join(bin, 'tries'));
      const still = door('bash', bin, ['up'], { folder, env: { FAILS: '1000', STATE: 'running 0' } });
      assert.equal(still.status, 1);
      assert.ok(
        still.stderr.endsWith(
          'jukecord: jukecord is still starting, and said what it waits for: this jukecord’s own earlier connection to the database still holds it (cut on the way; the server ends it once it has heard nothing on it for a while); jukecord waits for that, then starts; ./jukecord status says once it is up\n',
        ),
        still.stderr,
      );
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  it("says the last start's reason when Docker held the container between two starts all through the wait", {
    skip: process.platform === 'win32',
  }, () => {
    const folder = checkout();
    // Docker's restart policy waits longer between starts each time: the console since the wait began holds nothing
    // (docker logs --since), the last start's reason is further back (docker logs --tail).
    const bin = starting(
      ['jukecord cannot start with these settings:', '- JUKECORD_QUEUE_MAX: "lots" is not a whole number', ''].join(
        '\n',
      ),
    );
    fs.writeFileSync(
      path.join(bin, 'docker'),
      fs
        .readFileSync(path.join(bin, 'docker'), 'utf8')
        .replace(
          '  logs) cat "$(dirname "$0")/console" ;;',
          '  logs) [ "$2" = --since ] || cat "$(dirname "$0")/console" ;;',
        ),
    );
    try {
      const up = door('bash', bin, ['up'], { folder, env: { FAILS: '100', STATE: 'restarting 4' } });
      assert.equal(up.status, 1);
      // It said "jukecord stopped at its start:" over a blank line.
      assert.ok(
        up.stderr.endsWith(
          [
            'jukecord: jukecord stopped at its start:',
            '  jukecord cannot start with these settings:',
            '  - JUKECORD_QUEUE_MAX: "lots" is not a whole number',
            'jukecord: Docker starts it again and again until ./jukecord down; ./jukecord logs -f follows its console',
            '',
          ].join('\n'),
        ),
        up.stderr,
      );
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  it('stops waiting when jukecord ends at its start, and says why in its words', {
    skip: process.platform === 'win32',
  }, () => {
    const folder = checkout();
    const bin = starting(
      [
        'jukecord cannot start with these settings:',
        '- JUKECORD_CA_FILE: /data/ca.pem cannot be read',
        '2026-11-26T19:00:01.100Z error jukecord: jukecord cannot use its database reason=the database already has tables jukecord did not make (tracks, users); give jukecord an empty database',
        'jukecord cannot start with these settings:',
        '- JUKECORD_CA_FILE: /data/ca.pem cannot be read',
        '',
      ].join('\n'),
    );
    try {
      // Docker started it again once already, and waits before the next start.
      const up = door('bash', bin, ['up'], { folder, env: { FAILS: '100', STATE: 'restarting 1' } });
      assert.equal(up.status, 1);
      assert.equal(
        up.stderr,
        [
          "jukecord: made .env from .env.example; put the bot's token in it to use Discord (browser-only until then)",
          'jukecord: jukecord stopped at its start:',
          '  jukecord cannot start with these settings:',
          '  - JUKECORD_CA_FILE: /data/ca.pem cannot be read',
          // The log's reason= said as a sentence ("cannot use its database reason=the database ..." before).
          '  jukecord cannot use its database: the database already has tables jukecord did not make (tracks, users); give jukecord an empty database',
          'jukecord: Docker starts it again and again until ./jukecord down; ./jukecord logs -f follows its console',
          '',
        ].join('\n'),
      );
      // Asked once, not for a minute.
      assert.equal(tries(bin), 1);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  it('says why from the console as it stands once jukecord has ended, and its last lines as it says the rest', {
    skip: process.platform === 'win32',
  }, () => {
    const folder = checkout();
    // A start that fails a moment after its first line (MySQL refusing the password): the console read before the
    // container's state holds the first line alone. The front door said that line, time and level and all, in place of
    // the reason, in 2 tries of 4.
    const start =
      '2026-12-01T03:46:59.981Z info  jukecord: starting jukecord 9.9.9 data=/data database=MySQL (database:3306) discord=browser-only';
    const reason =
      '2026-12-01T03:47:00.012Z error jukecord: jukecord cannot reach its database reason=the user name or password was refused by database:3306';
    // The console as the stub's logs give it: the first read without the reason, every later read with it.
    const bin = starting(`${start}\n${reason}\n`);
    fs.writeFileSync(
      path.join(bin, 'docker-logs'),
      '#!/bin/sh\nn=$(cat "$(dirname "$0")/reads" 2>/dev/null || echo 0); echo $((n + 1)) > "$(dirname "$0")/reads"\n' +
        `if [ "$n" = 0 ]; then echo '${start}'; else cat "$(dirname "$0")/console"; fi\n`,
      { mode: 0o755 },
    );
    const docker = fs.readFileSync(path.join(bin, 'docker'), 'utf8');
    fs.writeFileSync(
      path.join(bin, 'docker'),
      docker.replace('  logs) cat "$(dirname "$0")/console" ;;', '  logs) exec "$(dirname "$0")/docker-logs" ;;'),
    );
    try {
      const up = door('bash', bin, ['up'], { folder, env: { FAILS: '100', STATE: 'restarting 1' } });
      assert.equal(up.status, 1);
      assert.ok(
        up.stderr.endsWith(
          'jukecord: jukecord stopped at its start:\n' +
            '  jukecord cannot reach its database: the user name or password was refused by database:3306\n' +
            'jukecord: Docker starts it again and again until ./jukecord down; ./jukecord logs -f follows its console\n',
        ),
        up.stderr,
      );
      // A console with no reason in it at all (an end from outside, say): its last lines, without the time, the level
      // and the part of jukecord, as the front door says the warnings.
      fs.writeFileSync(path.join(bin, 'console'), `${start}\n`);
      fs.rmSync(path.join(bin, 'reads'), { force: true });
      fs.rmSync(path.join(bin, 'tries'), { force: true });
      const bare = door('bash', bin, ['up'], { folder, env: { FAILS: '100', STATE: 'exited 0' } });
      assert.match(
        bare.stderr,
        /^jukecord: jukecord stopped at its start:\n {2}starting jukecord 9\.9\.9 data=\/data database=MySQL \(database:3306\) discord=browser-only\n/m,
      );
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  it('says each warning of a start that waits once, then that it is up', { skip: process.platform === 'win32' }, () => {
    const folder = checkout();
    const waiting = (seconds: string) =>
      `2026-11-26T19:00:0${seconds}.000Z warn  database: the database does not answer yet; trying again database=PostgreSQL (database:5432, database jukecord, without TLS) reason=database:5432 refused the connection inSeconds=${seconds}`;
    const bin = starting(
      ['2026-11-26T19:00:00.000Z info  jukecord: starting jukecord 9.9.9', waiting('1'), waiting('2'), ''].join('\n'),
    );
    try {
      const up = door('bash', bin, ['up'], { folder, env: { FAILS: '2', STATE: 'running 0' } });
      assert.equal(up.status, 0, up.stderr);
      assert.match(up.stdout, /^jukecord is up: http:\/\/localhost:8795$/m);
      assert.equal(
        up.stderr,
        "jukecord: made .env from .env.example; put the bot's token in it to use Discord (browser-only until then)\n" +
          'jukecord: the database does not answer yet; trying again database=PostgreSQL (database:5432, database jukecord, without TLS): database:5432 refused the connection\n',
      );
      assert.equal(tries(bin), 3);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  it('says a warning jukecord gave just before it was up, when it answers at the first ask', {
    skip: process.platform === 'win32',
  }, () => {
    const folder = checkout();
    // A start that warns and is up within a second (a new database on a data folder used before): the wait returned
    // at the first answer without reading the console, and the warning was never said.
    const bin = starting(
      [
        '2026-12-01T04:00:00.000Z info  jukecord: starting jukecord 9.9.9',
        '2026-12-01T04:00:00.300Z warn  jukecord: the database is new, though this data folder was used before: if its data was lost, put back the newest backup, jukecord-2026-11-30T04-30-00-000Z.db',
        '2026-12-01T04:00:00.600Z info  jukecord: the panel and the API are up listen=0.0.0.0:8795',
        '',
      ].join('\n'),
    );
    try {
      const up = door('bash', bin, ['up'], { folder, env: { FAILS: '0', STATE: 'running 0' } });
      assert.equal(up.status, 0, up.stderr);
      assert.ok(
        up.stderr.endsWith(
          'jukecord: the database is new, though this data folder was used before: if its data was lost, put back the newest backup, jukecord-2026-11-30T04-30-00-000Z.db\n',
        ),
        up.stderr,
      );
      assert.equal(tries(bin), 1);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe('the front door when its port is taken', () => {
  it('says which port and what to change, and leaves no container behind', {
    skip: process.platform === 'win32',
  }, () => {
    const folder = checkout();
    // Docker's two ways of saying it: another container publishes the port, or another program listens on it.
    for (const error of [
      'Bind for 127.0.0.1:8795 failed: port is already allocated',
      'failed to bind host port 127.0.0.1:8795/tcp: address already in use',
    ]) {
      // The container is made, its start fails, and Docker leaves it Created with the reason.
      const bin = stubDocker(
        [
          '      config) [ "$2" = --images ] && echo ghcr.io/example/jukecord:9.9.9 ;;',
          `      up) echo "Error response from daemon: failed to set up container networking: ${error}" >&2; exit 1 ;;`,
          '      ps) [ "$2" = -a ] && echo 0123456789ab ;;',
        ].join('\n'),
        `  inspect) echo "created failed to set up container networking: driver failed programming external connectivity on endpoint x: ${error}" ;;`,
      );
      try {
        const up = door('bash', bin, ['up'], { folder });
        assert.equal(up.status, 1);
        assert.match(
          up.stderr,
          /\njukecord: 127\.0\.0\.1:8795 is in use already \(by another program, or another copy of jukecord\): set JUKECORD_PORT in \.env to a free port \(JUKECORD_PORT=8796, say\), then run \.\/jukecord up again\n$/,
        );
        // The container that could not start was removed.
        assert.match(fs.readFileSync(path.join(bin, 'calls'), 'utf8'), /^compose rm -f jukecord$/m);
      } finally {
        fs.rmSync(bin, { recursive: true, force: true });
      }
    }
    fs.rmSync(folder, { recursive: true, force: true });
  });
});

describe('the front door and the image', () => {
  it("builds the checkout's image before the first start and at an update, with a database beside jukecord too", {
    skip: process.platform === 'win32',
  }, () => {
    const folder = checkout();
    // No image yet. Compose lists the project's images by their services' names: the database's (compose.override.yaml,
    // as the guide sets it) comes first. What is built, started or pulled is said.
    const bin = stubDocker(
      [
        '      config) [ "$2" = --images ] && printf "postgres:18-alpine\\njukecord:local\\n" ;;',
        '      build | up | pull) echo "compose $*" ;;',
        '      ps) echo 0123456789ab ;;',
        '      exec | port) ;;',
      ].join('\n'),
      '  image) exit 1 ;;',
    );
    try {
      const up = door('bash', bin, ['up'], { folder });
      assert.equal(up.status, 0, up.stderr);
      // The database's image was taken for jukecord's, and Compose went to pull jukecord:local, which no registry has.
      assert.match(up.stdout, /^compose build\ncompose up -d$/m);
      const update = door('bash', bin, ['update'], { folder });
      assert.equal(update.status, 0, update.stderr);
      assert.match(update.stdout, /^compose build --pull\ncompose up -d$/m);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  it('says that an update builds the checkout as it is, and that git pull brings a newer jukecord into a clone', {
    skip: process.platform === 'win32' || spawnSync('git', ['--version']).status !== 0,
  }, () => {
    const folder = checkout();
    // This checkout's image is there; what is built or started is said.
    const bin = stubDocker(
      [
        '      config) [ "$2" = --images ] && echo jukecord:local ;;',
        '      build | up) echo "compose $*" ;;',
        '      ps) echo 0123456789ab ;;',
        '      exec | port) ;;',
      ].join('\n'),
    );
    try {
      // A copy of the source, no clone: the source as it is, and nothing of git.
      const copy = door('bash', bin, ['update'], { folder });
      assert.equal(copy.status, 0, copy.stderr);
      assert.match(copy.stderr, /^jukecord: building this checkout as it is \(this version\)$/m);
      // A clone of its own: rebuilt as it is, which an update right after a release did without a word, and git pull
      // named as the way to a newer jukecord, before the build.
      const git = (...args: string[]) => spawnSync('git', ['-C', folder, ...args], { encoding: 'utf8' });
      assert.equal(git('init', '-q').status, 0);
      const identity = ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid'];
      assert.equal(git(...identity, 'commit', '-q', '--allow-empty', '-m', 'a clone').status, 0);
      const clone = door('bash', bin, ['update'], { folder });
      assert.equal(clone.status, 0, clone.stderr);
      assert.match(
        clone.stderr,
        /^jukecord: building this checkout as it is \(this version \([0-9a-f]{12}(-dirty)?\)\); a newer jukecord comes into it with git pull, before \.\/jukecord update$/m,
      );
      assert.match(clone.stdout, /^compose build --pull\ncompose up -d$/m);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  it('pulls a released image before the first start, and says why when it cannot be pulled', {
    skip: process.platform === 'win32',
  }, () => {
    const folder = checkout();
    // JUKECORD_IMAGE names a released image that is not here, and Docker's pull of it fails as for a mistyped tag:
    // Compose went on from its own failed pull to a build, and stopped on the build's refusal, a build nobody asked for.
    const refused =
      'Error response from daemon: manifest for ghcr.io/example/jukecord:9.9.9 not found: manifest unknown';
    // Compose's up, as with an image it cannot pull: it builds instead, and the build stops on the released image.
    const built =
      'echo "resolve : lstat /checkout/JUKECORD_IMAGE-is-a-released-image-pulled-not-built: no such file or directory" >&2; exit 17';
    // Compose's answers for a checkout with a database beside jukecord (compose.override.yaml, as the guide sets it):
    // `config --images jukecord` lists the database's image too, since jukecord depends on it, and `config` shows each
    // service's own. Both lines went to docker pull as one name.
    const compose = (image: string, others = 'postgres:18-alpine') =>
      [
        `      config) case "$2" in --images) printf '%s\\n%s\\n' '${image}' '${others}' ;; '') cat "$(dirname "$0")/config.yaml" ;; esac ;;`,
        'config.yaml',
        [
          'name: jukecord',
          'services:',
          '  database:',
          `    image: ${others}`,
          '  jukecord:',
          '    depends_on:',
          '      database:',
          '        condition: service_healthy',
          `    image: ${image}`,
          'volumes:',
          '  jukecord-data: {}',
          '',
        ].join('\n'),
      ] as const;
    // Docker's pull: one name a pull (a name of two lines is no name), then what is given.
    const pull = (then: string) =>
      `[ "$(printf '%s' "$2" | wc -l)" -eq 0 ] || { echo "invalid reference format" >&2; exit 1; }; ${then}`;
    const docker = (pulled: string, up: string, image = 'ghcr.io/example/jukecord:9.9.9') => {
      const [config, name, text] = compose(image);
      const bin = stubDocker(
        [config, `      up) ${up} ;;`].join('\n'),
        `  image) exit 1 ;;\n  pull) ${pull(pulled)} ;;`,
      );
      fs.writeFileSync(path.join(bin, name), text);
      return bin;
    };
    const failing = docker(`echo "${refused}" >&2; exit 1`, built);
    const pulling = docker('echo "pulled $2"', 'echo "compose $*"');
    // An image an override names for jukecord, with JUKECORD_IMAGE not set: Compose's own (a pull, else a build).
    const own = docker('echo "pulled $2"', 'echo "compose $*"', 'example/jukecord:dev');
    const env = { JUKECORD_IMAGE: 'ghcr.io/example/jukecord:9.9.9' };
    try {
      const up = door('bash', failing, ['up'], { folder, env });
      assert.equal(up.status, 1);
      assert.match(
        up.stderr,
        new RegExp(
          `\\n${refused}\\njukecord: ghcr\\.io/example/jukecord:9\\.9\\.9 could not be pulled, as Docker says above: check JUKECORD_IMAGE in \\.env, and that Docker reaches its registry \\(behind a proxy, Docker needs one of its own\\)\\n$`,
        ),
      );
      // Nothing was started, nor built.
      assert.doesNotMatch(up.stderr, /pulled-not-built/);
      assert.doesNotMatch(fs.readFileSync(path.join(failing, 'calls'), 'utf8'), /^compose (up|build)/m);
      // jukecord's own image pulled, alone (Compose pulls the database's), then started.
      const pulled = door('bash', pulling, ['up'], { folder, env });
      assert.equal(pulled.status, 0, pulled.stderr);
      assert.match(pulled.stdout, /^pulled ghcr\.io\/example\/jukecord:9\.9\.9\ncompose up -d$/m);
      // Without JUKECORD_IMAGE, an image of the checkout's own naming is Compose's to pull or build, as before.
      const mine = door('bash', own, ['up'], { folder });
      assert.equal(mine.status, 0, mine.stderr);
      assert.doesNotMatch(fs.readFileSync(path.join(own, 'calls'), 'utf8'), /^pull /m);
      assert.match(mine.stdout, /^compose up -d$/m);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      for (const bin of [failing, pulling, own]) fs.rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe('a MySQL or MariaDB beside jukecord', () => {
  it('is found healthy with whichever of mysqladmin and mariadb-admin its image has, in the guide and the split', {
    skip: process.platform === 'win32',
  }, () => {
    // MariaDB 11 has only mariadb-admin, MySQL only mysqladmin (MariaDB 10.11 both). A check that asked mysqladmin
    // alone never passed on MariaDB 11 ("mysqladmin: not found"), and `./jukecord up` waited three minutes for it, then
    // stopped on Compose's "is unhealthy".
    // The command of a CMD-SHELL check, on one line or as Biome wraps a long one.
    const check = (text: string) => /test:\s*\[\s*CMD-SHELL,\s*'([^']*)'/.exec(text)?.[1] ?? '';
    const split = check(read('deploy/split/compose.mysql.yaml'));
    const block = /^# compose\.override\.yaml: a MySQL or MariaDB for jukecord[\s\S]*?^```$/m.exec(
      read('docs/INSTALL.md'),
    );
    assert.ok(block, 'docs/INSTALL.md gives no MySQL or MariaDB beside jukecord');
    assert.equal(check(block[0]), split, 'the guide and the split check a MySQL or MariaDB otherwise');
    // The check as the container's sh runs it ($$ is Compose's $), in an image with one program, the other, both or
    // none: each stands in for the real one, answering a ping as a server that is up does.
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-health-'));
    try {
      for (const [tools, healthy] of [
        [['mariadb-admin'], true],
        [['mysqladmin'], true],
        [['mariadb-admin', 'mysqladmin'], true],
        [[], false],
      ] as const) {
        const bin = fs.mkdtempSync(path.join(folder, 'image-'));
        for (const tool of tools) {
          fs.writeFileSync(path.join(bin, tool), '#!/bin/sh\n[ "$1" = ping ] && echo "mysqld is alive"\n', {
            mode: 0o755,
          });
        }
        const ran = spawnSync('/bin/sh', ['-c', split.replaceAll('$$', '$')], {
          env: { PATH: bin, MYSQL_PASSWORD: 'choose-a-password' },
          encoding: 'utf8',
        });
        assert.equal(ran.status === 0, healthy, `${tools.join(' and ') || 'neither'}: ${ran.stderr}`);
      }
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('the front door when a service jukecord waits for is not healthy', () => {
  // Compose's last line names a container only, after minutes of waiting, and says "is unhealthy" also of one that
  // ended at its start when Docker starts it again (the guide's restart policy): nothing said which service, or where
  // to look. Each service's line in Docker's record (service, state, last exit code, restarts, health) and in Compose's
  // status, as both gave them for a MariaDB that ends at once, are the stub's files "states" and "status".
  const docker = (said: string, lines: readonly (readonly [string, string])[]) => {
    const bin = stubDocker(
      [
        '      config) [ "$2" = --images ] && printf "mariadb:11.8\\njukecord:local\\n" ;;',
        `      up) echo "dependency failed to start: container jukecord-database-1 ${said}" >&2; exit 1 ;;`,
        '      ps) case "$*" in *--format*) cat "$(dirname "$0")/status" ;; *-q*jukecord*) echo 0j ;; *-q*) printf "0d\\n0j\\n" ;; esac ;;',
      ].join('\n'),
      '  inspect) case "$*" in *.RestartCount*) cat "$(dirname "$0")/states" ;; esac ;;',
    );
    const all = [...lines, ['jukecord created 0 0 ', 'jukecord Created']] as const;
    fs.writeFileSync(path.join(bin, 'states'), all.map(([state]) => `${state}\n`).join(''));
    fs.writeFileSync(path.join(bin, 'status'), all.map(([, status]) => `${status}\n`).join(''));
    return bin;
  };
  const said = (name: string, what: string) =>
    `jukecord: ${name} ${what}, so jukecord was not started: docker compose logs ${name} says why\n`;

  it('names the service, and where its own words are', { skip: process.platform === 'win32' }, () => {
    const folder = checkout();
    const bin = docker('is unhealthy', [['database running 0 0 unhealthy', 'database Up 3 minutes (unhealthy)']]);
    try {
      const up = door('bash', bin, ['up'], { folder });
      assert.equal(up.status, 1);
      assert.ok(
        up.stderr.endsWith(
          'dependency failed to start: container jukecord-database-1 is unhealthy\n' +
            said('database', 'did not become healthy'),
        ),
        up.stderr,
      );
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  it('names one that ended at its start, whether Docker started it again or not', {
    skip: process.platform === 'win32',
  }, () => {
    const folder = checkout();
    // A MariaDB refusing a data folder another major version made, or a variable mistyped, ends at once. Under the
    // guide's restart policy Docker starts it again, and it is read between two starts or up again; without one, it
    // stays ended. No line named it: its status said neither "(unhealthy)" nor anything else that was looked for.
    const cases = [
      [
        'is unhealthy',
        ['database restarting 1 3 unhealthy', 'database Restarting (1) Less than a second ago'],
        'ended at its start (exit code 1)',
      ],
      [
        'is unhealthy',
        ['database running 0 1 starting', 'database Up 1 second (health: starting)'],
        'ended at its start',
      ],
      [
        'exited (1)',
        ['database exited 1 0 unhealthy', 'database Exited (1) 1 second ago'],
        'ended at its start (exit code 1)',
      ],
    ] as const;
    try {
      for (const [compose, line, words] of cases) {
        const bin = docker(compose, [line]);
        const up = door('bash', bin, ['up'], { folder });
        fs.rmSync(bin, { recursive: true, force: true });
        assert.equal(up.status, 1, line[1]);
        assert.ok(
          up.stderr.endsWith(`container jukecord-database-1 ${compose}\n${said('database', words)}`),
          `${line[1]}: ${up.stderr}`,
        );
      }
      // A one-time setup that ended as it should, and a database that is healthy, are no cause: nothing is said of
      // them, whatever else stopped jukecord.
      const bin = docker('is unhealthy', [
        ['setup exited 0 0 ', 'setup Exited (0) 9 seconds ago'],
        ['database running 0 2 healthy', 'database Up 2 minutes (healthy)'],
      ]);
      const up = door('bash', bin, ['up'], { folder });
      fs.rmSync(bin, { recursive: true, force: true });
      assert.equal(up.status, 1);
      assert.ok(up.stderr.endsWith('container jukecord-database-1 is unhealthy\n'), up.stderr);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('the front door when an update cannot pull an image', () => {
  it("says jukecord's own as JUKECORD_IMAGE's, and names any other with its service", {
    skip: process.platform === 'win32',
  }, () => {
    const folder = checkout();
    // The update pulled every image of the project with one `compose pull`, and said "check JUKECORD_IMAGE" whatever
    // failed: Docker Hub refusing the database's image (too many pulls from one address), say. Compose's answers for a
    // released jukecord with a PostgreSQL beside it (the guide's); its pull fails when the service given, or all of
    // them, has the image that fails, and Compose 2.24 then names the service alone.
    const docker = (pull: string, failing: string, said: string) =>
      stubDocker(
        [
          `      config) case "$2" in --images) printf 'postgres:18-alpine\\nghcr.io/example/jukecord:9.9.9\\n' ;; --services) printf 'database\\njukecord\\n' ;; '') printf 'services:\\n  database:\\n    image: postgres:18-alpine\\n  jukecord:\\n    image: ghcr.io/example/jukecord:9.9.9\\n' ;; esac ;;`,
          `      pull) case " $* " in *" ${failing} "* | " pull ") echo "${said}" >&2; exit 18 ;; *) echo "compose $*" ;; esac ;;`,
          '      up | exec | port) ;;',
          '      ps) echo 0123456789ab ;;',
        ].join('\n'),
        `  pull) ${pull} ;;`,
      );
    const refused = 'Error response from daemon: manifest unknown';
    const theirs = docker('echo "pulled $2"', 'database', ' database Error');
    const ours = docker(`echo "${refused}" >&2; exit 1`, 'jukecord', refused);
    const env = { JUKECORD_IMAGE: 'ghcr.io/example/jukecord:9.9.9' };
    try {
      const other = door('bash', theirs, ['update'], { folder, env });
      assert.equal(other.status, 1);
      // jukecord's own pulled first, by Docker, and not pulled again by Compose.
      assert.match(other.stdout, /^pulled ghcr\.io\/example\/jukecord:9\.9\.9$/m);
      assert.doesNotMatch(fs.readFileSync(path.join(theirs, 'calls'), 'utf8'), /^compose pull jukecord$/m);
      assert.ok(
        other.stderr.endsWith(
          ' database Error\n' +
            'jukecord: postgres:18-alpine could not be pulled for database, as Docker says above: check that Docker reaches its registry (behind a proxy, Docker needs one of its own)\n',
        ),
        other.stderr,
      );
      // Nothing was started on the older images.
      assert.doesNotMatch(fs.readFileSync(path.join(theirs, 'calls'), 'utf8'), /^compose up/m);
      const own = door('bash', ours, ['update'], { folder, env });
      assert.equal(own.status, 1);
      assert.ok(
        own.stderr.endsWith(
          `${refused}\n` +
            'jukecord: ghcr.io/example/jukecord:9.9.9 could not be pulled, as Docker says above: check JUKECORD_IMAGE in .env, and that Docker reaches its registry (behind a proxy, Docker needs one of its own)\n',
        ),
        own.stderr,
      );
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      for (const bin of [theirs, ours]) fs.rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe('the front door when the image cannot be made', () => {
  it('says what to check after a build that failed, at the first start and at an update', {
    skip: process.platform === 'win32',
  }, () => {
    const folder = checkout();
    // BuildKit's last line when the build cannot reach the internet (no way out, or a proxy not yet in .env): it was
    // the last word, and the front door ended with Compose's exit code.
    const failed = 'failed to solve: process did not complete successfully: exit code: 100';
    const bin = stubDocker(
      [
        '      config) [ "$2" = --images ] && echo jukecord:local ;;',
        `      build) echo "${failed}" >&2; exit 17 ;;`,
        '      up) echo "compose $*" ;;',
      ].join('\n'),
      '  image) exit 1 ;;',
    );
    try {
      for (const words of [['up'], ['update']]) {
        const ran = door('bash', bin, words, { folder });
        assert.equal(ran.status, 1, `${words}: ${ran.stderr}`);
        assert.ok(
          ran.stderr.endsWith(
            `${failed}\n` +
              'jukecord: the image could not be built; the lines above say why\n' +
              'jukecord: the build downloads from the internet: behind a proxy, set HTTPS_PROXY and HTTP_PROXY in .env and give Docker a proxy of its own (docs/INSTALL.md#behind-a-proxy); a released image needs no build (JUKECORD_IMAGE in .env)\n',
          ),
          `${words}: ${ran.stderr}`,
        );
        // Nothing started after it.
        assert.doesNotMatch(ran.stdout, /^compose up/m, `${words}`);
      }
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe("the front door and the checkout's own image", () => {
  it('builds the image again when the one under its name is from another source, and says why', {
    skip: process.platform === 'win32',
  }, () => {
    // A Docker that has an image under this project's name, built from another source: up ran it without a word (a
    // fresh clone of 0.5.0 on 0.4.0's image, its database still at schema 10). The labels are what `docker image
    // inspect` gives (version, revision); the image's own package.json what `docker run ... node -p` reads.
    const docker = (labels: string, content = '') =>
      stubDocker(
        [
          '      config) [ "$2" = --images ] && echo jukecord-jukecord:local ;;',
          '      build) echo "compose build version=$JUKECORD_BUILD_VERSION revision=$JUKECORD_BUILD_REVISION" ;;',
          '      up) echo "compose up" ;;',
          '      ps) echo 0123456789ab ;;',
          '      exec | port) ;;',
        ].join('\n'),
        [`  image) echo "${labels}" ;;`, `  run) echo "${content}" ;;`].join('\n'),
      );
    const folder = checkout();
    fs.writeFileSync(path.join(folder, 'src', 'version.ts'), "export const VERSION = '0.5.0';\n");
    const bins: string[] = [];
    // What up said, and whether it built (with what source given to the build), for these labels.
    const up = (labels: string, content = '') => {
      const bin = docker(labels, content);
      bins.push(bin);
      const ran = door('bash', bin, ['up'], { folder });
      assert.equal(ran.status, 0, ran.stderr);
      return {
        said: ran.stderr.split('\n').filter((line) => line.startsWith('jukecord: the image here')),
        built: /^compose build version=(\S*) revision=(\S*)$/m.exec(ran.stdout)?.slice(1),
      };
    };
    try {
      // A copy without its history: versions compared, the labels' or else the image's own.
      assert.deepEqual(up('0.4.0 unknown'), {
        said: ["jukecord: the image here is from 0.4.0; building this checkout's 0.5.0"],
        built: ['0.5.0', ''],
      });
      assert.deepEqual(up('dev unknown', '0.4.0'), {
        said: ["jukecord: the image here is from 0.4.0; building this checkout's 0.5.0"],
        built: ['0.5.0', ''],
      });
      assert.deepEqual(up('0.5.0 unknown'), { said: [], built: undefined });
      assert.deepEqual(up('dev unknown', '0.5.0'), { said: [], built: undefined });
      // A clone: revisions compared, and the build given this one.
      const git = (...words: string[]) =>
        execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...words], {
          encoding: 'utf8',
        }).trim();
      git('init', '-q');
      // Its files in the commit, as a clone has them (left out, they are edits not in the revision: -dirty).
      git('add', '-A');
      git('commit', '-q', '-m', 'this checkout');
      const mine = git('rev-parse', 'HEAD');
      const other = 'f'.repeat(40);
      assert.deepEqual(up(`0.5.0 ${other}`), {
        said: [
          `jukecord: the image here is from 0.5.0 (${other.slice(0, 12)}); building this checkout's 0.5.0 (${mine.slice(0, 12)})`,
        ],
        built: ['0.5.0', mine],
      });
      assert.deepEqual(up(`0.5.0 ${mine}`), { said: [], built: undefined });
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      for (const bin of bins) fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  it("names each copy's image for its project, and never jukecord:local, which older copies run", (context) => {
    // Every copy built and ran jukecord:local: a second copy's update built the newer one, and the first copy, a 0.4.0
    // checkout left as it was, ran it at its next up (its systemd unit's at boot), its database moved to schema 11.
    assert.match(
      read('compose.yaml'),
      /^ {4}image: \$\{JUKECORD_IMAGE:-\$\{COMPOSE_PROJECT_NAME:-jukecord\}-jukecord:local\}$/m,
    );
    assert.match(
      read('deploy/split/compose.yaml'),
      /^ {2}image: \$\{JUKECORD_IMAGE:-\$\{COMPOSE_PROJECT_NAME:-jukecord-split\}-jukecord:local\}$/m,
    );
    if (spawnSync('docker', ['compose', 'version']).status !== 0) return context.skip('no Docker Compose here');
    // As this machine's Compose names them, for one process, a second copy, the split and a released image.
    const images = (file: string, env: Record<string, string> = {}) => {
      const ran = spawnSync('docker', ['compose', '-f', file, 'config', '--images'], {
        encoding: 'utf8',
        env: { ...process.env, JUKECORD_DB_PASSWORD: 'x', JUKECORD_INTERNAL_SECRET: 'y', ...env },
      });
      assert.equal(ran.status, 0, ran.stderr);
      return [
        ...new Set(
          ran.stdout
            .trim()
            .split('\n')
            .filter((image) => /jukecord/.test(image)),
        ),
      ];
    };
    assert.deepEqual(images('compose.yaml'), ['jukecord-jukecord:local']);
    assert.deepEqual(images('compose.yaml', { COMPOSE_PROJECT_NAME: 'jukecord-second' }), [
      'jukecord-second-jukecord:local',
    ]);
    assert.deepEqual(images('deploy/split/compose.yaml'), ['jukecord-split-jukecord:local']);
    assert.deepEqual(images('compose.yaml', { JUKECORD_IMAGE: 'ghcr.io/example/jukecord:9.9.9' }), [
      'ghcr.io/example/jukecord:9.9.9',
    ]);
  });

  it("takes a revision from the checkout's own history only, and marks one built from edits", {
    skip: process.platform === 'win32',
  }, () => {
    // A copy with no history of its own unpacked inside another repository took that repository's revision, so that
    // each commit there built the image again; and an image built from edits was labelled as the clean revision, and
    // stayed once the edits were gone.
    const docker = (labels: string) =>
      stubDocker(
        [
          '      config) [ "$2" = --images ] && echo jukecord-jukecord:local ;;',
          '      build) echo "compose build version=$JUKECORD_BUILD_VERSION revision=$JUKECORD_BUILD_REVISION" ;;',
          '      up) echo "compose up" ;;',
          '      ps) echo 0123456789ab ;;',
          '      exec | port) ;;',
        ].join('\n'),
        `  image) echo "${labels}" ;;`,
      );
    const outer = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-outer-')));
    const bins: string[] = [];
    const git = (folder: string, ...words: string[]) =>
      execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...words], {
        encoding: 'utf8',
      }).trim();
    const up = (folder: string, labels: string) => {
      const bin = docker(labels);
      bins.push(bin);
      const ran = door('bash', bin, ['up'], { folder });
      assert.equal(ran.status, 0, ran.stderr);
      return {
        said: ran.stderr.split('\n').filter((line) => line.startsWith('jukecord: the image here')),
        built: /^compose build version=(\S*) revision=(\S*)$/m.exec(ran.stdout)?.slice(1),
      };
    };
    try {
      // The checkout as a folder of another repository, which has commits of its own: its revision is none of the
      // checkout's, and the version decides.
      git(outer, 'init', '-q');
      git(outer, 'commit', '-q', '--allow-empty', '-m', 'the outer repository');
      const inner = path.join(outer, 'jukecord');
      fs.cpSync(checkout(), inner, { recursive: true });
      fs.writeFileSync(path.join(inner, 'src', 'version.ts'), "export const VERSION = '0.5.0';\n");
      assert.deepEqual(up(inner, '0.5.0 unknown'), { said: [], built: undefined });
      assert.deepEqual(up(inner, '0.4.0 unknown'), {
        said: ["jukecord: the image here is from 0.4.0; building this checkout's 0.5.0"],
        built: ['0.5.0', ''],
      });
      // The checkout's own history, then an edit to what goes into the image: a revision of its own, marked.
      const own = checkout();
      fs.writeFileSync(path.join(own, 'src', 'version.ts'), "export const VERSION = '0.5.0';\n");
      git(own, 'init', '-q');
      git(own, 'add', '-A');
      git(own, 'commit', '-q', '-m', 'the checkout');
      const clean = git(own, 'rev-parse', 'HEAD');
      fs.appendFileSync(path.join(own, 'src', 'version.ts'), '// an edit\n');
      assert.deepEqual(up(own, `0.5.0 ${clean}`), {
        said: [
          `jukecord: the image here is from 0.5.0 (${clean.slice(0, 12)}); building this checkout's 0.5.0 (${clean.slice(0, 12)}-dirty)`,
        ],
        built: ['0.5.0', `${clean}-dirty`],
      });
      // The edit gone: the image built from it is built again.
      git(own, 'checkout', '-q', '--', 'src/version.ts');
      assert.deepEqual(up(own, `0.5.0 ${clean}-dirty`), {
        said: [
          `jukecord: the image here is from 0.5.0 (${clean.slice(0, 12)}-dirty); building this checkout's 0.5.0 (${clean.slice(0, 12)})`,
        ],
        built: ['0.5.0', clean],
      });
      fs.rmSync(own, { recursive: true, force: true });
    } finally {
      fs.rmSync(outer, { recursive: true, force: true });
      for (const bin of bins) fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  it('says the image a container runs by its name only when it runs that one, and else that it runs an older', {
    skip: process.platform === 'win32',
  }, () => {
    // After an update with nothing new, the name went to the same build made again (Docker's containerd store makes it
    // a new image), and the running container's image was shown as a sha256. Named in its place, the name hid an older
    // image still running after a build by hand, or after an update whose start failed.
    const sha = `sha256:${'a'.repeat(64)}`;
    const revision = 'b'.repeat(40);
    // The container's image and labels, and the name's: an id, a version, a revision.
    const docker = (running: string, named: string) =>
      stubDocker(
        [
          '      config) [ "$2" = --images ] && echo jukecord-jukecord:local ;;',
          `      ps) case "$*" in *-q*) echo 0123456789ab ;; *) printf 'NAME                  IMAGE   STATUS\\njukecord-jukecord-1   ${sha}   Up 12 seconds (healthy)\\n' ;; esac ;;`,
          '      exec) shift 6; echo "inside: $*" ;;',
        ].join('\n'),
        [`  inspect) echo "${running}" ;;`, `  image) echo "${named}" ;;`].join('\n'),
      );
    const bins: string[] = [];
    const status = (running: string, named: string) => {
      const bin = docker(running, named);
      bins.push(bin);
      const ran = door('bash', bin, ['status']);
      assert.equal(ran.status, 0, ran.stderr);
      return ran;
    };
    // In the sha256's place and width, so that the columns stay in line.
    const named = `jukecord-jukecord-1   ${'jukecord-jukecord:local'.padEnd(71)}   Up 12 seconds (healthy)\n`;
    try {
      // The very image the name gives.
      assert.ok(status(`${sha} 0.5.0 ${revision}`, `${sha} 0.5.0 ${revision}`).stdout.includes(named));
      // The same build made again (containerd's store): another id, the same version and revision.
      assert.ok(
        status(`${sha} 0.5.0 ${revision}`, `sha256:${'c'.repeat(64)} 0.5.0 ${revision}`).stdout.includes(named),
      );
      // Another build under the name since (by hand, or an update whose start failed): the sha256 stays, and is said.
      for (const [running, built] of [
        [`${sha} 0.5.0 ${revision}`, `sha256:${'c'.repeat(64)} dev unknown`],
        [`${sha} 0.4.0 ${'d'.repeat(40)}`, `sha256:${'c'.repeat(64)} 0.5.0 ${revision}`],
        [`${sha} dev unknown`, `sha256:${'c'.repeat(64)} dev unknown`],
      ]) {
        const older = status(running ?? '', built ?? '');
        assert.match(older.stdout, new RegExp(`^jukecord-jukecord-1   ${sha}   Up`, 'm'), `${running} / ${built}`);
        assert.equal(
          older.stderr,
          'jukecord: the container runs an older image than jukecord-jukecord:local, which was built since: ./jukecord up starts it on that one\n',
        );
      }
    } finally {
      for (const bin of bins) fs.rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe('the front door with BusyBox', () => {
  it('knows a command of the first line of the list, with a sed that writes a line at a time', {
    skip: process.platform === 'win32',
  }, () => {
    const bin = stubDocker('      ps) ;;');
    try {
      // BusyBox's sed writes each line as it finds it, so a reader that stops early leaves it writing into a closed
      // pipe: here the first line comes, then a pause, then the rest, as when the reader has already gone.
      const sed = spawnSync('sh', ['-c', 'command -v sed'], { encoding: 'utf8' }).stdout.trim();
      fs.writeFileSync(
        path.join(bin, 'sed'),
        `#!/bin/sh\n"${sed}" "$@" | { IFS= read -r line && printf '%s\\n' "$line" && sleep 1; cat; }\n`,
        { mode: 0o755 },
      );
      // np is the first command of src/cli/commands.ts: the whole list was taken for not having it.
      const ran = door('bash', bin, ['np']);
      assert.equal(ran.stderr, 'jukecord: jukecord is not running here (./jukecord up)\n');
      assert.equal(ran.status, 1);
    } finally {
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe('the front door starting jukecord beside a database', () => {
  it('reads the images Compose names whole, so a second one does not end `up` silently', () => {
    // A Docker that starts things, and whose Compose names two images (jukecord's and a database's beside it), the
    // second a moment after the first, as a real one may under load: a reader that left after the first line cut it
    // off, and `up` ended with no word at all (255 with Docker's own CLI).
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-docker-'));
    try {
      fs.writeFileSync(
        path.join(bin, 'docker'),
        [
          '#!/bin/sh',
          'case "$1" in',
          '  info) echo 27.0.0 ;;',
          '  image) exit 0 ;;',
          '  compose)',
          '    case "$2" in',
          '      version) echo v2.30.0 ;;',
          '      config) [ "$3" = --images ] && { echo jukecord:local; sleep 1; echo mysql:8.0; } ;;',
          '      port) echo 127.0.0.1:8795 ;;',
          '    esac ;;',
          'esac',
          'exit 0',
          '',
        ].join('\n'),
        { mode: 0o755 },
      );
      const checkout = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-checkout-'));
      try {
        // The front door in a checkout of its own, with an .env of its own (it makes one from the example).
        for (const file of ['jukecord', '.env.example']) fs.copyFileSync(file, path.join(checkout, file));
        const up = spawnSync('bash', [path.join(checkout, 'jukecord'), 'up'], {
          encoding: 'utf8',
          env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, TZ: 'UTC' },
        });
        assert.equal(up.status, 0, `exit ${up.status}: ${up.stderr}`);
        assert.match(up.stdout, /^jukecord is up: http:\/\/localhost:8795\n/);
      } finally {
        fs.rmSync(checkout, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe('the front door with jukecord running', () => {
  it("leaves the words it does not know to the running jukecord's own command, its help for a command too", () => {
    // A Docker whose jukecord runs: the command inside prints what it was asked (an image newer than this checkout
    // knows commands the checkout does not).
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-docker-'));
    try {
      fs.writeFileSync(
        path.join(bin, 'docker'),
        [
          '#!/bin/sh',
          'case "$1" in',
          '  info) echo 27.0.0 ;;',
          '  compose)',
          '    case "$2" in',
          '      version) echo v2.30.0 ;;',
          '      ps) echo 0123456789ab ;;',
          // exec [-T|-it] -e TZ=... jukecord jukecord ARGS: what follows the service and the command, and what came on
          // its standard input when a word of it is "-" (or an option's value is: --ca=-).
          '      exec) shift 7; echo "inside: $*"; case " $* " in *" - "* | *"=- "*) cat ;; esac ;;',
          '    esac ;;',
          'esac',
          'exit 0',
          '',
        ].join('\n'),
        { mode: 0o755 },
      );
      const front = (...words: string[]) =>
        spawnSync('bash', ['jukecord', ...words], {
          encoding: 'utf8',
          env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` },
        });
      const newer = front('karaoke', 'on');
      assert.equal(newer.status, 0, newer.stderr);
      assert.equal(newer.stdout, 'inside: karaoke on\n');
      // help with a command: that command's help, from the command that runs it (the whole list was printed).
      const help = front('help', 'add');
      assert.equal(help.status, 0, help.stderr);
      assert.equal(help.stdout, 'inside: help add\n');
      // A playlist imported from a file where the command was typed: the command inside gets its text on its standard
      // input, the options and their values left as they are.
      const typed = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-typed-'));
      try {
        fs.writeFileSync(path.join(typed, 'friday.m3u'), '#EXTM3U\nhttps://example.com/a\n');
        const fromHere = (...words: string[]) =>
          spawnSync('bash', [path.resolve('jukecord'), ...words], {
            encoding: 'utf8',
            cwd: typed,
            env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` },
          });
        const imported = fromHere('playlist', 'import', '--guild', '1234', 'Friday night', 'friday.m3u', '--json');
        assert.equal(imported.status, 0, imported.stderr);
        assert.equal(
          imported.stdout,
          'inside: playlist import --guild 1234 Friday night - --json\n#EXTM3U\nhttps://example.com/a\n',
        );
        // The options before the command, as the help shows them ("jukecord [--guild ID] <command>"): the file is
        // handed over all the same (its name reached the command, which could not open it inside the container).
        const first = fromHere('--guild', '1234', '--json', 'playlist', 'import', 'Friday night', 'friday.m3u');
        assert.equal(first.status, 0, first.stderr);
        assert.equal(
          first.stdout,
          'inside: --guild 1234 --json playlist import Friday night -\n#EXTM3U\nhttps://example.com/a\n',
        );
        // The certificate authorities to import, and the ones a test trusts, likewise; one file at a time, and not
        // with a password that comes on the standard input as well.
        fs.writeFileSync(
          path.join(typed, 'home-root.pem'),
          '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n',
        );
        const pem = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n';
        const authorities = fromHere('settings', 'ca', 'import', 'home-root.pem');
        assert.equal(authorities.status, 0, authorities.stderr);
        assert.equal(authorities.stdout, `inside: settings ca import -\n${pem}`);
        for (const option of [['--ca', 'home-root.pem'], ['--ca=home-root.pem']]) {
          const tested = fromHere('settings', 'test-cache', 'rediss://cache.example.net:6380', ...option);
          assert.equal(tested.status, 0, tested.stderr);
          assert.equal(
            tested.stdout,
            `inside: settings test-cache rediss://cache.example.net:6380 ${option.length === 2 ? '--ca -' : '--ca=-'}\n${pem}`,
          );
        }
        const both = fromHere(
          'settings',
          'test-database',
          'postgres://db.example.net/j',
          '--password',
          '-',
          '--ca',
          'home-root.pem',
        );
        assert.equal(both.status, 2);
        assert.match(both.stderr, /--password - and .*home-root\.pem would both come on the standard input from here/);
        // A file that is not there is a typing mistake here; nothing reaches the command.
        const missing = fromHere('playlist', 'import', 'Friday', 'gone.m3u');
        assert.equal(missing.status, 2);
        assert.match(missing.stderr, /gone\.m3u is not there/);
        assert.equal(missing.stdout, '');
        // The standard input given already, and every other playlist command: passed on as they are.
        assert.equal(fromHere('playlist', 'export', 'Friday').stdout, 'inside: playlist export Friday\n');
      } finally {
        fs.rmSync(typed, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  it('passes the words after status and version on, and leaves the container out of an answer in JSON', {
    skip: process.platform === 'win32',
  }, () => {
    // Running: ps names the container, and the command inside says what it was asked (exec -T -e TZ=... jukecord
    // jukecord WORDS).
    const bin = stubDocker('      ps) echo 0123456789ab ;;\n      exec) shift 6; echo "inside: $*" ;;');
    try {
      assert.equal(door('bash', bin, ['status']).stdout, '0123456789ab\ninside: status\n');
      // --json was left out, and the container's line came before the JSON.
      assert.equal(door('bash', bin, ['status', '--json']).stdout, 'inside: status --json\n');
      assert.equal(door('bash', bin, ['version', '--json']).stdout, 'inside: status --json\n');
      assert.equal(
        door('bash', bin, ['status', '--guild', '1234']).stdout,
        '0123456789ab\ninside: status --guild 1234\n',
      );
    } finally {
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  it('reads .env as Compose does: spaces around the =, a quoted value, a comment', {
    skip: process.platform === 'win32',
  }, () => {
    const folder = checkout();
    // Running: the command inside says the time zone it was given (exec -T -e TZ=... jukecord jukecord WORDS), and
    // makes its login link from the public address its environment has (Compose gave it the one in .env).
    const bin = stubDocker(
      [
        '      ps) echo 0123456789ab ;;',
        '      exec) zone=$4; shift 6; case "$1" in link) echo "https://music.example.com/auth/link/abc" ;; *) echo "$zone" ;; esac ;;',
        '      port) echo 127.0.0.1:8795 ;;',
      ].join('\n'),
    );
    try {
      fs.writeFileSync(
        path.join(folder, '.env'),
        'TZ = Pacific/Chatham\nexport JUKECORD_PUBLIC_URL="https://music.example.com" # the proxy\n',
      );
      // The public address read: the container's link is kept, not made again on this machine's address.
      assert.equal(door('bash', bin, ['open'], { folder }).stdout, 'https://music.example.com/auth/link/abc\n');
      // The time zone of .env, with none in the shell (this machine's took its place).
      assert.equal(
        door('bash', bin, ['status'], { folder, env: { TZ: '' } }).stdout,
        '0123456789ab\nTZ=Pacific/Chatham\n',
      );
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  it("reads the options that take a value as the jukecord command does, to find an import's file", () => {
    // The front door's list and the command's own (src/cli/main.ts VALUED) must be the same words.
    const door = /valued=' ([^']*) '/.exec(read('jukecord'))?.[1]?.split(' ') ?? [];
    const own = /const VALUED: ReadonlySet<string> = new Set\(\[([^\]]*)\]\)/.exec(read('src/cli/main.ts'))?.[1] ?? '';
    const words = [...own.matchAll(/'([a-z-]+)'/g)].map((match) => `--${match[1]}`);
    assert.ok(words.length > 5);
    assert.deepEqual([...door].sort(), [...words].sort());
  });
});

describe('the front door makes a backup', () => {
  // The jukecord command's answers to "backup" as the one in the image gives them, in words and under --json: done,
  // refused (a backups folder it may not write), and not answering. Each is what it printed on stdout, on stderr, and
  // its exit code; the words come from the command's own show, so a change to that line is caught here.
  const file = '/data/backups/jukecord-2026-11-13T04-31-39-453Z.db';
  const refusal =
    'could not write the backup: unable to open database: /data/backups/jukecord-2026-11-13T04-31-38-897Z.db.partial';
  const away = 'jukecord is not answering at http://127.0.0.1:8795 (connect ECONNREFUSED 127.0.0.1:8795)';
  const answers = {
    done: {
      code: 0,
      words: { out: COMMANDS.backup.show({ file, bytes: 172_032 }), err: '' },
      json: { out: JSON.stringify({ file, bytes: 172_032 }, null, 2), err: '' },
    },
    refused: {
      code: 1,
      words: { out: '', err: `jukecord: ${refusal}` },
      json: { out: '', err: JSON.stringify({ error: { code: 'invalid', message: refusal } }, null, 2) },
    },
    away: {
      code: 3,
      words: { out: '', err: away },
      json: { out: '', err: JSON.stringify({ error: { code: 'unreachable', message: away } }, null, 2) },
    },
  };

  // The front door, copied into a folder of its own (its backups folder is made there, not in this checkout), with a
  // Docker whose jukecord runs: the command inside answers as given, and what Compose was asked to copy out is logged.
  function backup(answer: (typeof answers)[keyof typeof answers]) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-backup-'));
    try {
      fs.copyFileSync('jukecord', path.join(folder, 'jukecord'));
      fs.writeFileSync(
        path.join(folder, 'docker'),
        [
          '#!/bin/sh',
          'case "$1" in',
          '  info) echo 27.0.0 ;;',
          '  compose)',
          '    case "$2" in',
          '      version) echo v2.30.0 ;;',
          '      ps) echo 0123456789ab ;;',
          // exec -T -e TZ=... jukecord jukecord ARGS: answered in words, or as JSON when --json is among them.
          '      exec)',
          '        shift 7',
          '        case " $* " in *" --json "*) out=$JSON_OUT err=$JSON_ERR ;; *) out=$WORDS_OUT err=$WORDS_ERR ;; esac',
          '        [ -z "$out" ] || printf "%s\\n" "$out"',
          '        [ -z "$err" ] || printf "%s\\n" "$err" >&2',
          '        exit "$CODE" ;;',
          // cp SERVICE:FILE DESTINATION: logged, and the destination made as Compose would.
          '      cp) printf "%s %s\\n" "$3" "$4" >> "$COPIED"; : > "$4" ;;',
          '    esac ;;',
          'esac',
          'exit 0',
          '',
        ].join('\n'),
        { mode: 0o755 },
      );
      const copied = path.join(folder, 'copied.log');
      const ran = spawnSync('bash', [path.join(folder, 'jukecord'), 'backup'], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${folder}:${process.env.PATH ?? ''}`,
          CODE: String(answer.code),
          WORDS_OUT: answer.words.out,
          WORDS_ERR: answer.words.err,
          JSON_OUT: answer.json.out,
          JSON_ERR: answer.json.err,
          COPIED: copied,
        },
      });
      return {
        ...ran,
        copied: fs.existsSync(copied) ? read(copied) : '',
        made: fs.existsSync(path.join(folder, 'backups')) ? fs.readdirSync(path.join(folder, 'backups')) : [],
        // The front door's own folder as it names it (the whole path it prints starts with it).
        folder,
      };
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  }

  it('copies the backup out of the container and prints its whole path here', () => {
    const done = backup(answers.done);
    assert.equal(done.status, 0, done.stderr);
    assert.equal(done.copied, `jukecord:${file} backups/jukecord-2026-11-13T04-31-39-453Z.db\n`);
    assert.deepEqual(done.made, ['jukecord-2026-11-13T04-31-39-453Z.db']);
    assert.equal(done.stdout, `${done.folder}/backups/jukecord-2026-11-13T04-31-39-453Z.db\n`);
  });

  it("says why a backup was not made in the command's words, not its JSON, and ends with its exit code", () => {
    const refused = backup(answers.refused);
    assert.equal(refused.status, 1);
    assert.equal(refused.stderr, `jukecord: ${refusal}\n`);
    // Nothing was copied, and nothing printed as if it had been.
    assert.equal(refused.copied, '');
    assert.equal(refused.stdout, '');
    // Not answering: the command's own exit code, which says so to a script.
    const away = backup(answers.away);
    assert.equal(away.status, 3);
    assert.equal(away.stderr, `${answers.away.words.err}\n`);
    assert.equal(away.copied, '');
  });
});

// The front door's check of a backup before a restore, as bash hands it to node inside the container: the
// `check='...'` assignment of ./jukecord, evaluated by bash itself (its quoting included).
function restoreCheck(): string {
  const text = read('jukecord');
  const start = text.indexOf("    check='");
  const end = text.indexOf("}'\n", start) + 2;
  assert.ok(start > 0 && end > start, 'the restore check is not in ./jukecord');
  return execFileSync('bash', ['-c', `${text.slice(start, end)}\nprintf '%s' "$check"`], { encoding: 'utf8' });
}

describe('the front door checks a backup before a restore', () => {
  // The check, run as the container runs it: an ES module, the backup on stdin, the data folder as the argument.
  const check = (input: Buffer, folder: string) =>
    spawnSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', restoreCheck(), folder],
      { input, encoding: 'utf8' },
    );

  it('runs the check in the image the way this test runs it', () => {
    assert.match(read('jukecord'), /--input-type=module -e "\$check" \/data <"\$file"/);
  });

  it('reads a backup whole into the data folder (not the small /tmp), passes a whole one and leaves nothing', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-restore-'));
    try {
      // A whole backup with jukecord's tables, made the way the backup command makes one (VACUUM INTO).
      const live = new DatabaseSync(path.join(folder, 'live.db'));
      live.exec('CREATE TABLE tracks (id INTEGER PRIMARY KEY, title TEXT)');
      const insert = live.prepare('INSERT INTO tracks (title) VALUES (?)');
      // In one transaction: one write to the disk instead of one per row.
      live.exec('BEGIN');
      for (let index = 0; index < 2000; index += 1) insert.run(`Track ${index} with a title long enough to fill pages`);
      live.exec('COMMIT');
      live.prepare('VACUUM INTO ?').run(path.join(folder, 'backup.db'));
      live.close();
      const backup = fs.readFileSync(path.join(folder, 'backup.db'));
      fs.rmSync(path.join(folder, 'live.db'));
      fs.rmSync(path.join(folder, 'backup.db'));
      const target = path.join(folder, 'data');
      fs.mkdirSync(target);
      const whole = check(backup, target);
      assert.equal(whole.status, 0, whole.stderr);
      // The copy it read went into the data folder and is gone again.
      assert.deepEqual(fs.readdirSync(target), []);
      // A backup cut short (a copy that stopped half way) is refused, with SQLite's own words on the marked line.
      const cut = check(backup.subarray(0, 20_000), target);
      assert.equal(cut.status, 2);
      assert.match(cut.stderr, /^restore-check: .*(malformed|not a database)/m);
      assert.deepEqual(fs.readdirSync(target), []);
      // A copy that cannot be written (no room, no folder) says why on a line of its own, not as a crash: a crash's
      // last line is Node's version, which the front door showed as the reason before.
      const nowhere = check(backup, path.join(folder, 'missing'));
      assert.equal(nowhere.status, 2);
      assert.match(nowhere.stderr, /^restore-copy: ENOENT/m);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});

// The front door's question of which database jukecord uses, as bash hands it to node in a container of the image: the
// `which_database='...'` assignment of ./jukecord, evaluated by bash itself (its quoting included).
function whichDatabase(): string {
  const text = read('jukecord');
  const start = text.indexOf("which_database='");
  const end = text.indexOf('");\'\n', start) + 4;
  assert.ok(start >= 0 && end > start + 4, 'the question is not in ./jukecord');
  return execFileSync('bash', ['-c', `${text.slice(start, end)}\nprintf '%s' "$which_database"`], { encoding: 'utf8' });
}

describe('the front door restoring before the first start', () => {
  it('refuses a file that is no backup as a refusal (1), the code the jukecord command gives it', {
    skip: process.platform === 'win32',
  }, () => {
    const folder = checkout();
    const notes = path.join(folder, 'notes.txt');
    fs.writeFileSync(notes, 'not a backup');
    // Docker answers; nothing of it is needed before the file is refused.
    const bin = stubDocker('      ps | config) ;;');
    try {
      const refused = door('bash', bin, ['restore', notes], { folder });
      // It was 2, a typing mistake's, for a file that was there; one not there still is.
      assert.equal(refused.status, 1, refused.stderr);
      assert.equal(
        refused.stderr,
        `jukecord: ${notes} is not a jukecord backup (not an SQLite database); nothing was changed\n`,
      );
      assert.equal(door('bash', bin, ['restore', path.join(folder, 'none.db')], { folder }).status, 2);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });

  it('makes the image first, saying so, and names a database before it only when there was one', {
    skip: process.platform === 'win32',
  }, () => {
    const folder = checkout();
    const backup = path.join(folder, 'old.db');
    fs.writeFileSync(backup, Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(100)]));
    // A new machine: no image and no container. The check takes the backup, the question answers that the database is
    // the volume's file, and the swap says on its output what it moved aside (KEPT: a database was there). The image
    // was built inside the check, whose output is kept back: 133 s without a word, then "the database before it:
    // jukecord.db.before-restore-..." for a file never made.
    const bin = stubDocker(
      [
        '      config) [ "$2" = --images ] && echo jukecord:local ;;',
        '      build) echo "compose build" ;;',
        '      run)',
        '        case " $* " in',
        '          *" --input-type=module "*) cat >/dev/null ;;',
        '          *" --entrypoint node "*) echo volume ;;',
        '          *" --entrypoint sh "*) cat >/dev/null; [ -z "$KEPT" ] || echo jukecord.db.before-restore-20261201T000000Z ;;',
        '        esac ;;',
        '      stop | up | exec | port | ps) ;;',
      ].join('\n'),
      '  image) exit 1 ;;',
    );
    try {
      const restored = door('bash', bin, ['restore', backup], { folder });
      assert.equal(restored.status, 0, restored.stderr);
      assert.match(
        restored.stderr,
        /^jukecord: building the image first \(FFmpeg is compiled for audio: about two minutes/m,
        'the image was built without a word',
      );
      // Built before the check runs in it.
      const calls = fs.readFileSync(path.join(bin, 'calls'), 'utf8').split('\n');
      const built = calls.indexOf('compose build');
      const checked = calls.findIndex((call) => call.includes(' --input-type=module '));
      assert.ok(built >= 0 && built < checked, calls.join('\n'));
      // No database was there: none is named as kept.
      assert.equal(restored.stdout, `compose build\nrestored ${backup}\n`);
      // One was there: it is named.
      const kept = door('bash', bin, ['restore', backup], { folder, env: { KEPT: '1' } });
      assert.equal(kept.status, 0, kept.stderr);
      assert.match(
        kept.stdout,
        new RegExp(
          `^restored ${backup.replaceAll('.', '\\.')} \\(the database before it: jukecord\\.db\\.before-restore-20261201T000000Z in the volume\\)$`,
          'm',
        ),
      );
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe('the front door restores into the database jukecord uses', () => {
  it('asks a container, given the environment Compose gives jukecord, and the data folder', () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-data-'));
    const ask = (env: Record<string, string>) =>
      execFileSync(process.execPath, ['-e', whichDatabase(), data], { encoding: 'utf8', env: { PATH: '', ...env } });
    try {
      assert.equal(ask({}), 'volume\n');
      // Spaces alone are no value, as for jukecord.
      assert.equal(ask({ JUKECORD_DATABASE_URL: '  ' }), 'volume\n');
      assert.equal(ask({ JUKECORD_DATABASE_URL: 'postgres://jukecord:pw@database:5432/jukecord' }), 'configured\n');
      assert.equal(ask({ JUKECORD_DATABASE_URL_FILE: '/run/secrets/database-url' }), 'configured\n');
      // Moved to from the panel: saved in the data folder.
      fs.writeFileSync(
        path.join(data, 'settings.json'),
        JSON.stringify({ settings: { JUKECORD_DATABASE_URL: { value: 'mysql://jukecord@database/jukecord' } } }),
      );
      assert.equal(ask({}), 'configured\n');
    } finally {
      fs.rmSync(data, { recursive: true, force: true });
    }
  });

  it('copies a backup into a database that .env names with spaces around the =, as Compose reads it', {
    skip: process.platform === 'win32',
  }, () => {
    const folder = checkout();
    // .env as Compose reads it, and as the front door once did not: it gave the container this address, and the
    // restore swapped the volume's file, which jukecord does not use, said "restored" and ended with 0.
    fs.writeFileSync(
      path.join(folder, '.env'),
      'JUKECORD_DATABASE_URL = postgres://jukecord:pw@database:5432/jukecord\n',
    );
    const backup = path.join(folder, 'jukecord-2026-11-13T04-31-39-453Z.db');
    fs.writeFileSync(backup, Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(100)]));
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-data-'));
    // A container run: the backup's check passes; a node script (the question) runs here with the environment Compose
    // would give jukecord; the steps that take a file on their standard input read it; each run is written down.
    const bin = stubDocker(
      [
        '      config) [ "$2" = --images ] && echo ghcr.io/example/jukecord:9.9.9 ;;',
        '      ps) echo 0123456789ab ;;',
        '      run)',
        '        case " $* " in',
        '          *" --input-type=module "*) cat >/dev/null ;;',
        '          *" --entrypoint node "*)',
        '            while [ "$1" != jukecord ]; do shift; done',
        '            JUKECORD_DATABASE_URL=$GIVEN "$NODE" -e "$3" "$DATA"',
        '            exit ;;',
        '          *" --entrypoint sh "*) cat >/dev/null ;;',
        '        esac ;;',
        '      stop | up | exec | port) ;;',
      ].join('\n'),
    );
    try {
      const restored = door('bash', bin, ['restore', backup], {
        folder,
        env: { GIVEN: 'postgres://jukecord:pw@database:5432/jukecord', NODE: process.execPath, DATA: data },
      });
      assert.equal(restored.status, 0, restored.stderr);
      assert.match(restored.stdout, /^restored .*jukecord-2026-11-13T04-31-39-453Z\.db into the database/m);
      const calls = fs.readFileSync(path.join(bin, 'calls'), 'utf8');
      assert.match(
        calls,
        /^compose run --rm --no-deps -T jukecord jukecord db copy sqlite:\/data\/restore-\S+\.db --replace$/m,
      );
      // The volume's file was left alone.
      assert.doesNotMatch(calls, /-e STAMP=/);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.rmSync(data, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe('the Helm chart', () => {
  it('has a schema that refuses unknown values', () => {
    const schema = JSON.parse(read('deploy/helm/jukecord/values.schema.json')) as { additionalProperties: boolean };
    assert.equal(schema.additionalProperties, false);
  });

  it('says after an install where the login link goes behind an Ingress without a host, and what a database elsewhere needs', {
    skip: !have('helm') && 'helm is not installed',
  }, () => {
    // The notes as an install prints them: helm template leaves NOTES.txt out, so a copy of the chart names it as any
    // other template, and --debug prints it (it is no YAML, which helm template then says).
    const chart = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-notes-'));
    try {
      fs.cpSync('deploy/helm/jukecord', path.join(chart, 'jukecord'), { recursive: true });
      fs.renameSync(
        path.join(chart, 'jukecord', 'templates', 'NOTES.txt'),
        path.join(chart, 'jukecord', 'templates', 'notes.txt'),
      );
      const notes = (...values: string[]) => {
        const ran = spawnSync(
          'helm',
          [
            'template',
            't',
            path.join(chart, 'jukecord'),
            '--show-only',
            'templates/notes.txt',
            '--debug',
            ...values.flatMap((value) => ['--set', value]),
          ],
          { encoding: 'utf8' },
        );
        const text = `${ran.stdout}${ran.stderr}`;
        return text.slice(
          text.indexOf('# Source: jukecord/templates/notes.txt'),
          text.indexOf('\nError: YAML parse error'),
        );
      };
      // k3s's Traefik, say: no host and no public address. The port-forward lines are out, and the link names
      // localhost, which said nothing of where its path goes.
      assert.match(
        notes('ingress.enabled=true'),
        /The link starts with http:\/\/localhost:8795, which nothing serves from here: open the rest of it \(\/auth\/link\/\.\.\.\)\n {2}at the address the Ingress answers on\./,
      );
      assert.doesNotMatch(notes('ingress.enabled=true', 'ingress.host=music.example.com'), /The link starts with/);
      // A database with no egress rule: only the release's namespace is in reach, and the pod went into CrashLoopBackOff
      // without a word on why.
      const elsewhere = notes('database.url=postgres://jukecord:pw@postgres.databases:5432/jukecord');
      assert.match(
        elsewhere,
        /The NetworkPolicy lets jukecord reach its database in default only \(any pod there, on 5432 and 3306\)\./,
      );
      assert.match(elsewhere, /needs a rule of its own in\nnetworkPolicy\.egressTo/);
      assert.doesNotMatch(
        notes(
          'database.url=postgres://jukecord:pw@postgres.databases:5432/jukecord',
          'networkPolicy.egressTo[0].ports[0].port=5432',
        ),
        /The NetworkPolicy lets/,
      );
      assert.doesNotMatch(notes(), /The NetworkPolicy lets/);
    } finally {
      fs.rmSync(chart, { recursive: true, force: true });
    }
  });

  it('works out the panel address in one place, for the pod and for the notes after an install', () => {
    for (const file of ['NOTES.txt', 'deployment.yaml']) {
      assert.match(read(`deploy/helm/jukecord/templates/${file}`), /include "jukecord\.publicUrl"/, file);
      assert.doesNotMatch(
        read(`deploy/helm/jukecord/templates/${file}`),
        /ingress\.host \| default|printf "%s:\/\/%s"/,
        file,
      );
    }
  });

  it('installs the released image as it is, without the release rewriting the values', () => {
    assert.match(read('deploy/helm/jukecord/values.yaml'), /^ {2}repository: ghcr\.io\/kanggu12\/jukecord$/m);
    assert.doesNotMatch(read('.github/workflows/release.yml'), /sed -i[^\n]*values\.yaml/);
  });

  it('lints, renders, refuses a misspelt value, and passes kubeconform', {
    skip: !have('helm') && 'helm is not installed',
  }, () => {
    execFileSync('helm', ['lint', 'deploy/helm/jukecord', '--strict'], { stdio: 'pipe' });
    const rendered = execFileSync(
      'helm',
      [
        'template',
        't',
        'deploy/helm/jukecord',
        '--set',
        'discord.token=x',
        '--set',
        'ingress.enabled=true',
        '--set-string',
        'discord.clientId=108876543210987654',
      ],
      { encoding: 'utf8' },
    );
    for (const kind of [
      'Deployment',
      'Service',
      'PersistentVolumeClaim',
      'Secret',
      'Ingress',
      'NetworkPolicy',
      'Pod',
    ]) {
      assert.match(rendered, new RegExp(`^kind: ${kind}$`, 'm'));
    }
    assert.match(rendered, /enableServiceLinks: false/);
    assert.match(rendered, /readOnlyRootFilesystem: true/);
    // Probes that wait out a busy moment, and memory enough for Node's heap and the downloads beside it.
    assert.match(rendered, /startupProbe:\n(?: {12}.*\n)*? {12}timeoutSeconds: 3\n/);
    assert.match(rendered, /readinessProbe:\n(?: {12}.*\n)*? {12}timeoutSeconds: 5\n {12}failureThreshold: 6\n/);
    assert.match(rendered, /limits:\n {14}memory: 1536Mi\n/);
    // The secrets reach jukecord as files, not as variables that yt-dlp and ffmpeg would inherit; an existing
    // Secret must hold the token, and its OAuth secret is read only with a client ID to go with it.
    assert.match(rendered, /name: JUKECORD_DISCORD_TOKEN_FILE\n/);
    assert.doesNotMatch(rendered, /secretKeyRef/);
    // helm test's pod runs where jukecord's may: the same registry login, node selector and tolerations.
    const placed = execFileSync(
      'helm',
      [
        'template',
        't',
        'deploy/helm/jukecord',
        '--set',
        'imagePullSecrets[0].name=regcred',
        '--set',
        'nodeSelector.pool=music',
        '--set',
        'tolerations[0].operator=Exists',
      ],
      { encoding: 'utf8' },
    );
    // With networkPolicy.ingressFrom, only those peers (and helm test's pod) may reach the panel's port.
    const policy = (text: string) => text.slice(text.indexOf('\nkind: NetworkPolicy\n'), text.indexOf('egress:'));
    assert.doesNotMatch(policy(rendered), /from:/);
    const fenced = execFileSync(
      'helm',
      ['template', 't', 'deploy/helm/jukecord', '--set', 'networkPolicy.ingressFrom[0].ipBlock.cidr=192.0.2.0/24'],
      { encoding: 'utf8' },
    );
    assert.match(policy(fenced), /from:\n\s+- ipBlock:\n\s+cidr: 192\.0\.2\.0\/24\n[\s\S]*component: test/);
    const testPod = placed.slice(placed.indexOf('\nkind: Pod\n'));
    for (const key of ['imagePullSecrets:', 'nodeSelector:', 'tolerations:']) assert.ok(testPod.includes(key), key);
    const existing = execFileSync(
      'helm',
      ['template', 't', 'deploy/helm/jukecord', '--set', 'discord.existingSecret=s'],
      {
        encoding: 'utf8',
      },
    );
    assert.match(existing, /- key: token\n\s+path: token\n\s+optional: false\n/);
    assert.doesNotMatch(existing, /JUKECORD_DISCORD_CLIENT_SECRET_FILE/);
    assert.throws(() =>
      execFileSync('helm', ['template', 't', 'deploy/helm/jukecord', '--set', 'replica=2'], { stdio: 'pipe' }),
    );
    // What cannot work is refused before anything is installed, each with a message that says what to change.
    const refusal = (...values: string[]) => {
      try {
        execFileSync('helm', ['template', 't', 'deploy/helm/jukecord', ...values], { stdio: 'pipe' });
      } catch (error) {
        return String((error as { stderr?: Buffer }).stderr ?? error);
      }
      return 'rendered';
    };
    assert.match(refusal('--set', 'env.JUKECORD_DISCORD_TOKEN=x'), /goes in discord\.token/);
    assert.match(
      refusal('--set', 'extraEnv[0].name=JUKECORD_DISCORD_TOKEN_FILE', '--set', 'extraEnv[0].value=/x'),
      /set by the chart/,
    );
    assert.match(refusal('--set', 'discord.existingSecret=s', '--set', 'discord.token=x'), /would be ignored/);
    // An OAuth secret without the application's ID would stop jukecord at start.
    assert.match(refusal('--set', 'discord.clientSecret=s'), /without discord\.clientId/);
    assert.match(
      refusal(
        '--set-string',
        'env.JUKECORD_LOG_LEVEL=debug',
        '--set',
        'extraEnv[0].name=JUKECORD_LOG_LEVEL',
        '--set',
        'extraEnv[0].value=info',
      ),
      /in both env and extraEnv/,
    );
    // The schema: a value and a source for one variable, a peer naming nothing, a host with a scheme, a label with a
    // space, a range without its length, a size Kubernetes would not take.
    for (const values of [
      [
        '--set',
        'extraEnv[0].name=TZ',
        '--set',
        'extraEnv[0].value=x',
        '--set',
        'extraEnv[0].valueFrom.configMapKeyRef.name=c',
      ],
      ['--set', 'networkPolicy.ingressFrom[0].x=1'],
      ['--set', 'ingress.host=https://music.example.org'],
      ['--set', 'podLabels.team=two words'],
      ['--set', 'networkPolicy.privateRanges[0]=10.0.0.0'],
      ['--set', 'persistence.size=5K'],
    ]) {
      assert.match(refusal(...values), /don't meet the specifications of the schema/, values.join(' '));
    }
    // And what Kubernetes takes is taken: decimal and binary sizes, an IPv6 range, a wildcard host, the values a
    // parent chart gives every chart it depends on.
    for (const values of [
      ['--set', 'persistence.size=1Pi'],
      ['--set', 'persistence.size=500M'],
      ['--set', 'networkPolicy.privateRanges[0]=fd00::/8'],
      ['--set', 'ingress.enabled=true', '--set', 'ingress.host=*.example.org'],
      ['--set', 'global.imageRegistry=registry.example.org'],
    ]) {
      assert.equal(refusal(...values), 'rendered', values.join(' '));
    }
    // An upgrade with --reuse-values from a chart before podLabels keeps the old values, which have none.
    const old = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-old-values-')), 'values.yaml');
    // Removed with the checkouts when this file's tests end.
    checkouts.push(path.dirname(old));
    fs.writeFileSync(old, read('deploy/helm/jukecord/values.yaml').replace(/^podLabels: \{\}\n/m, ''));
    assert.doesNotMatch(read(old), /^podLabels:/m);
    assert.equal(refusal('-f', old, '--set', 'podLabels=null'), 'rendered');
    if (fs.existsSync('/usr/local/bin/kubeconform') || have('kubeconform')) {
      const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-chart-')), 'chart.yaml');
      checkouts.push(path.dirname(file));
      fs.writeFileSync(file, rendered);
      execFileSync('kubeconform', ['-strict', '-summary', '-kubernetes-version', '1.31.0', file], { stdio: 'pipe' });
    }
  });

  it('gives jukecord its database as a file, from the values or a Secret of yours, and lets the pod reach it', {
    skip: !have('helm') && 'helm is not installed',
  }, () => {
    const render = (...values: string[]) =>
      execFileSync('helm', ['template', 't', 'deploy/helm/jukecord', ...values], { encoding: 'utf8' });
    // Without a database: SQLite in the data volume, nothing of the database's in the pod or the policy.
    const plain = render();
    assert.doesNotMatch(plain, /JUKECORD_DATABASE_URL|jukecord-database|port: 5432/);
    // An address in the values: the chart's Secret holds it, and the pod reads it as a file (it holds a password).
    const given = render('--set', 'database.url=postgres://music:secret@db.music.svc:5432/jukecord');
    assert.match(given, /kind: Secret\nmetadata:\n {2}name: t-jukecord-database\n/);
    assert.match(given, /url: "postgres:\/\/music:secret@db\.music\.svc:5432\/jukecord"/);
    assert.match(given, /- name: JUKECORD_DATABASE_URL_FILE\n {14}value: \/run\/secrets\/jukecord-database\/url\n/);
    assert.match(given, /- name: database\n {14}mountPath: \/run\/secrets\/jukecord-database\n {14}readOnly: true\n/);
    assert.match(given, /secretName: t-jukecord-database\n {12}defaultMode: 0440\n/);
    // The database is in the cluster's private range: the policy lets the pod reach the namespace's 5432 and 3306.
    assert.match(given, /- to:\n {8}- podSelector: \{\}\n {6}ports:\n {8}- port: 5432\n/);
    assert.match(given, /checksum\/database: [0-9a-f]{16}\n/);
    // A Secret of yours: read from it, and no Secret of the chart's for it; rules of yours instead of the default.
    const existing = render(
      '--set',
      'database.existingSecret=music-db',
      '--set',
      'networkPolicy.egressTo[0].to[0].ipBlock.cidr=10.20.0.0/24',
      '--set',
      'networkPolicy.egressTo[0].ports[0].port=3306',
    );
    assert.match(existing, /secretName: music-db\n/);
    assert.doesNotMatch(existing, /name: t-jukecord-database/);
    // (as the values gave it, written out by toYaml: its keys in order, its lists not indented)
    assert.match(existing, /- ports:\n {6}- port: 3306\n {6}to:\n {6}- ipBlock:\n {10}cidr: 10\.20\.0\.0\/24\n/);
    assert.doesNotMatch(existing, /podSelector: \{\}/);
    // What cannot work is refused, saying what to change.
    const refusal = (...values: string[]) => {
      try {
        render(...values);
      } catch (error) {
        return String((error as { stderr?: Buffer }).stderr ?? error);
      }
      return 'rendered';
    };
    assert.match(refusal('--set', 'env.JUKECORD_DATABASE_URL=postgres://u:p@db/j'), /goes in database\.url/);
    assert.match(refusal('--set', 'env.JUKECORD_DATABASE_URL_FILE=/x'), /set by the chart \(from database\.url/);
    assert.match(refusal('--set', 'database.url=postgres://u@db/j', '--set', 'database.existingSecret=s'), /set one/);
    assert.match(refusal('--set', 'database.url=redis://db/0'), /don't meet the specifications of the schema/);
    if (fs.existsSync('/usr/local/bin/kubeconform') || have('kubeconform')) {
      const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-chart-')), 'database.yaml');
      fs.writeFileSync(file, `${given}\n---\n${existing}`);
      execFileSync('kubeconform', ['-strict', '-summary', '-kubernetes-version', '1.31.0', file], { stdio: 'pipe' });
    }
  });

  it('hashes the secrets the pods restart by only after a salt no pod shows, kept in a Secret or given', {
    skip: !have('helm') && 'helm is not installed',
  }, () => {
    const render = (...values: string[]) =>
      execFileSync('helm', ['template', 't', 'deploy/helm/jukecord', ...values], { encoding: 'utf8' });
    // A checksum annotation's value as the chart makes it: the first 16 hex digits of a SHA-256.
    const sum = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
    const annotation = (rendered: string, name: string) =>
      [...rendered.matchAll(new RegExp(`checksum/${name}: ([0-9a-f]{16})`, 'g'))].map((found) => found[1]);
    const url = 'postgres://music:weak@db.music.svc:5432/jukecord';
    const secrets = ['--set', `database.url=${url}`, '--set', 'discord.token=a-token'];
    // What each annotation hashes (the values joined as the templates join them).
    const database = `${url}/`;
    const single = 'a-token////';
    // Without a cluster and without a salt in the values (helm template, Argo CD): nowhere to keep a salt, so none is
    // made at random and no Secret for one is drawn. The salt comes from the release's namespace and name, the same at
    // every render: rendering again changes nothing, so a tool that renders on every sync restarts nothing.
    const made = render(...secrets);
    assert.doesNotMatch(made, /t-jukecord-checksum-salt/);
    assert.equal(render(...secrets), made);
    const named = crypto.createHash('sha256').update('jukecord/default/t').digest('hex');
    assert.deepEqual(annotation(made, 'database'), [sum(`${named}\n${database}`)]);
    assert.deepEqual(annotation(made, 'secret'), [sum(`${named}\n${single}`)]);
    // No annotation is a bare hash of what it covers (what a reader of pods could test a guessed password against).
    for (const value of [...annotation(made, 'database'), ...annotation(made, 'secret')]) {
      assert.ok(![sum(database), sum(single)].includes(value ?? ''));
    }
    // A salt in the values (for a tool that renders without the cluster): no Secret for it, the same render twice,
    // and a changed secret still changes its annotation.
    const given = render(...secrets, '--set', 'checksumSalt=a-salt-of-yours');
    assert.doesNotMatch(given, /t-jukecord-checksum-salt/);
    assert.deepEqual(annotation(given, 'database'), [sum(`a-salt-of-yours\n${database}`)]);
    assert.equal(render(...secrets, '--set', 'checksumSalt=a-salt-of-yours'), given);
    const changed = render(
      ...secrets,
      '--set',
      'checksumSalt=a-salt-of-yours',
      '--set',
      'database.url=postgres://u:p@db/j',
    );
    assert.notDeepEqual(annotation(changed, 'database'), annotation(given, 'database'));
    // Split mode: the core and the edges hashed after the same salt.
    const split = render('--set', 'mode=split', '--set', `database.url=${url}`, '--set', 'bus.url=redis://valkey:6379');
    assert.deepEqual(annotation(split, 'database'), [sum(`${named}\n${database}`), sum(`${named}\n${database}`)]);
    // Against a cluster (helm install and upgrade, Flux): a copy of the chart whose lookups answer as a cluster would
    // (helm template has none), first with no salt kept yet, then with one kept.
    const listing = 'lookup "v1" "Secret" .Release.Namespace ""';
    const keptSalt = 'lookup "v1" "Secret" .Release.Namespace (include "jukecord.checksumSaltName" .)';
    const asCluster = (kept: string | null) => {
      const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-salt-'));
      fs.cpSync('deploy/helm/jukecord', copy, { recursive: true });
      const helpers = path.join(copy, 'templates', '_helpers.tpl');
      const text = fs.readFileSync(helpers, 'utf8');
      assert.ok(text.includes(listing) && text.includes(keptSalt), 'the cluster is asked for its Secrets and the salt');
      const answer = kept === null ? '(dict)' : `(dict "data" (dict "salt" "${Buffer.from(kept).toString('base64')}"))`;
      fs.writeFileSync(
        helpers,
        text.replace(listing, '(dict "kind" "SecretList" "items" (list))').replace(keptSalt, answer),
      );
      return copy;
    };
    const fresh = asCluster(null);
    const upgraded = asCluster('the-kept-salt-0123456789abcdef0123456789');
    try {
      // The first install: a new random salt, kept in the chart's Secret from now on, the annotations hashed after it.
      const first = execFileSync('helm', ['template', 't', fresh, ...secrets], { encoding: 'utf8' });
      const stored = /name: t-jukecord-checksum-salt\n[\s\S]*?\n {2}salt: "([^"]+)"/.exec(first)?.[1];
      assert.ok(stored, 'the salt is kept in a Secret');
      const salt = Buffer.from(stored, 'base64').toString('utf8');
      assert.equal(salt.length, 40);
      assert.notEqual(salt, named);
      assert.deepEqual(annotation(first, 'database'), [sum(`${salt}\n${database}`)]);
      // An upgrade, the Secret there: its salt used and kept, so the same values give the same pods.
      const again = execFileSync('helm', ['template', 't', upgraded, ...secrets], { encoding: 'utf8' });
      assert.deepEqual(annotation(again, 'database'), [sum(`the-kept-salt-0123456789abcdef0123456789\n${database}`)]);
      assert.match(again, /name: t-jukecord-checksum-salt\n/);
      assert.equal(execFileSync('helm', ['template', 't', upgraded, ...secrets], { encoding: 'utf8' }), again);
    } finally {
      fs.rmSync(fresh, { recursive: true, force: true });
      fs.rmSync(upgraded, { recursive: true, force: true });
    }
  });
});

describe('workflows and scripts', () => {
  const workflows = fs.readdirSync('.github/workflows').map((name) => `.github/workflows/${name}`);

  it('pins every action to a release, and runs only scripts that exist', () => {
    for (const file of workflows) {
      const text = read(file);
      for (const match of text.matchAll(/uses: ([^\s]+)(?: # (v\d+(?:\.\d+)*))?/g)) {
        const action = match[1] ?? '';
        if (action.startsWith('./')) assert.ok(fs.existsSync(action), `${file} uses ${action}, which is not there`);
        // By commit, with the release it is beside it (Dependabot moves both), or by a release's tag.
        else if (/@[0-9a-f]{40}$/.test(action)) assert.ok(match[2], `${file} pins ${action} without its version`);
        else assert.match(action, /@v\d+(\.\d+)*$/, `${file} uses ${action} without a release`);
      }
      for (const match of text.matchAll(/(?:^|\s)((?:deploy|tests|scripts)\/[\w./-]+\.(?:sh|ts|mjs))/gm)) {
        assert.ok(fs.existsSync(match[1] ?? ''), `${file} runs ${match[1]}, which is not there`);
      }
    }
  });

  it('pins by commit the outside actions that run with a token that may write, and checks before it publishes', () => {
    // Every action that is neither GitHub's own (actions/…) nor in this repository: by commit, the release in a comment.
    for (const file of workflows) {
      for (const match of read(file).matchAll(/uses: ((?!actions\/|\.\/)[\w.-]+\/[\w.-]+@\S+)/g)) {
        assert.match(match[1] ?? '', /@[0-9a-f]{40}$/, `${file} uses ${match[1]} by a tag that can move`);
      }
    }
    const release = read('.github/workflows/release.yml');
    assert.match(release, /helm lint --strict /);
    assert.match(release, /generate_release_notes: false/);
    assert.match(read('.github/workflows/chart-e2e.yml'), /^ {2}pull_request:$/m);
    assert.match(
      read('.github/workflows/ci.yml'),
      /docker run -d --name smoke --read-only --cap-drop ALL --security-opt no-new-privileges /,
    );
  });

  it('has its shell scripts executable', () => {
    for (const file of [
      'jukecord',
      'deploy/kind/check.sh',
      'tests/ui/run.sh',
      '.github/badges.sh',
      'deploy/bundle/ffmpeg.sh',
      'deploy/bundle/build-ffmpeg.sh',
      'tests/auth/run.sh',
      'tests/auth/run-ad.sh',
      'tests/auth/samba/start.sh',
    ]) {
      assert.ok(fs.statSync(file).mode & 0o100, `${file} is not executable`);
    }
  });

  // The pins of what ships (the image and the packages) and of the actions; the tools CI runs with (helm, kind,
  // kubeconform) are pinned by version and checksum in the workflows and moved by hand (docs/CONTRIBUTING.md).
  it('watches the pins of what ships for a newer release: yt-dlp, FFmpeg, OpenSSL and Node.js weekly, the rest through Dependabot', () => {
    assert.match(read('.github/workflows/ytdlp-release.yml'), /ARG YTDLP_VERSION=/);
    assert.match(read('.github/workflows/ffmpeg-release.yml'), /ARG FFMPEG_VERSION=/);
    assert.match(read('.github/workflows/ffmpeg-release.yml'), /\^OPENSSL_VERSION=/);
    assert.match(read('.github/workflows/node-release.yml'), /jq -r \.node\.version deploy\/bundle\/pins\.json/);
    const dependabot = read('.github/dependabot.yml');
    for (const [ecosystem, directory] of [
      ['github-actions', '/'],
      ['docker', '/deploy/docker'],
      ['npm', '/'],
    ]) {
      assert.match(dependabot, new RegExp(`- package-ecosystem: ${ecosystem}\\n {4}directory: ${directory}\\n`));
    }
  });
});

describe('the panel', () => {
  it('offers every shared action', () => {
    for (const action of ACTIONS)
      assert.ok((PANEL_ACTIONS as readonly string[]).includes(action), `the panel lacks ${action}`);
  });

  it('calls each of its actions from somewhere in its views, or receives it over the live connection', () => {
    const source = fs
      .readdirSync('panel/src', { recursive: true })
      .filter((name) => String(name).endsWith('.ts') && !String(name).endsWith('api.ts'))
      .map((name) => read(path.join('panel/src', String(name))))
      .join('\n');
    for (const action of PANEL_ACTIONS) {
      const called = source.includes(`api['${action}'](`) || source.includes(`api.${action}(`);
      // A live action is handled where the live messages are: a case for its message type.
      const live = LIVE_ACTIONS[action];
      const received = live !== undefined && source.includes(`case '${live}':`);
      assert.ok(called || received, `the panel neither calls api['${action}'] nor receives it live`);
    }
  });
});
