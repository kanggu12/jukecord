/**
 * The release's programs (scripts/bundle.ts): what they carry is pinned and agrees with the image, every target is
 * built and run in the workflows and named in the install guide, and the Linux and macOS launcher finds its files, its
 * settings and its data folder as deploy/bundle/jukecord says. The programs themselves are made and run on each system
 * by bundles.yml (scripts/bundle-smoke.ts).
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import util from 'node:util';
import { archiveName, folderName, LOADER, readme, readPins, TARGETS, YTDLP_PROGRAM } from '../../scripts/bundle.ts';
import { VERSION } from '../../src/version.ts';

const read = (file: string) => fs.readFileSync(file, 'utf8');
const dockerfile = read('deploy/docker/Dockerfile');
const arg = (name: string) => new RegExp(`^ARG ${name}=(\\S+)$`, 'm').exec(dockerfile)?.[1];

describe('the programs', () => {
  it('are one for each system and processor, named for the version, the system and the processor in lower case', () => {
    assert.deepEqual(
      [...TARGETS],
      ['linux-x64', 'linux-arm64', 'macos-arm64', 'macos-x64', 'windows-x64', 'windows-arm64'],
    );
    for (const target of TARGETS) {
      assert.match(
        archiveName(target),
        /^jukecord-\d+\.\d+\.\d+(-[0-9a-z.]+)?-(linux|macos|windows)-(x64|arm64)\.(tar\.gz|zip)$/,
      );
      assert.equal(archiveName(target), `${folderName(target)}${target.startsWith('windows-') ? '.zip' : '.tar.gz'}`);
      assert.ok(archiveName(target).startsWith(`jukecord-${VERSION}-`));
    }
  });

  it('carry the Node.js and yt-dlp releases pins.json names, the image Node.js line and the image yt-dlp', () => {
    const pins = readPins();
    // The image's base is node:26; the programs carry a release of the same line.
    const line = /^FROM node:(\d+)-/m.exec(dockerfile)?.[1];
    assert.equal(pins.node.version.split('.')[0], line);
    assert.equal(pins['yt-dlp'].version, arg('YTDLP_VERSION'));
    for (const target of TARGETS) {
      for (const pin of [pins.node.files[target], pins['yt-dlp'].files[target]]) {
        assert.ok(pin, `pins.json has nothing for ${target}`);
        assert.match(pin.sha256, /^[0-9a-f]{64}$/);
      }
      // Node.js's file for the target, at the pinned release: node-v26.13.0-darwin-arm64.tar.xz, say.
      const system = { linux: 'linux', macos: 'darwin', windows: 'win' }[
        target.split('-')[0] as 'linux' | 'macos' | 'windows'
      ];
      const extension = target.startsWith('windows-') ? 'zip' : 'tar.xz';
      assert.equal(
        pins.node.files[target].name,
        `node-v${pins.node.version}-${system}-${target.split('-')[1]}.${extension}`,
      );
    }
    // The same yt-dlp files as the image's, by the same sums.
    assert.equal(pins['yt-dlp'].files['linux-x64'].sha256, arg('YTDLP_SHA256_AMD64'));
    assert.equal(pins['yt-dlp'].files['linux-arm64'].sha256, arg('YTDLP_SHA256_ARM64'));
    assert.equal(YTDLP_PROGRAM['linux-x64'], 'yt-dlp_linux');
  });

  it("build FFmpeg with the image's configure line, from release sources checked by their SHA-256", () => {
    const script = read('deploy/bundle/ffmpeg.sh');
    // Every flag of the image's configure line but its prefix and its TLS (each system has its own).
    const configure = /\.\/configure --prefix=\/opt\/ffmpeg \\\n([\s\S]*?);/.exec(dockerfile)?.[1] ?? '';
    const flags = configure.match(/--[\w-]+(=\S+)?/g) ?? [];
    assert.ok(flags.length > 10, 'the image has no configure line to compare with');
    for (const flag of flags.filter((each) => each !== '--enable-openssl')) {
      assert.ok(script.includes(flag), `deploy/bundle/ffmpeg.sh does not configure FFmpeg with ${flag}`);
    }
    for (const tls of ['--enable-openssl', '--enable-schannel', '--enable-securetransport'])
      assert.ok(script.includes(tls));
    for (const library of ['OPENSSL', 'ZLIB', 'OPUS', 'LAME']) {
      assert.match(script, new RegExp(`^${library}_VERSION=[\\d.]+$`, 'm'));
      assert.match(script, new RegExp(`^${library}_SHA256=[0-9a-f]{64}$`, 'm'));
    }
    // FFmpeg's release is the image's, read from its Dockerfile.
    assert.match(read('deploy/bundle/build-ffmpeg.sh'), /sed -n 's\/\^ARG FFMPEG_VERSION=\/\/p' "\$dockerfile"/);
  });

  it('build FFmpeg on bases pinned by digest, in stages the build-cache advice finds', () => {
    const recipe = read('deploy/bundle/Dockerfile');
    const stages = [...recipe.matchAll(/^FROM (\S+) AS ([\w-]+)$/gm)];
    assert.deepEqual(
      stages.map((match) => match[2]),
      ['jukecord-ffmpeg-linux', 'jukecord-ffmpeg-windows', 'linux', 'windows'],
    );
    for (const stage of stages.slice(0, 2)) assert.match(stage[1] ?? '', /^[a-z]+:[\w.-]+@sha256:[0-9a-f]{64}$/);
    // Each step of the building stages says jukecord first.
    for (const run of recipe.matchAll(/^RUN (.*)$/gm)) assert.match(run[1] ?? '', /^(set -eu; \\|echo "jukecord: )/);
    assert.match(recipe, /^ARG LLVM_MINGW_SHA256=[0-9a-f]{64}$/m);
    assert.match(read('.github/dependabot.yml'), /- package-ecosystem: docker\n {4}directory: \/deploy\/bundle\n/);
  });

  it('are built, put together and run for every target in the workflows, and attached to the release', () => {
    const bundles = read('.github/workflows/bundles.yml');
    for (const job of ['ffmpeg', 'run']) {
      const section =
        new RegExp(`^ {2}${job}:\\n([\\s\\S]*?)(?=^ {2}\\w+:\\n|(?![\\s\\S]))`, 'm').exec(bundles)?.[1] ?? '';
      const targets = [...section.matchAll(/^ {10}- target: ([\w-]+)$/gm)].map((match) => match[1]);
      assert.deepEqual(targets.sort(), [...TARGETS].sort(), `the ${job} job of bundles.yml has another set of targets`);
    }
    assert.match(bundles, /node scripts\/bundle\.ts --ffmpeg ffmpeg --out dist/);
    assert.match(bundles, /node scripts\/bundle-smoke\.ts dist\/jukecord-\*-\$\{\{ matrix\.target \}\}\.\*/);
    const release = read('.github/workflows/release.yml');
    assert.match(release, /uses: \.\/\.github\/workflows\/bundles\.yml/);
    assert.match(release, /subject-checksums: /);
    for (const pattern of ['-*.tar.gz', '-*.zip', '-helm-chart.tgz', '-checksums.txt']) {
      assert.ok(
        release.includes(`dist/jukecord-\${{ steps.v.outputs.version }}${pattern}`),
        `release.yml attaches no ${pattern}`,
      );
    }
  });

  it('are each named, with what to type, in the install guide', () => {
    const guide = read('docs/INSTALL.md');
    for (const target of TARGETS)
      assert.ok(guide.includes(archiveName(target)), `docs/INSTALL.md does not name ${archiveName(target)}`);
  });

  it("carry a settings example with the settings of Compose's but the ones only Compose reads, and how to run there", () => {
    // The settings of logging in through OIDC and LDAP are read in their own module.
    const config = read('src/config.ts') + read('src/auth/settings.ts');
    const names = (file: string): string[] => [...(read(file).match(/^JUKECORD_[A-Z_]+(?==)/gm) ?? [])];
    const bundle = names('deploy/bundle/env.example');
    for (const name of bundle)
      assert.ok(config.includes(`'${name}'`), `${name} in deploy/bundle/env.example is not a setting`);
    const composeOnly = ['JUKECORD_BIND', 'JUKECORD_IMAGE', 'JUKECORD_PUBLISHED_PORT'];
    const expected = names('.env.example').filter((name) => !composeOnly.includes(name));
    assert.deepEqual(
      bundle.filter((name) => !['JUKECORD_HOST', 'JUKECORD_DATA_DIR'].includes(name)),
      expected,
      'deploy/bundle/env.example and .env.example list different settings',
    );
    for (const name of composeOnly) assert.ok(!bundle.includes(name), `${name} is read by Compose only`);
    const windows = read('deploy/bundle/jukecord.cmd');
    assert.match(windows, /set "here=%~dp0"/);
    assert.match(windows, /call :default JUKECORD_DATA_DIR "%LOCALAPPDATA%\\jukecord"/);
    assert.match(windows, /@YTDLP@/);
  });
});

describe('the launcher for Linux and macOS', () => {
  // A program's folder with stand-ins for jukecord: Node.js is this test's own, and the server and the command
  // print what they were started with.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-launcher-')));
  const dir = path.join(root, folderName('linux-x64'));
  fs.mkdirSync(path.join(dir, 'lib', 'node', 'bin'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'lib', 'app', 'src', 'cli'), { recursive: true });
  fs.symlinkSync(process.execPath, path.join(dir, 'lib', 'node', 'bin', 'node'));
  // Each imports jukecord's own reading of a .env saved with a byte-order mark first, as jukecord and its command do.
  const said = (kind: string, mark: string) =>
    `import '${mark}';
     const e = process.env; const args = process.argv.slice(2);
     if (args[0] === 'link') console.log('http://localhost:8795/auth/link/abc');
     else console.log(JSON.stringify({ kind: '${kind}', args, data: e.JUKECORD_DATA_DIR, ffmpeg: e.JUKECORD_FFMPEG,
       ytdlp: e.JUKECORD_YTDLP, port: e.JUKECORD_PORT, mode: e.NODE_ENV }));`;
  fs.writeFileSync(path.join(dir, 'lib', 'app', 'src', 'cli', 'main.js'), said('command', '../env-mark.js'));
  fs.writeFileSync(path.join(dir, 'lib', 'app', 'src', 'main.js'), said('server', './env-mark.js'));
  // The program's own runner of `start` (src/launcher.ts), as the bundle writes it: the types out, the imports .js.
  for (const file of ['launcher.ts', 'launched.ts', 'settings/restart.ts', 'env-mark.ts']) {
    const into = path.join(dir, 'lib', 'app', 'src', file.replace(/\.ts$/, '.js'));
    fs.mkdirSync(path.dirname(into), { recursive: true });
    const text = stripTypeScriptTypes(read(`src/${file}`)).replaceAll(/(from '\.{1,2}\/[^']+)\.ts'/g, "$1.js'");
    fs.writeFileSync(into, text);
  }
  const launcher = path.join(dir, 'jukecord');
  // The launcher as the bundle writes it, Node.js's loader that of this machine's processor (none to look for where
  // this machine has none: macOS, or a system built on musl, whose Node.js runs these tests).
  const loader = LOADER[`linux-${process.arch}` as keyof typeof LOADER] ?? '';
  const written = (loaded: string) =>
    read('deploy/bundle/jukecord').replaceAll('@YTDLP@', YTDLP_PROGRAM['linux-x64']).replaceAll('@LOADER@', loaded);
  fs.writeFileSync(launcher, written(loader !== '' && fs.existsSync(loader) ? loader : ''));
  fs.chmodSync(launcher, 0o755);
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  after(() => fs.rmSync(root, { recursive: true, force: true }));

  // The launcher run with only these in its environment, as from a login shell with nothing of jukecord's set.
  function run(args: readonly string[], env: Record<string, string> = {}, file = launcher) {
    const result = spawnSync(file, args, {
      env: { PATH: process.env.PATH ?? '', HOME: home, ...env },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
    return result.stdout;
  }
  const json = (text: string) => JSON.parse(text.trim().split('\n').at(-1) ?? '') as Record<string, unknown>;
  const settings = path.join(dir, '.env');
  // Where the launcher keeps the data when nothing says where, as this system keeps a program's.
  const usual =
    process.platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support', 'jukecord')
      : path.join(home, '.local', 'share', 'jukecord');

  it("runs the command with its words, the tools beside it and the system's data folder", {
    skip: process.platform === 'win32',
  }, () => {
    assert.deepEqual(json(run(['np', '--json'])), {
      kind: 'command',
      args: ['np', '--json'],
      data: usual,
      ffmpeg: path.join(dir, 'lib', 'ffmpeg', 'ffmpeg'),
      ytdlp: path.join(dir, 'lib', 'yt-dlp', 'yt-dlp_linux'),
      mode: 'production',
    });
    // Linux's word for another place, which macOS has none of.
    assert.equal(
      json(run(['status'], { XDG_DATA_HOME: path.join(root, 'xdg') })).data,
      process.platform === 'darwin' ? usual : path.join(root, 'xdg', 'jukecord'),
    );
  });

  it("starts the server with start, and with up, the front door of a checkout's word for it", () => {
    assert.deepEqual(json(run(['start'])).kind, 'server');
    assert.deepEqual(json(run(['up'])).kind, 'server');
    // version is the status, as from a checkout's front door, with the words after it.
    assert.deepEqual(json(run(['version', '--json'])).args, ['status', '--json']);
  });

  it('starts jukecord again when it ends with 75, its restart, reading .env again each time', () => {
    // A stand-in that restarts once (a marker in its data folder), then ends as the real one does after a stop.
    const server = path.join(dir, 'lib', 'app', 'src', 'main.js');
    const kept = fs.readFileSync(server, 'utf8');
    const marker = path.join(root, 'restarted');
    try {
      fs.writeFileSync(
        server,
        `import fs from 'node:fs';
         if (!fs.existsSync(${JSON.stringify(marker)})) {
           fs.writeFileSync(${JSON.stringify(marker)}, '');
           fs.writeFileSync(${JSON.stringify(settings)}, 'JUKECORD_PORT=9797\\n');
           process.exit(75);
         }
         console.log(JSON.stringify({ kind: 'server again', port: process.env.JUKECORD_PORT }));`,
      );
      assert.deepEqual(json(run(['start'])), { kind: 'server again', port: '9797' });
    } finally {
      fs.writeFileSync(server, kept);
      fs.rmSync(marker, { force: true });
      fs.rmSync(settings, { force: true });
    }
  });

  it('ends jukecord with itself on every signal that ends a program, in the background of a shell too', {
    skip: process.platform === 'win32',
  }, async () => {
    // A stand-in that stops on TERM and INT as jukecord does (once, exit 0) and has no word for HUP or QUIT (their
    // default ends it), saying its process id first.
    const server = path.join(dir, 'lib', 'app', 'src', 'main.js');
    const kept = fs.readFileSync(server, 'utf8');
    fs.writeFileSync(
      server,
      `console.log('pid ' + process.pid);
       let stops = 0;
       const stop = () => { stops += 1; if (stops === 1) setTimeout(() => process.exit(0), 50); };
       process.on('SIGTERM', stop);
       process.on('SIGINT', stop);
       setInterval(() => {}, 1000);`,
    );
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    // QUIT's default leaves a core, and when the kernel hands cores to a program (a pipe in core_pattern) it does so
    // whatever `ulimit -c` says: WSL's handler sends Windows each one, half a gigabyte for Node, which made this test
    // wait on the disk under load and left the files there. A core limit of exactly one byte is the kernel's word for
    // "no core" even then; prlimit sets it and then runs the command in its own place (the process id stays).
    const noCore =
      process.platform === 'linux' && spawnSync('prlimit', ['--version']).status === 0
        ? ['prlimit', '--core=1:1', '--']
        : [];
    try {
      for (const [signal, background] of [
        ['SIGTERM', false],
        ['SIGINT', false],
        ['SIGHUP', false],
        ['SIGQUIT', false],
        ['SIGINT', true],
      ] as const) {
        // In the background of a non-interactive shell, SIGINT is ignored from the start for what it runs (POSIX).
        const shell = background ? `"$0" start & echo "launcher $!"; wait $!` : 'exec "$0" start';
        const { spawn } = await import('node:child_process');
        // The shell under that limit, which the launcher and jukecord inherit.
        const command = [...noCore, '/bin/sh', '-c', shell, launcher];
        const child = spawn(command[0] ?? '/bin/sh', command.slice(1), {
          env: { PATH: process.env.PATH ?? '', HOME: home },
          stdio: ['ignore', 'pipe', 'inherit'],
        });
        let out = '';
        child.stdout.on('data', (chunk) => {
          out += String(chunk);
        });
        const ended = new Promise<void>((resolve) => child.once('exit', () => resolve()));
        for (let tries = 0; tries < 200 && !/pid \d+/.test(out); tries += 1)
          await new Promise((r) => setTimeout(r, 25));
        const node = Number(/pid (\d+)/.exec(out)?.[1]);
        const launched = background ? Number(/launcher (\d+)/.exec(out)?.[1]) : (child.pid ?? 0);
        process.kill(launched, signal);
        await Promise.race([ended, new Promise((r) => setTimeout(r, 5000))]);
        for (let tries = 0; tries < 100 && alive(node); tries += 1) await new Promise((r) => setTimeout(r, 20));
        const left = alive(node);
        // Read before any kill: a killed launcher stays in the process table until this test reaps it.
        const launcherLeft = alive(launched);
        if (left) process.kill(node, 'SIGKILL');
        if (launcherLeft) process.kill(launched, 'SIGKILL');
        assert.equal(left, false, `${signal}${background ? ' in the background' : ''}: jukecord was left running`);
        assert.equal(launcherLeft, false, `${signal}: the launcher was left running`);
      }
    } finally {
      fs.writeFileSync(server, kept);
    }
  });

  it('takes the settings in .env, with the environment over them, and an empty one as unset', {
    skip: process.platform === 'win32',
  }, () => {
    try {
      fs.writeFileSync(settings, 'JUKECORD_DATA_DIR=/srv/from-the-file\nJUKECORD_PORT=9999\n');
      assert.deepEqual([json(run(['status'])).data, json(run(['status'])).port], ['/srv/from-the-file', '9999']);
      assert.equal(
        json(run(['status'], { JUKECORD_DATA_DIR: '/srv/from-the-environment' })).data,
        '/srv/from-the-environment',
      );
      fs.writeFileSync(settings, '# a comment\nJUKECORD_DATA_DIR=\n');
      assert.equal(json(run(['status'])).data, usual);
      // Empty quotes, and quotes around spaces alone, which jukecord takes for unset too: the launcher's folder, where
      // jukecord would have kept its data under the folder it was started from (./data).
      for (const text of ['JUKECORD_DATA_DIR=""\n', "JUKECORD_DATA_DIR='  '\n"]) {
        fs.writeFileSync(settings, text);
        assert.equal(json(run(['status'])).data, usual, text);
      }
      // Nothing, or spaces alone, in the environment is none as well, though Node.js would keep it over .env's: .env's
      // folder is the one, and the launcher's when .env gives none.
      fs.writeFileSync(settings, 'JUKECORD_DATA_DIR=/srv/from-the-file\n');
      for (const blank of ['', ' ']) {
        assert.equal(json(run(['status'], { JUKECORD_DATA_DIR: blank })).data, '/srv/from-the-file');
        assert.equal(
          json(run(['status'], { JUKECORD_FFMPEG: blank })).ffmpeg,
          path.join(dir, 'lib', 'ffmpeg', 'ffmpeg'),
        );
      }
    } finally {
      fs.rmSync(settings, { force: true });
    }
  });

  it('stops the jukecord started from this folder with down, as Ctrl+C does, and says so when none runs', {
    skip: process.platform === 'win32',
  }, async () => {
    // A stand-in that says its process id and stops on TERM as jukecord does.
    const server = path.join(dir, 'lib', 'app', 'src', 'main.js');
    const kept = fs.readFileSync(server, 'utf8');
    fs.writeFileSync(
      server,
      `console.log('pid ' + process.pid);
       process.on('SIGTERM', () => setTimeout(() => process.exit(0), 50));
       setInterval(() => {}, 1000);`,
    );
    const env = { PATH: process.env.PATH ?? '', HOME: home };
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    let started: ReturnType<typeof spawn> | null = null;
    let node = 0;
    try {
      // "down" was no command at all, and "stop" stops the music: it ends with the jukecord command's words.
      const none = spawnSync(launcher, ['down'], { env, encoding: 'utf8' });
      assert.equal(none.status, 0, none.stderr);
      // The name once: the prefix says it ("jukecord: jukecord is not running" said it twice).
      assert.equal(none.stderr, 'jukecord: not running from this folder\n');
      const child = spawn(launcher, ['start'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
      started = child;
      let out = '';
      child.stdout?.on('data', (chunk) => {
        out += String(chunk);
      });
      const ended = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
      for (let tries = 0; tries < 200 && !/pid \d+/.test(out); tries += 1) await new Promise((r) => setTimeout(r, 25));
      node = Number(/pid (\d+)/.exec(out)?.[1]);
      assert.ok(alive(node), out);
      // Run without blocking this process, which waits for the launcher it started as its parent.
      const down = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
        const stopping = spawn(launcher, ['down'], { env });
        let stdout = '';
        let stderr = '';
        stopping.stdout.on('data', (chunk) => {
          stdout += String(chunk);
        });
        stopping.stderr.on('data', (chunk) => {
          stderr += String(chunk);
        });
        stopping.on('close', (status) => resolve({ status, stdout, stderr }));
      });
      assert.equal(down.status, 0, down.stderr);
      assert.equal(down.stdout, 'jukecord stopped\n');
      // Both gone, the program as a stop by a signal ends it.
      assert.equal(alive(node), false);
      assert.equal(await ended, 0);
    } finally {
      if (node > 0 && alive(node)) process.kill(node, 'SIGKILL');
      if (started?.pid && alive(started.pid)) started.kill('SIGKILL');
      fs.writeFileSync(server, kept);
    }
  });

  it('finds its jukecord with down however the folder was typed, and whatever letters its name has', {
    skip: process.platform === 'win32',
  }, async () => {
    // The program's folder in one with a Korean name and a space, as a person makes one.
    const named = path.join(root, '음악 봇');
    const inside = path.join(named, 'jukecord');
    fs.cpSync(dir, inside, { recursive: true, verbatimSymlinks: true });
    const server = path.join(inside, 'lib', 'app', 'src', 'main.js');
    fs.writeFileSync(
      server,
      `console.log('pid ' + process.pid);
       process.on('SIGTERM', () => setTimeout(() => process.exit(0), 50));
       setInterval(() => {}, 1000);`,
    );
    // The same folder as another terminal may have it: as it is written, and on a Mac, whose disk takes them for the
    // same, in other capitals and with the letters put together otherwise (as Finder's names were).
    const ways =
      process.platform === 'darwin'
        ? [inside, path.join(named, 'JUKECORD'), path.join(root, '음악 봇'.normalize('NFD'), 'jukecord')]
        : [inside];
    const run = (folder: string, word: string, env: Record<string, string>) =>
      spawn(path.join(folder, 'jukecord'), [word], {
        env: { PATH: process.env.PATH ?? '', HOME: home, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    try {
      for (const way of ways) {
        // Started as typed there, stopped as it is written, and the other way round.
        for (const [from, by] of [
          [inside, way],
          [way, inside],
        ] as const) {
          const started = run(from, 'start', { LC_ALL: 'en_US.UTF-8' });
          let out = '';
          started.stdout.on('data', (chunk) => {
            out += String(chunk);
          });
          const ended = new Promise<number | null>((resolve) => started.once('exit', (code) => resolve(code)));
          for (let tries = 0; tries < 200 && !/pid \d+/.test(out); tries += 1)
            await new Promise((r) => setTimeout(r, 25));
          // In a locale without those letters, as a login over ssh may have: macOS's ps writes them as escapes there.
          const down = run(by, 'down', { LC_ALL: 'C' });
          let said = '';
          for (const stream of [down.stdout, down.stderr])
            stream.on('data', (chunk) => {
              said += String(chunk);
            });
          await new Promise((resolve) => down.once('close', resolve));
          if (!said.startsWith('jukecord stopped')) started.kill('SIGKILL');
          assert.equal(said, 'jukecord stopped\n', `${from}, stopped in ${by}`);
          assert.equal(await ended, 0);
        }
      }
    } finally {
      fs.rmSync(named, { recursive: true, force: true });
    }
  });

  it('says on a Mac, before it starts and in doctor, how to let a folder a browser downloaded run', {
    skip: process.platform === 'win32',
  }, () => {
    // A Mac by its name, with and without the mark of a download on FFmpeg.
    const bin = fs.mkdtempSync(path.join(root, 'mac-'));
    const tool = (name: string, text: string) =>
      fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
    tool('uname', 'echo Darwin');
    const said = (word: string) =>
      spawnSync(launcher, [word], {
        env: { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`, HOME: home },
        encoding: 'utf8',
      });
    tool(
      'xattr',
      `[ "$*" = "-p com.apple.quarantine ${path.join(dir, 'lib', 'ffmpeg', 'ffmpeg')}" ] && echo '0083;0;Safari;'`,
    );
    for (const word of ['start', 'doctor']) {
      const ran = said(word);
      // It goes on: macOS may let them run all the same (it asks about each only once).
      assert.equal(ran.status, 0, ran.stderr);
      assert.equal(
        ran.stderr,
        'jukecord: this folder came through a browser, and macOS may keep its FFmpeg and yt-dlp from starting; to let them:\n' +
          `  xattr -dr com.apple.quarantine '${dir}'\n`,
        word,
      );
    }
    // Every other command is left alone, and so is a folder without the mark.
    assert.equal(said('np').stderr, '');
    tool('xattr', 'exit 1');
    assert.equal(said('start').stderr, '');
  });

  it('stops jukecord when its launcher is killed, and down finds a jukecord left alone', {
    skip: process.platform === 'win32',
  }, async () => {
    // A stand-in that watches its launcher as src/main.ts does (launched.ts) and stops on TERM, saying its pid first.
    const server = path.join(dir, 'lib', 'app', 'src', 'main.js');
    const kept = fs.readFileSync(server, 'utf8');
    fs.writeFileSync(
      server,
      `import { watchLauncher } from './launched.js';
       console.log('pid ' + process.pid);
       const stop = () => setTimeout(() => process.exit(0), 50);
       process.on('SIGTERM', stop);
       watchLauncher().onGone(stop);
       setInterval(() => {}, 1000);`,
    );
    const env = { PATH: process.env.PATH ?? '', HOME: home };
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const gone = async (pid: number) => {
      for (let tries = 0; tries < 150 && alive(pid); tries += 1) await new Promise((r) => setTimeout(r, 20));
      return !alive(pid);
    };
    const pidOf = async (child: ReturnType<typeof spawn>) => {
      let out = '';
      child.stdout?.on('data', (chunk) => {
        out += String(chunk);
      });
      for (let tries = 0; tries < 200 && !/pid \d+/.test(out); tries += 1) await new Promise((r) => setTimeout(r, 25));
      return Number(/pid (\d+)/.exec(out)?.[1]);
    };
    const leftovers: number[] = [];
    try {
      // Killed with SIGKILL, the launcher hands nothing on: jukecord ran on alone, on its port and its data folder.
      const launched = spawn(launcher, ['start'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
      const node = await pidOf(launched);
      leftovers.push(node);
      assert.ok(alive(node));
      process.kill(launched.pid ?? 0, 'SIGKILL');
      assert.ok(await gone(node), 'jukecord ran on after its launcher was killed');
      // One left running alone all the same (as an older launcher left it): down finds it by its main.js, and stops it.
      const alone = spawn(process.execPath, [server], { env, stdio: ['ignore', 'pipe', 'inherit'] });
      const lone = await pidOf(alone);
      leftovers.push(lone);
      const down = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
        const stopping = spawn(launcher, ['down'], { env });
        let stdout = '';
        let stderr = '';
        stopping.stdout.on('data', (chunk) => {
          stdout += String(chunk);
        });
        stopping.stderr.on('data', (chunk) => {
          stderr += String(chunk);
        });
        stopping.on('close', (status) => resolve({ status, stdout, stderr }));
      });
      assert.equal(down.status, 0, down.stderr);
      assert.equal(down.stdout, 'jukecord stopped\n');
      assert.ok(await gone(lone), 'down left the jukecord that ran alone');
    } finally {
      for (const pid of leftovers) if (alive(pid)) process.kill(pid, 'SIGKILL');
      fs.writeFileSync(server, kept);
    }
  });

  it('reads .env as Node.js does, and stops on a line Node.js would read otherwise than written', {
    skip: process.platform === 'win32',
  }, () => {
    const outcome = (text: string, args: readonly string[] = ['status']) => {
      fs.writeFileSync(settings, text);
      return spawnSync(launcher, args, { env: { PATH: process.env.PATH ?? '', HOME: home }, encoding: 'utf8' });
    };
    try {
      // Spaces around the =, which Node.js takes: the launcher took the folder for not given and set its own over it.
      assert.equal(json(outcome('JUKECORD_DATA_DIR = /srv/spaced\n').stdout).data, '/srv/spaced');
      assert.equal(json(outcome("export JUKECORD_DATA_DIR='/srv/quoted' # here\n").stdout).data, '/srv/quoted');
      // Quotes with nothing in them are no value, and the system's folder is the one.
      assert.equal(json(outcome('JUKECORD_DATA_DIR=""\n').stdout).data, usual);
      // A folder named ~ under the release's folder: said, and nothing runs (start no more than a command).
      for (const args of [['start'], ['status']]) {
        const stopped = outcome('\ufeffJUKECORD_PORT=8801\n# data\nJUKECORD_DATA_DIR=~/jukecord\n', args);
        assert.equal(stopped.status, 2);
        assert.equal(stopped.stdout, '');
        assert.equal(
          stopped.stderr,
          `jukecord: some lines of ${settings} would not be read as written:\n` +
            '- line 3: ~ is not expanded in JUKECORD_DATA_DIR: write the whole path, or put the value in single quotes when the ~ is part of it\n',
        );
      }
      // A byte-order mark and Windows line endings, as Windows PowerShell 5.1 saves a file (Set-Content -Encoding
      // utf8), which Compose reads as written: read so, the first setting too, by jukecord and by its command (the
      // launcher refused the file, and Node.js alone hid the first name behind the mark).
      for (const args of [['start'], ['status']]) {
        const marked = outcome('\ufeffJUKECORD_PORT=8801\r\nJUKECORD_DATA_DIR=/srv/marked\r\n', args);
        assert.equal(marked.status, 0, marked.stderr);
        assert.equal(marked.stderr, '');
        assert.deepEqual([json(marked.stdout).port, json(marked.stdout).data], ['8801', '/srv/marked'], args.join(' '));
      }
      // The environment still wins over the file's first setting.
      const over = spawnSync(launcher, ['status'], {
        env: { PATH: process.env.PATH ?? '', HOME: home, JUKECORD_PORT: '8802' },
        encoding: 'utf8',
      });
      assert.equal(json(over.stdout).port, '8802');
      // The help still helps.
      assert.equal(outcome('JUKECORD_DATA_DIR=~/jukecord\n', ['help']).status, 0);
      // A Windows path in double quotes that holds \n: said, and the command runs with the value as Node.js reads it.
      const noting = outcome('JUKECORD_DATA_DIR="D:\\new folder"\n');
      assert.equal(noting.status, 0, noting.stderr);
      assert.equal(json(noting.stdout).data, 'D:\new folder');
      assert.equal(
        noting.stderr,
        `jukecord: some lines of ${settings} may not be read as meant:\n` +
          '- line 1: jukecord reads \\n in the value of JUKECORD_DATA_DIR as a line break: write a Windows path unquoted or in single quotes\n',
      );
    } finally {
      fs.rmSync(settings, { force: true });
    }
  });

  it('needs no HOME when the data folder is given, and says what to set when nothing gives one', {
    skip: process.platform === 'win32',
  }, () => {
    // Started with no HOME, as a service manager may start it, and with only what is given here.
    const homeless = (args: readonly string[], env: Record<string, string> = {}) =>
      spawnSync(launcher, args, { env: { PATH: process.env.PATH ?? '', ...env }, encoding: 'utf8' });
    assert.equal(json(homeless(['status'], { JUKECORD_DATA_DIR: '/srv/jukecord' }).stdout).data, '/srv/jukecord');
    if (process.platform === 'linux')
      assert.equal(json(homeless(['status'], { XDG_DATA_HOME: '/srv/xdg' }).stdout).data, '/srv/xdg/jukecord');
    try {
      fs.writeFileSync(settings, 'JUKECORD_DATA_DIR=/srv/from-the-file\n');
      assert.equal(json(homeless(['status']).stdout).data, '/srv/from-the-file');
    } finally {
      fs.rmSync(settings, { force: true });
    }
    // Nothing gives one: said in a sentence (it stopped at "HOME: parameter not set", even with the folder given).
    const nowhere = homeless(['start']);
    assert.equal(nowhere.status, 2);
    assert.equal(
      nowhere.stderr,
      "jukecord: HOME is not set, so there is no folder for jukecord's data: set JUKECORD_DATA_DIR in .env or in the environment\n",
    );
    // The help needs no data folder.
    assert.equal(homeless([]).status, 0);
  });

  it("says plainly that a Linux without glibc's loader cannot run it, and what can", {
    skip: process.platform === 'win32',
  }, () => {
    // The same folder's launcher, with a loader that is nowhere: Node.js would fail with "not found" for itself.
    const elsewhere = path.join(dir, 'jukecord-without-glibc');
    fs.writeFileSync(elsewhere, written(path.join(root, 'no-such-loader.so.2')), { mode: 0o755 });
    try {
      for (const words of [['start'], ['status'], []]) {
        const ran = spawnSync(elsewhere, words, {
          env: { PATH: process.env.PATH ?? '', HOME: home },
          encoding: 'utf8',
        });
        assert.equal(ran.status, 1);
        assert.match(
          ran.stderr,
          /^jukecord: the release's programs need a (64-bit )?Linux with glibc, and this one (is built on musl \(Alpine, say\)|has no \S+no-such-loader\.so\.2): run jukecord with Docker, or from source \(https:\/\/github\.com\/kanggu12\/jukecord\/blob\/main\/docs\/INSTALL\.md\)\n$/,
        );
        assert.equal(ran.stdout, '');
      }
    } finally {
      fs.rmSync(elsewhere, { force: true });
    }
  });

  it('finds its folder through a symbolic link to it', () => {
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.symlinkSync(launcher, path.join(bin, 'jukecord'));
    assert.equal(
      json(run(['status'], {}, path.join(bin, 'jukecord'))).ffmpeg,
      path.join(dir, 'lib', 'ffmpeg', 'ffmpeg'),
    );
  });

  it("says its programs' version before jukecord runs, and a command's own help after help", () => {
    // The command as it is before a first start: its status cannot reach jukecord (exit 3), and --version needs none.
    const command = path.join(dir, 'lib', 'app', 'src', 'cli', 'main.js');
    const kept = fs.readFileSync(command, 'utf8');
    fs.writeFileSync(
      command,
      `const args = process.argv.slice(2);
       if (args.includes('--version')) console.log('jukecord 9.9.9');
       else if (args[0] === 'status') { console.error('jukecord is not answering at http://127.0.0.1:8795'); process.exitCode = 3; }
       else console.log(JSON.stringify({ args }));`,
    );
    const env = { PATH: process.env.PATH ?? '', HOME: home };
    try {
      // The status's own words, then the version of the programs in this folder (no version at all before), and the
      // status's exit code.
      const version = spawnSync(launcher, ['version'], { env, encoding: 'utf8' });
      assert.equal(version.stdout, 'jukecord 9.9.9\n');
      assert.equal(version.stderr, 'jukecord is not answering at http://127.0.0.1:8795\n');
      assert.equal(version.status, 3);
      // In JSON, for a script, the status's answer alone.
      assert.equal(spawnSync(launcher, ['version', '--json'], { env, encoding: 'utf8' }).stdout, '');
      // help with a word after it is that command's help, as the help says to type it: the words were dropped, and the
      // whole list came instead.
      for (const words of [
        ['help', 'db'],
        ['--help', 'restore'],
      ]) {
        const help = spawnSync(launcher, words, { env, encoding: 'utf8' });
        assert.deepEqual((JSON.parse(help.stdout) as { args: string[] }).args, ['help', words[1]], words.join(' '));
      }
      // The launcher's own words keep its lines with the whole list.
      assert.match(spawnSync(launcher, ['help', 'start'], { env, encoding: 'utf8' }).stdout, /^ {2}start, up /m);
      // The same with --help after one of them, which did what it names: start --help started jukecord.
      for (const word of ['start', 'up', 'down', 'open', 'version'])
        for (const asked of ['--help', '-h']) {
          const list = spawnSync(launcher, [word, asked], { env, encoding: 'utf8', timeout: 20_000 });
          assert.equal(list.status, 0, `${word} ${asked}`);
          assert.match(list.stdout, /^ {2}start, up /m, `${word} ${asked}`);
        }
    } finally {
      fs.writeFileSync(command, kept);
    }
  });

  it('prints the login link alone where no one looks at a terminal, and says start and open in its help', () => {
    assert.equal(run(['open']), 'http://localhost:8795/auth/link/abc\n');
    const help = run([]);
    assert.match(help, /^ {2}start, up {14}run jukecord here, until Ctrl\+C$/m);
    assert.match(help, /^ {2}down {19}stop the jukecord started from this folder$/m);
    assert.match(help, /^ {2}open /m);
    assert.deepEqual(json(help).args, ['--help']);
  });
});

// .env files both programs read alike: the forms the guide gives, and the ones Compose and Node.js take the same way.
const fine = [
  'JUKECORD_PORT=8801\n',
  'JUKECORD_PORT = 8801\n',
  'export JUKECORD_PORT=8801\n',
  '  JUKECORD_PORT=8801\n',
  'JUKECORD_PORT=8801 # the panel\n',
  'JUKECORD_PORT=8801\r\nJUKECORD_HOST=0.0.0.0\r\n',
  "JUKECORD_LDAP_BIND_PASSWORD='pa#ss$word'\n",
  'JUKECORD_OIDC_LABEL="Team #1 login" # the key\n',
  'JUKECORD_OIDC_LABEL=Log in with SSO\n',
  'JUKECORD_DATABASE_URL=postgres://jukecord:pa%23ss@db.example.net:5432/jukecord?sslmode=verify-full&schema=music\n',
  'JUKECORD_PORT=\nJUKECORD_HOST=\n',
  "JUKECORD_PORT=''\n",
  '# a comment\n\nJUKECORD_DATA_DIR=/srv/jukecord\n',
  '\ufeff# a comment first, which the mark does no harm to\nJUKECORD_PORT=8801\n',
  'JUKECORD_PORT=1\nJUKECORD_PORT=2\n',
  'JUKECORD_LDAP_BIND_PASSWORD=pa$word\n',
  // A Windows folder in double quotes, its last backslash before the closing quote: Node.js reads it as written.
  'JUKECORD_DATA_DIR="D:\\music\\"\r\nJUKECORD_PORT=8801\r\n',
  'JUKECORD_DATA_DIR=D:\\music\r\n',
  // In double quotes, \n is a line break, meant in a text over two lines; only \n is, so \t and \r stay as written.
  'JUKECORD_OIDC_LABEL="Team\\nlogin"\n',
  'JUKECORD_YTDLP="C:\\tools\\yt-dlp.exe"\r\nJUKECORD_CA_FILE="C:\\certs\\root.pem"\r\n',
  // A Windows path unquoted or in single quotes, as the guide writes it: as written.
  "JUKECORD_DATA_DIR=D:\\new folder\r\nJUKECORD_CA_FILE='D:\\new\\ca.pem'\r\n",
];

// .env lines read as written that may not be what was meant, which the launchers say without stopping: a Windows path
// in double quotes, where \n is a line break to Node.js.
const noted: [string, RegExp][] = [
  [
    'JUKECORD_DATA_DIR="D:\\new folder"\r\n',
    /^~ line 1: jukecord reads \\n in the value of JUKECORD_DATA_DIR as a line break: write a Windows path unquoted or in single quotes$/,
  ],
  [
    'JUKECORD_DATABASE_URL="sqlite:C:\\jukecord\\new.db"\n',
    /^~ line 1: jukecord reads \\n in the value of JUKECORD_DATABASE_URL/,
  ],
  ['JUKECORD_CA_FILE="\\\\nas\\new\\ca.pem"\n', /^~ line 1: jukecord reads \\n in the value of JUKECORD_CA_FILE/],
  ['# data\nJUKECORD_DATA_DIR="music\\data\\new"\n', /^~ line 2: jukecord reads \\n in the value of JUKECORD_DATA_DIR/],
];

// .env lines Node.js reads otherwise than written, each with what the launcher says of it first.
const misread: [string | Buffer, RegExp][] = [
  // The data put under the release's folder in folders named ~ and $HOME.
  ['JUKECORD_DATA_DIR=~/jukecord\n', /^line 1: ~ is not expanded in JUKECORD_DATA_DIR: write the whole path/],
  [
    '# data\nJUKECORD_DATA_DIR=$HOME/jukecord\n',
    /^line 2: \$ is not expanded in JUKECORD_DATA_DIR: write the whole path/,
  ],
  ['JUKECORD_DATA_DIR=/home/$USER/jukecord\n', /^line 1: \$ is not expanded in JUKECORD_DATA_DIR/],
  ['JUKECORD_DATABASE_URL=sqlite:~/music.db\n', /^line 1: ~ is not expanded in JUKECORD_DATABASE_URL/],
  // As Windows PowerShell 5 writes a file with >.
  [Buffer.from('\ufeffJUKECORD_PORT=8801\r\n', 'utf16le'), /^line 1: the file is saved as UTF-16: save it as UTF-8$/],
  // A value cut at a # that was part of it (a secret, a label).
  ['JUKECORD_OIDC_LABEL=Team#1 login\n', /^line 1: jukecord would end the value of JUKECORD_OIDC_LABEL at the #/],
  [
    'JUKECORD_DISCORD_CLIENT_SECRET=ab#cd\r\n',
    /^line 1: jukecord would end the value of JUKECORD_DISCORD_CLIENT_SECRET/,
  ],
  // Spaces alone after the =: Node.js takes the next line for the value, and the next setting is lost.
  [
    'JUKECORD_DISCORD_CLIENT_ID= \nJUKECORD_DISCORD_CLIENT_SECRET=\n',
    /^line 1: JUKECORD_DISCORD_CLIENT_ID= has only spaces after it/,
  ],
  [
    'JUKECORD_PORT: 8801\n',
    /^line 1: jukecord reads NAME=value only: write JUKECORD_PORT= in place of JUKECORD_PORT:$/,
  ],
  ['JUKECORD_PORT 8801\n', /^line 1: it is not NAME=value$/],
  ['JUKECORD_OIDC_LABEL="Team\n', /^line 1: the quote that opens the value of JUKECORD_OIDC_LABEL is not closed$/],
  // A quote inside double quotes written as Compose takes it: Node.js ends the value at it.
  ['JUKECORD_OIDC_LABEL="a \\"b\\" c"\n', /^line 1: jukecord would end the value of JUKECORD_OIDC_LABEL at the \\"/],
  [
    'JUKECORD_OIDC_LABEL=`Team`\n',
    /^line 1: jukecord would read the value of JUKECORD_OIDC_LABEL without its backticks/,
  ],
];

// The .env reader both scripts carry (envfile in ./jukecord and deploy/bundle/jukecord): its comment and its function.
function envfileOf(file: string): string {
  const text = read(file);
  const start = text.indexOf('# .env read as the guide writes it');
  const end = text.indexOf('\n}\n', text.indexOf('envfile() {', start)) + 3;
  assert.ok(start >= 0 && end > start, `${file} has no envfile`);
  return text.slice(start, end);
}

describe('.env as the guide writes it', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-envfile-'));
  const reader = path.join(folder, 'envfile.sh');
  fs.writeFileSync(reader, envfileOf('deploy/bundle/jukecord'));
  after(() => fs.rmSync(folder, { recursive: true, force: true }));
  // The reader run by sh on a file of this text: NAME's value, or the lines it says, as that program reads them.
  let count = 0;
  function envfile(text: string | Buffer, mode: 'node' | 'compose', name?: string): string {
    count += 1;
    const file = path.join(folder, `case-${count}.env`);
    fs.writeFileSync(file, text);
    const ran = spawnSync('sh', ['-c', '. "$0"; envfile "$@"', reader, mode, file, ...(name ? [name] : [])], {
      encoding: 'utf8',
    });
    assert.equal(ran.status, 0, ran.stderr);
    return ran.stdout;
  }
  // Each name a text sets, as either program would name it (a leading export or a byte-order mark aside).
  const namesIn = (text: string) =>
    new Set([...text.matchAll(/^[\s\ufeff]*(?:export\s+)?([A-Za-z_][\w.-]*)/gm)].map((match) => match[1] ?? ''));

  it('is the same in the front door and in the launcher', () => {
    assert.equal(envfileOf('jukecord'), envfileOf('deploy/bundle/jukecord'));
  });

  it("reads every line it does not stop on as Node.js's --env-file does", {
    skip: process.platform === 'win32',
  }, () => {
    for (const text of fine) {
      assert.equal(envfile(text, 'node'), '', `${JSON.stringify(text)} was stopped on`);
      const node = util.parseEnv(text);
      for (const name of namesIn(text)) {
        assert.equal(envfile(text, 'node', name), node[name] ?? '', `${JSON.stringify(text)}: ${name}`);
      }
    }
  });

  it('says each line Node.js would read otherwise than written, by its number', {
    skip: process.platform === 'win32',
  }, () => {
    const said = (text: string | Buffer) => envfile(text, 'node').trim().split('\n');
    for (const [text, expected] of misread) assert.match(said(text)[0] ?? '', expected, JSON.stringify(text));
  });

  it('notes a Windows path in double quotes that holds \\n, read as Node.js reads it, without a stop', {
    skip: process.platform === 'win32',
  }, () => {
    for (const [text, expected] of noted) {
      // One line said, marked as one that stops nothing.
      assert.deepEqual(
        envfile(text, 'node').trim().split('\n').length,
        1,
        `${JSON.stringify(text)} gave more than its note`,
      );
      assert.match(envfile(text, 'node').trim(), expected, JSON.stringify(text));
      // The value as Node.js reads it, its line break in: a note, not a change of what is read.
      const node = util.parseEnv(text);
      for (const name of namesIn(text))
        assert.equal(envfile(text, 'node', name), node[name] ?? '', JSON.stringify(text));
    }
  });

  it('reads a value as Compose does, for the front door', { skip: process.platform === 'win32' }, () => {
    // Compose leaves the mark out, ends a value at a # after a space only, takes NAME: value and \" in double quotes.
    assert.equal(envfile('\ufeffTZ=Asia/Seoul\n', 'compose', 'TZ'), 'Asia/Seoul');
    assert.equal(
      envfile('JUKECORD_OIDC_LABEL=Team#1 login # the key\n', 'compose', 'JUKECORD_OIDC_LABEL'),
      'Team#1 login',
    );
    assert.equal(
      envfile('JUKECORD_PUBLIC_URL : https://music.example.com\n', 'compose', 'JUKECORD_PUBLIC_URL'),
      'https://music.example.com',
    );
    assert.equal(envfile('JUKECORD_OIDC_LABEL="a \\"b\\" c"\n', 'compose', 'JUKECORD_OIDC_LABEL'), 'a "b" c');
    assert.equal(envfile('TZ = UTC\nTZ= Europe/Berlin \n', 'compose', 'TZ'), 'Europe/Berlin');
  });

  it("reads every value as this machine's Compose does, when there is one", (context) => {
    if (spawnSync('docker', ['compose', 'version']).status !== 0) return context.skip('no Docker Compose here');
    const texts = [
      'JUKECORD_A = two\n',
      'export JUKECORD_A=seven\n',
      'JUKECORD_A=Team#1 login # c\n',
      'JUKECORD_A=a\t#tab\n',
      'JUKECORD_A=  #c\n',
      '\ufeffJUKECORD_A=bom\n',
      "JUKECORD_A='x' trailing\n",
      'JUKECORD_A="quoted # kept" # comment\n',
      'JUKECORD_A: colon\n',
      'JUKECORD_A="a \\"b\\" c"\n',
      'JUKECORD_A="multi\nline"\n',
      'JUKECORD_A= \nJUKECORD_B=next\n',
      'JUKECORD_A=\r\nJUKECORD_B=crlf\r\n',
    ];
    for (const text of texts) {
      const project = fs.mkdtempSync(path.join(folder, 'compose-'));
      fs.writeFileSync(path.join(project, '.env'), text);
      fs.writeFileSync(
        path.join(project, 'compose.yaml'),
        'services:\n  s:\n    image: busybox\n    env_file:\n      - path: .env\n        required: false\n',
      );
      const config = spawnSync('docker', ['compose', 'config', '--format', 'json'], { cwd: project, encoding: 'utf8' });
      assert.equal(config.status, 0, config.stderr);
      const environment =
        (JSON.parse(config.stdout) as { services: { s: { environment?: Record<string, string> } } }).services.s
          .environment ?? {};
      for (const name of namesIn(text)) {
        assert.equal(envfile(text, 'compose', name), environment[name] ?? '', `${JSON.stringify(text)}: ${name}`);
      }
    }
  });
});

describe('the launcher for Windows', () => {
  const cmd = read('deploy/bundle/jukecord.cmd');

  it('runs every jukecord with its defaults, which Node.js puts in place once it has read .env', () => {
    // :default hands each value over by a name of its own (set under the setting's name, it would hide .env's).
    assert.match(cmd, /^:default\nset "jukecord\.default\.%~1=%~2"\nexit \/b 0$/m);
    assert.match(cmd, /^set preload="--require=%here%\\lib\\defaults\.cjs"$/m);
    // Every Node.js that runs jukecord or its command takes them (the check of .env before them needs none).
    const runs = [...cmd.matchAll(/^"%node%" (.*)"%app%\\src\\(?:cli\\)?main\.js"/gm)];
    assert.equal(runs.length, 7);
    for (const run of runs) assert.match(run[1] ?? '', /^%envfile% %preload% /, run[0]);
    // Each Windows program carries the file, beside its check of .env.
    assert.match(
      read('scripts/bundle.ts'),
      /fs\.copyFileSync\('deploy\/bundle\/defaults\.cjs', path\.join\(stage, 'lib', 'defaults\.cjs'\)\)/,
    );
  });

  it('takes a default only where neither the environment nor .env gives a value, an empty one counting as none', () => {
    // The launcher's values as jukecord.cmd hands them over (the folder's own, for a program in C:\jukecord).
    const defaults: Record<string, string> = {
      JUKECORD_DATA_DIR: 'C:\\Users\\host\\AppData\\Local\\jukecord',
      JUKECORD_FFMPEG: 'C:\\jukecord\\lib\\ffmpeg\\ffmpeg.exe',
      JUKECORD_YTDLP: 'C:\\jukecord\\lib\\yt-dlp\\yt-dlp.exe',
      JUKECORD_SUPERVISOR: 'launcher',
    };
    const carried = Object.fromEntries(
      Object.entries(defaults).map(([name, value]) => [`jukecord.default.${name}`, value]),
    );
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cmd-defaults-'));
    // What jukecord finds in its environment, run as jukecord.cmd runs it: .env named when there is one, then the file.
    const seen = (text: string | null, env: Record<string, string> = {}) => {
      const file = path.join(folder, '.env');
      if (text !== null) fs.writeFileSync(file, text);
      const ran = spawnSync(
        process.execPath,
        [
          ...(text === null ? [] : [`--env-file=${file}`]),
          `--require=${path.resolve('deploy/bundle/defaults.cjs')}`,
          '-e',
          'console.log(JSON.stringify(process.env))',
        ],
        { env: { PATH: process.env.PATH ?? '', ...carried, ...env }, encoding: 'utf8' },
      );
      fs.rmSync(file, { force: true });
      assert.equal(ran.status, 0, ran.stderr);
      return JSON.parse(ran.stdout) as Record<string, string>;
    };
    // jukecord's own rule: the environment's value, else .env's as Node.js reads it, else the default; one of nothing
    // or only spaces is none (in the environment too, where Node.js would keep it over .env's).
    const blank = (value: string | undefined) => (value ?? '').trim() === '';
    const expected = (text: string | null, env: Record<string, string>, name: string) => {
      // The file as Compose reads it, a byte-order mark at its start left out.
      const read = text === null ? {} : util.parseEnv(text.replace(/^\ufeff/, ''));
      if (!blank(env[name])) return env[name];
      if (!blank(read[name])) return read[name];
      return defaults[name];
    };
    const cases: [string | null, Record<string, string>?][] = [
      [null],
      ['JUKECORD_DATA_DIR=\n'],
      ['JUKECORD_DATA_DIR=""\n'],
      ["JUKECORD_DATA_DIR=''\r\n"],
      ['JUKECORD_DATA_DIR="  "\n'],
      ['JUKECORD_DATA_DIR= # none\n'],
      ['# JUKECORD_DATA_DIR=D:\\music\n'],
      ['JUKECORD_DATA_DIR=D:\\music\n'],
      ['JUKECORD_DATA_DIR = D:\\music\r\n'],
      ['\tJUKECORD_DATA_DIR\t=\tD:\\music\n'],
      ['export JUKECORD_DATA_DIR=D:\\music\n'],
      ['JUKECORD_DATA_DIR=D:\\music\nJUKECORD_DATA_DIR=\n'],
      ['JUKECORD_DATA_DIR=D:\\music\n', { JUKECORD_DATA_DIR: 'E:\\jukecord' }],
      ['JUKECORD_DATA_DIR=D:\\music\n', { JUKECORD_DATA_DIR: ' ' }],
      ['JUKECORD_SUPERVISOR=\nJUKECORD_FFMPEG="D:\\ffmpeg\\ffmpeg.exe"\nJUKECORD_YTDLP=\n'],
      // Saved by Windows PowerShell 5.1 (Set-Content -Encoding utf8): a byte-order mark before the first setting.
      ['\ufeffJUKECORD_DATA_DIR=D:\\music\r\nJUKECORD_FFMPEG=D:\\ffmpeg.exe\r\n'],
      ['\ufeffJUKECORD_DATA_DIR=D:\\music\r\n', { JUKECORD_DATA_DIR: 'E:\\jukecord' }],
    ];
    try {
      for (const [text, env = {}] of cases) {
        const got = seen(text, env);
        for (const name of Object.keys(defaults)) {
          assert.equal(got[name], expected(text, env, name), `${JSON.stringify(text)} ${JSON.stringify(env)}: ${name}`);
        }
        // The variables that carried the values are gone before jukecord starts, and so is a name with the mark.
        assert.deepEqual(
          Object.keys(got).filter((key) => key.startsWith('jukecord.default.') || key.startsWith('\ufeff')),
          [],
        );
      }
      // An empty value in .env, as one may write it to mean nothing: the data stays in the system's folder for it.
      assert.equal(seen('JUKECORD_DATA_DIR=""\n').JUKECORD_DATA_DIR, defaults.JUKECORD_DATA_DIR);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  it('checks .env before anything but the help and down, and has up, down and version', () => {
    const at = (text: string) => cmd.indexOf(text);
    const check = at('if exist "%settings%" "%node%" "%here%\\lib\\envfile.cjs" "%settings%" || exit /b 2');
    assert.ok(check > 0, 'no check of .env');
    assert.ok(at('if /i "%~1"=="--help" goto help') < check && at('if /i "%~1"=="down" goto down') < check);
    assert.ok(
      check < at('if /i "%~1"=="start" goto start') &&
        check < at('"%node%" %envfile% %preload% %quiet% "%app%\\src\\cli\\main.js" %*'),
    );
    assert.match(cmd, /^if \/i "%~1"=="up" goto start$/m);
    // Before jukecord runs, version says the programs' version after the status's own words, and keeps its exit code
    // (not in JSON); help with a command after it is that command's help, the launcher's own words its list.
    assert.match(
      cmd,
      /^set "code=%errorlevel%"\nif "%code%"=="0" exit \/b 0\nfor %%w in \(%\*\) do if \/i "%%~w"=="--json" exit \/b %code%\n"%node%" %envfile% %preload% %quiet% "%app%\\src\\cli\\main\.js" --version\nexit \/b %code%$/m,
    );
    assert.match(
      cmd,
      /^:help\n(rem .*\n)*if "%~2"=="" goto helpall\nfor %%w in \(start up down open version help\) do if \/i "%~2"=="%%w" goto helpall\n"%node%" %envfile% %preload% %quiet% "%app%\\src\\cli\\main\.js" help %2 %3 %4 %5 %6 %7 %8 %9$/m,
    );
    assert.match(
      cmd,
      /^:version\n(rem .*\n)*"%node%" %envfile% %preload% %quiet% "%app%\\src\\cli\\main\.js" status %2 %3 %4 %5 %6 %7 %8 %9$/m,
    );
    assert.match(
      cmd,
      /^:down\n(rem .*\n)*>&2 echo jukecord: on Windows, jukecord stops with Ctrl\+C in the window where \.\\jukecord start runs\nexit \/b 1$/m,
    );
    // The check goes into each Windows program, beside Node.js.
    assert.match(
      read('scripts/bundle.ts'),
      /fs\.copyFileSync\('deploy\/bundle\/envfile\.cjs', path\.join\(stage, 'lib', 'envfile\.cjs'\)\)/,
    );
  });

  it("has a README.txt in each program that offers only what that system's launcher does", () => {
    // The words jukecord.cmd sends to :down, which says that Ctrl+C stops jukecord there, and exits 1.
    const refused = [...cmd.matchAll(/^if \/i "%~1"=="(\w+)" goto down$/gm)].map((match) => match[1] ?? '');
    assert.deepEqual(refused, ['down']);
    for (const target of TARGETS) {
      const text = readme(target);
      // Every word of the template filled in.
      assert.doesNotMatch(text, /@[A-Z]+@/, target);
      // Every line within 120 columns, whatever the system's data folder is called (macOS's is the longest).
      for (const line of text.split('\n')) assert.ok(line.length <= 120, `${target}: ${line.length} columns: ${line}`);
      // Each command the text names, as it is typed there: .\jukecord open on Windows, ./jukecord open elsewhere.
      const named = new Set([...text.matchAll(/\.[\\/]jukecord (\w+)/g)].map((match) => match[1] ?? ''));
      assert.ok(named.has('start') && named.has('open'), `${target}: ${[...named].join(', ')}`);
      if (target.startsWith('windows-')) {
        // Windows' README.txt said ".\jukecord down   stop it from another terminal", which jukecord.cmd refuses.
        for (const word of refused) assert.ok(!named.has(word), `${target}'s README.txt offers .\\jukecord ${word}`);
        assert.doesNotMatch(text, /\.\/jukecord/, `${target}'s README.txt names the launcher for Linux and macOS`);
      } else {
        assert.ok(named.has('down'), `${target}'s README.txt does not say how to stop it from another terminal`);
        assert.doesNotMatch(text, /\.\\jukecord/, `${target}'s README.txt names the launcher for Windows`);
      }
    }
  });

  it('says when .env is UTF-16, in the words of the launcher for Linux, and reads a byte-order mark as Compose does', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cmd-env-'));
    const checked = (bytes: Buffer) => {
      const file = path.join(folder, '.env');
      fs.writeFileSync(file, bytes);
      return { file, ...spawnSync(process.execPath, ['deploy/bundle/envfile.cjs', file], { encoding: 'utf8' }) };
    };
    try {
      const utf16 = checked(Buffer.from('\ufeffJUKECORD_DISCORD_TOKEN=abc\r\n', 'utf16le'));
      assert.equal(utf16.status, 2);
      assert.equal(
        utf16.stderr,
        `jukecord: some lines of ${utf16.file} would not be read as written:\n- line 1: the file is saved as UTF-16: save it as UTF-8\n`,
      );
      // The same line as the launcher for Linux and macOS says it, for the same file.
      const reader = path.join(folder, 'envfile.sh');
      fs.writeFileSync(reader, envfileOf('deploy/bundle/jukecord'));
      fs.writeFileSync(utf16.file, Buffer.from('\ufeffJUKECORD_DISCORD_TOKEN=abc\r\n', 'utf16le'));
      const sh = spawnSync('sh', ['-c', '. "$0"; envfile node "$1"', reader, utf16.file], { encoding: 'utf8' });
      assert.equal(`- ${sh.stdout}`, utf16.stderr.split('\n').slice(1).join('\n'));
      // A byte-order mark before a setting or a comment (Windows PowerShell 5.1's Set-Content -Encoding utf8), with
      // Windows line endings: read as Compose reads it, nothing said; a file without one is read as it is.
      for (const text of [
        '\ufeffJUKECORD_DATA_DIR=D:\\music\r\nJUKECORD_PORT=8801\r\n',
        '\ufeff# settings\r\nJUKECORD_PORT=8801\r\n',
        'JUKECORD_PORT=8801\n',
      ]) {
        const read = checked(Buffer.from(text));
        assert.equal(read.status, 0, JSON.stringify(text));
        assert.equal(read.stderr, '', JSON.stringify(text));
      }
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  it('stops at every line the launcher for Linux and macOS stops at, in its words, and at no other', {
    skip: process.platform === 'win32',
  }, () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cmd-lines-'));
    const reader = path.join(folder, 'envfile.sh');
    fs.writeFileSync(reader, envfileOf('deploy/bundle/jukecord'));
    // Besides the lists above: values over several lines, closed and never closed, a quoted value with a comment after
    // it, a line that is no setting, and an empty file.
    const more = [
      'JUKECORD_OIDC_LABEL="Team\nlogin"\nJUKECORD_DATA_DIR=~/after\n',
      'JUKECORD_OIDC_LABEL="Team\nJUKECORD_PORT=8801\n',
      "JUKECORD_LDAP_BIND_PASSWORD='pa#ss' # the directory's\n",
      '\ufeffJUKECORD_PORT: 8801\r\n= 8801\r\n',
      // A note beside a stop: both said, and the stop is what ends it.
      'JUKECORD_DATA_DIR="D:\\new folder"\nJUKECORD_OIDC_LABEL=Team#1\n',
      '',
    ];
    // What a launcher says of these lines: those that stop it under one heading, those it only notes (marked ~) under
    // another.
    const told = (file: string, lines: string[]) => {
      const stops = lines.filter((line) => !line.startsWith('~ '));
      const notes = lines.filter((line) => line.startsWith('~ ')).map((line) => line.slice(2));
      const under = (heading: string, said: string[]) =>
        said.length > 0
          ? `jukecord: some lines of ${file} ${heading}:\n${said.map((line) => `- ${line}\n`).join('')}`
          : '';
      return { text: under('would not be read as written', stops) + under('may not be read as meant', notes), stops };
    };
    try {
      for (const text of [...fine, ...misread.map(([text]) => text), ...noted.map(([text]) => text), ...more]) {
        const file = path.join(folder, '.env');
        fs.writeFileSync(file, text);
        const sh = spawnSync('sh', ['-c', '. "$0"; envfile node "$1"', reader, file], { encoding: 'utf8' });
        const expected = told(
          file,
          sh.stdout.split('\n').filter((line) => line !== ''),
        );
        // The Windows launcher's check, as jukecord.cmd runs it: a # inside a value or a ~ passed it without a word.
        const windows = spawnSync(process.execPath, ['deploy/bundle/envfile.cjs', file], { encoding: 'utf8' });
        assert.equal(windows.stderr, expected.text, JSON.stringify(text));
        assert.equal(windows.status, expected.stops.length > 0 ? 2 : 0, JSON.stringify(text));
      }
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});
