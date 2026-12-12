/**
 * jukecord's entry point: reads the settings, opens the database and the cache, and starts the parts that are
 * configured (the Discord bot needs a token; without one jukecord runs browser-only).
 *
 * One process is all of jukecord (JUKECORD_ROLE=all, the default). Split into services from the same image, the core
 * is everything but the web server, with what its edges need of it instead (roles/core.ts), and an edge is the web
 * server over the core (roles/edge.ts). Each role starts what it needs and nothing else.
 *
 * This file only connects parts; each of them is tested on its own. The order matters in five places: the ports are
 * tried before the database is opened, so a start that cannot listen changes nothing in it, the database is held
 * before its schema is brought up to date, so a copy into it is waited for first, a core takes its lease on the bus
 * before anything that only one core may do (its ports among them), the players are restored before the bot starts,
 * so a slash command never meets a half-restored player, and on shutdown the players are halted, then their positions
 * saved (unless another jukecord acts now), before the database closes.
 */
// First of all: an older Node.js than jukecord needs is told so and stops here, before any other module runs.
import './node-version.ts';
// Then the first name of a .env saved with a byte-order mark, put back under itself before anything reads it.
import './env-mark.ts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Access } from './app/access.ts';
import { Actions, type Directory } from './app/actions.ts';
import { type AlertSink, Alerts, leftLoopAlert, restartedAlert, turnedAwayAlert } from './app/alerts.ts';
import { Autoplay } from './app/autoplay.ts';
import { Awake } from './app/awake.ts';
import { BackupSchedule, listBackups, makeBackup } from './app/backups.ts';
import { latestYtDlpRelease, runDoctor } from './app/doctor.ts';
import { busPart, cachePart, databasePart, discordPart, Health, toolPart } from './app/health.ts';
import { Rest } from './app/rest.ts';
import { SkipVotes } from './app/votes.ts';
import { LoginChecks } from './auth/check.ts';
import { LdapLogin } from './auth/ldap.ts';
import { OidcLogin } from './auth/oidc.ts';
import { describeAuthorities, trustAuthorities } from './authorities.ts';
import { CoreBeat, type CoreFacts } from './bus/beat.ts';
import { serviceId } from './bus/commands.ts';
import { RedisTransport } from './bus/redis.ts';
import { type BusTransport, busNames } from './bus/transport.ts';
import type { Cache } from './cache/cache.ts';
import { openCache } from './cache/open.ts';
import { type Config, ConfigError, unknownVariables } from './config.ts';
import { Bus } from './core/bus.ts';
import { systemClock } from './core/clock.ts';
import { Fence } from './core/fence.ts';
import { GuildLanes, throwFromTimer } from './core/lanes.ts';
import { Players } from './core/players.ts';
import { QueueService } from './core/queue.ts';
import { plainReason, programMissing } from './core/reasons.ts';
import { Bot } from './discord/bot.ts';
import { FolderHeld, type FolderHold, HOLD_FILE, holdDataFolder } from './folder-hold.ts';
import { watchLauncher } from './launched.ts';
import { ConsoleSink, createLogger, FileSink, type RootLogger } from './log.ts';
import { publicAddressesOnly } from './media/address.ts';
import { BatchLookups } from './media/batch.ts';
import { MediaCache } from './media/cache.ts';
import { Covers } from './media/covers.ts';
import { startEgressGuard } from './media/egress.ts';
import { publicFetch } from './media/fetch.ts';
import { Ffmpeg } from './media/ffmpeg.ts';
import { Links } from './media/links.ts';
import { LrclibClient, Lyrics } from './media/lyrics.ts';
import { outbound } from './media/outbound.ts';
import { Prefetcher } from './media/prefetch.ts';
import { Media } from './media/preparer.ts';
import { endPrograms } from './media/process.ts';
import { proxyRules } from './media/proxy.ts';
import { Resolver } from './media/resolver.ts';
import { Search } from './media/search.ts';
import { tooOldForYouTube, YtDlp } from './media/ytdlp.ts';
import { databaseReport } from './metrics/database.ts';
import { ToolWatch } from './metrics/media.ts';
import { MetricsRegistry } from './metrics/registry.ts';
import { diskMetrics, EventLoop, runtimeMetrics } from './metrics/runtime.ts';
import { describeService, discordMetrics, playerMetrics } from './metrics/service.ts';
import { sharedCacheReport } from './metrics/services.ts';
import { clusterLinkNote, commandHere, hostAndPort, loginLine, networkUrls, restoreWords } from './reach.ts';
import { type CoreServices, startCoreServices } from './roles/core.ts';
import { startEdge } from './roles/edge.ts';
import { transportPart } from './roles/health.ts';
import { WaitingAnswers } from './roles/waiting.ts';
import { applyLive, type LiveParts } from './settings/apply.ts';
import { announceOnBus, announceRestart, edgeSettings, remoteSettings, takeInFromBus } from './settings/bus.ts';
import { findDefinition } from './settings/definitions.ts';
import { type FileSettings, readSettingsFile, SettingsFile, SettingsFileError } from './settings/file.ts';
import { type LayerRules, rulesFor, sourceOf } from './settings/layers.ts';
import { DatabaseMove } from './settings/move.ts';
import { RESTART_EXIT_CODE, supervisorOf } from './settings/restart.ts';
import { HostSettings } from './settings/service.ts';
import { allSettings, dataFolderOf, firstSettings, settledProblems } from './settings/start.ts';
import {
  dataFolderProblem,
  fileInTheWay,
  jukecordThere,
  portsFree,
  type StartContext,
  startFailure,
} from './start-failure.ts';
import { describeAddress, namedByServer } from './store/address.ts';
import { ACTING_RECORD, ActingElsewhere, type DatabaseHold, holdActing, holdDatabase } from './store/hold.ts';
import { ConnectionError } from './store/network.ts';
import { settleCopy } from './store/note.ts';
import { openStore } from './store/open.ts';
import { DatabaseOutage } from './store/outage.ts';
import { StoreError } from './store/sql.ts';
import type { SavedSetting, Store } from './store/store.ts';
import { timeZoneProblem } from './time-zone.ts';
import { quietWhenReaderGoes } from './util/pipes.ts';
import { VERSION } from './version.ts';
import { startWatchdog, takeWatchdogMark } from './watchdog.ts';
import { Auth, ensureHostToken } from './web/auth.ts';
import { MediaFiles } from './web/files.ts';
import { COVERS, Limit } from './web/limits.ts';
import { readLogs } from './web/logs.ts';
import { Presenter } from './web/present.ts';
import { createWebServer, type WebServer } from './web/server.ts';

// The most tracks one playlist adds: enough for any party, small enough not to bury the queue.
const MAX_PLAYLIST = 500;

// The built panel, beside the source in a checkout and in the image (panel/dist, made by `npm run build`).
const PANEL_DIR = fileURLToPath(new URL('../panel/dist', import.meta.url));

// What a crash runs before exiting: saving the players' positions, once they exist (see main).
let crashCheckpoint: () => Promise<void> = async () => {};
// The programs' launcher, watched from the very start: one killed meanwhile (no signal handed on) has jukecord stop as
// on SIGTERM once it can, rather than run on alone (launched.ts).
const launcher = watchLauncher();
// Set by the first unexpected error: the exit it makes is under way.
let crashing = false;

// Settings problems are printed as a list and the process exits with 2 (a usage error), before anything starts.
function refuseSettings(problems: readonly string[]): number {
  process.stderr.write(`${new ConfigError(problems).message}\n`);
  return 2;
}

// What a start that fails knew so far, for its sentence: the ports and the command (see start-failure.ts).
let startContext: StartContext | null = null;
// This process's hold on its data folder (folder-hold.ts), given back as it stops (the system does it at its end too).
let folderHold: FolderHold = { release: () => {} };

async function main(): Promise<number> {
  // A console nobody reads any more (piped into head, a tee that ended) leaves jukecord running on its log file, rather
  // than ending it on an error of the console's own.
  quietWhenReaderGoes();
  // Everything jukecord writes (the database, logins, logs, the cache) is for its own user only.
  process.umask(0o077);
  const env = process.env;
  const cwd = process.cwd();
  // Where values may come from (src/settings/layers.ts): one process may save every setting but the data folder; a
  // split jukecord's services read what settings.json would hold from their environment only (the one predicate).
  const rules = rulesFor(env);
  // A file where the data folder would be is said as itself before settings.json is looked for in it (it was
  // "settings.json cannot be read"); nothing is made yet, so a setting refused below leaves nothing behind.
  const inTheWay = fileInTheWay(dataFolderOf(env, cwd));
  if (inTheWay) return refuseSettings([inTheWay]);
  // The settings saved in the data folder (settings.json): where the database is, where jukecord listens, the secrets.
  // A file that cannot be read keeps jukecord from starting, as a setting that cannot is.
  let fileSettings: FileSettings;
  try {
    fileSettings = readSettingsFile(dataFolderOf(env, cwd));
  } catch (error) {
    if (error instanceof SettingsFileError) return refuseSettings([error.message]);
    throw error;
  }
  // First what is needed before the database opens (src/settings/start.ts); the rest once it is open.
  const first = firstSettings(env, cwd, fileSettings, rules);
  if (!first.config) return refuseSettings(first.problems);
  // What the environment and settings.json get wrong that no value saved in the database could mend, said before the
  // start's line, alone, as jukecord always said a setting it refuses.
  const settled = settledProblems(env, cwd, fileSettings, rules);
  if (settled.length > 0) return refuseSettings(settled);
  const boot: Config = first.config;
  // The ports this process listens on, by their setting: the panel's and the API's, and a core's internal one.
  const ports = new Map([
    [boot.port, 'JUKECORD_PORT'],
    ...(boot.role === 'core' ? ([[boot.internal.port, 'JUKECORD_INTERNAL_PORT']] as const) : []),
  ]);
  // What a failure from here on is said with: the ports by their setting, the command, and which of where it listens
  // is a value saved from the panel or `settings set` (one the saved layer gave, not left out as refused), with where
  // the host gives one that wins over it: no command can change a saved value while jukecord does not start.
  const supervisor = supervisorOf(boot.supervisor, env);
  const layers = { file: fileSettings, database: new Map() };
  const saved = new Set(
    ['JUKECORD_HOST', 'JUKECORD_PORT'].filter((name) => {
      const setting = findDefinition(name);
      return setting && sourceOf(setting, env, layers, rules).kind === 'saved' && !first.refused.has(name);
    }),
  );
  startContext = {
    ports,
    command: commandHere({ supervisor }).command,
    saved,
    // The release's launcher reads .env beside it for every start; anything else, its own environment.
    environment: supervisor === 'launcher' ? '.env or the environment' : 'the environment jukecord starts with',
    // The name it listens on, the only one a failed lookup is blamed on as JUKECORD_HOST.
    host: boot.host,
  };
  // Its ports, tried before anything is made, said or opened (start-failure.ts): one taken ends the start in the
  // sentence a taken port always had, with nothing made of a first start (its data folder, jukecord.lock and logs/
  // were left), and the database neither opened nor brought up to date (it was found taken only once all of that was
  // done, under an older jukecord still running there). Held by a jukecord, it is said as one to stop first. A core
  // tries its own once it holds its lease, below, so a second core waits for the first as it did.
  if (boot.role !== 'core') {
    try {
      await portsFree(boot.host, ports.keys());
    } catch (error) {
      const there = await jukecordThere(error, boot.host, boot.dataDir);
      if (there === null) throw error;
      process.stderr.write(`jukecord could not start: ${there}\n`);
      return 1;
    }
  }
  // Whether this start makes its data folder (a first start): a core refused on its ports takes it away again.
  const firstStart = !fs.existsSync(boot.dataDir);
  // The data folder, made when it is not there and written once, before anything else is: one this user may not make
  // or write, or a disk that is full, is said as itself (it was a stack trace from the log's folder).
  const folder = dataFolderProblem(boot.dataDir);
  if (folder?.setting) return refuseSettings([folder.message]);
  if (folder) {
    process.stderr.write(`jukecord could not start: ${folder.message}\n`);
    return 1;
  }

  // The two sinks are kept: their format and rotation change when the settings say so.
  const consoleSink = new ConsoleSink(boot.log.format);
  const fileSink = new FileSink({
    dir: path.join(boot.dataDir, 'logs'),
    maxBytes: boot.log.maxBytes,
    files: boot.log.files,
  });
  const log = createLogger({
    level: boot.log.level,
    // Readable lines, or with JUKECORD_LOG_FORMAT=json the log file's JSON lines, for a log shipper.
    sinks: [consoleSink, fileSink],
  });
  // One jukecord per data folder (folder-hold.ts), before anything is said or opened: a second one is refused with the
  // folder and the one that runs there, in a line of its own (not in the log of the one that runs); one that starts
  // while a restore puts a backup back waits for it.
  try {
    folderHold = await holdDataFolder(
      boot.dataDir,
      { what: 'jukecord', listen: hostAndPort(boot.host, boot.port) },
      {
        wait: true,
        said: () => log.warn('a restore is putting a backup back in the data folder; jukecord starts once it is done'),
        cannot: (reason) =>
          log.warn('could not hold the data folder, which keeps a second jukecord off it; starting all the same', {
            reason,
          }),
      },
    );
  } catch (error) {
    if (!(error instanceof FolderHeld)) throw error;
    process.stderr.write(`jukecord could not start: ${error.message}\n`);
    return 1;
  }
  for (const warning of unknownVariables(env)) log.warn(warning);
  // A TZ the clock does not take keeps the time in UTC without a word (time-zone.ts): said, with the zone to write.
  const zone = timeZoneProblem(env.TZ);
  if (zone) log.warn(zone);
  // The host's own certificate authorities (JUKECORD_CA_FILE, from the environment or settings.json), trusted from
  // here on by every TLS connection this process makes, in every role: the database's, the bus's, the identity
  // provider's, the directory's, Discord's (src/authorities.ts). Before anything connects.
  if (boot.ca) trustAuthorities(boot.ca);
  log.info(`starting jukecord ${VERSION}`, {
    data: boot.dataDir,
    // Where the database is, never with its user or password.
    database: describeAddress(boot.database.address),
    // An edge never logs in to Discord: the core does.
    discord: boot.role === 'edge' ? 'at the core' : boot.discord.token ? 'yes' : 'browser-only',
    ...(boot.role !== 'all' ? { role: boot.role } : {}),
    // How many authorities the host added, and from where.
    ...(boot.ca ? { authorities: describeAuthorities(boot.ca) } : {}),
  });

  // Every number jukecord reports, for /metrics. A number that cannot be read is said in the log once per reason (a
  // scrape every fifteen seconds would repeat it all day); the others are written all the same.
  const unreadable = new Set<string>();
  const registry = new MetricsRegistry({
    onError: (error) => {
      const reason = error instanceof Error ? error.message : String(error);
      if (unreadable.has(reason)) return;
      unreadable.add(reason);
      log.warn('could not read a number for the metrics', { error });
    },
  });
  // The event loop, watched once: for the metrics, and for the web server, which turns away what can wait while
  // jukecord is behind.
  const loop = new EventLoop();
  runtimeMetrics(registry, loop);
  diskMetrics(registry, boot.dataDir);

  // A crash anywhere is logged with its stack before the process goes down; a stray rejected promise is logged and the
  // music goes on (each part already handles its own failures; this catches what slipped through).
  process.on('unhandledRejection', (reason) =>
    log.error('a promise was rejected and nobody handled it', { reason: String(reason) }),
  );
  process.on('uncaughtException', (error) => {
    log.error('jukecord stopped on an error it did not expect', { error });
    // Once: a second error while the positions are saved only adds its line to the log.
    if (crashing) return;
    crashing = true;
    // The positions are saved first. Saving takes each server's turn, after the change under way, so it may wait a
    // moment, two seconds at most; whether it worked or not, jukecord then exits (the restart starts where the last
    // save left them).
    const exit = () => process.exit(1);
    setTimeout(exit, 2000);
    crashCheckpoint().then(exit, exit);
  });

  // An edge is the web server over the core, with none of the parts below.
  if (boot.role === 'edge') {
    return runEdge({
      boot,
      env,
      cwd,
      fileSettings,
      rules,
      log,
      sinks: { console: consoleSink, file: fileSink },
      registry,
      loop,
    });
  }
  const core = boot.role === 'core';
  // A core's bus, and its lease on it, before anything only one core may do (the players, Discord, the backups): a
  // second core waits here until the first has stopped (see bus/beat.ts).
  const names = busNames(boot.bus.prefix);
  const instance = serviceId('core');
  // The facts every heartbeat carries, filled in once the bot and the web side exist below.
  let facts = (): CoreFacts => ({ discordMode: false, discordReady: false, self: null, behind: false });
  // Set when this core can no longer be sure it holds the lease: it stops (filled in once stopping is set up below).
  let lostLease = (): void => process.exit(1);
  // Set when a hold on the database was lost with its connection and found taken by someone else as it was taken again
  // (store/hold.ts): a copy into the database, or another jukecord acting on it. This one stops (filled in once
  // stopping is set up below; still starting, it ends at once).
  let heldElsewhere = (_by: 'copy' | 'acting'): void => process.exit(1);
  let transport: BusTransport | null = null;
  let beat: CoreBeat | null = null;
  // The programs' launcher gone while this start waits for another jukecord (its lease, its hold on the database), which
  // may take any time: the start ends here, a core giving its lease back first. The holds go with the process.
  const endWaiting = (): void => {
    log.info('stopping', { signal: 'the launcher is gone' });
    const exit = () => process.exit(0);
    // A bus that does not answer keeps nothing running: the lease runs out by itself.
    setTimeout(exit, 2000);
    (beat?.release() ?? Promise.resolve()).then(exit, exit);
  };
  if (core) {
    const waited = launcher.whileWaiting(endWaiting);
    const bus = await RedisTransport.open(boot.bus.url ?? '', { log: log.child('bus'), service: instance });
    transport = bus;
    beat = await CoreBeat.start({
      transport: bus,
      names,
      instance,
      version: VERSION,
      facts: () => facts(),
      log: log.child('core'),
      lost: () => lostLease(),
    });
    waited();
    // Its two ports, now that it holds the lease, before its database is opened (as one process tries its port above).
    try {
      await portsFree(boot.host, ports.keys());
    } catch (error) {
      // Its lease given back first, as when its database cannot be had: another core need not wait for it to run out.
      await beat.release();
      await bus.close();
      // A first start leaves nothing it made: its log and the hold's file, then the folder itself.
      if (firstStart) unmakeDataFolder(boot.dataDir, folderHold);
      const there = await jukecordThere(error, boot.host, boot.dataDir);
      if (there === null) throw error;
      process.stderr.write(`jukecord could not start: ${there}\n`);
      return 1;
    }
  }

  // The database JUKECORD_DATABASE_URL names (the data folder's SQLite file by default); a server is waited for while it
  // does not answer yet, up to a minute. One that cannot be reached, or refuses jukecord, is said in its words and
  // jukecord ends: there is nothing it can do without its database. Each statement is reported for the metrics.
  let store: Store;
  // Held while this jukecord runs, so `jukecord db copy` refuses to copy into it (store/hold.ts): taken before its
  // schema is brought up to date (a server's once it answers, a SQLite file's before it is opened or made), so a copy
  // into it under way is waited for before anything is made or changed in it (the start migrated first, beside the
  // copy, and waited only after).
  let hold: DatabaseHold = { sure: () => true, release: async () => {} };
  // And held alone, as the jukecord that plays on this database (store/hold.ts): one process run by hand is refused
  // while another jukecord acts on it, before anything is made or changed in it; a core waits for the one before it, as
  // it waits for its lease, and so does one process a supervisor runs (refused, it was only started again, and again).
  // Two jukecords on one database both played, each writing over the other's state, without a word.
  let acting: DatabaseHold = { sure: () => true, release: async () => {} };
  // What the port answers while the start waits for the acting hold (roles/waiting.ts): nothing listened there, so a
  // cluster took the start for one that hangs, and `jukecord status` could not say why it waited.
  const waiting = new WaitingAnswers(boot.host, boot.port, log.child('database'));
  try {
    store = await openStore(boot.database.address, {
      pool: boot.database.pool,
      log: log.child('database'),
      report: databaseReport(registry),
      beforeSchema: async () => {
        const waited = launcher.whileWaiting(endWaiting);
        hold = await holdDatabase(boot.database.address, log.child('database'), {
          taken: () => heldElsewhere('copy'),
        });
        acting = await holdActing(boot.database.address, log.child('database'), {
          wait: core || supervisor !== 'none',
          core,
          events: { taken: () => heldElsewhere('acting'), waiting: (why) => waiting.set(why) },
          // Which session of the server's holds it, kept in the data folder: a start soon after its connection was cut
          // on the way finds its own earlier session holding it, and waits for the server to end that one.
          record: path.join(boot.dataDir, ACTING_RECORD),
        });
        // Had: from here on a start is soon done, or ends by itself, and nothing that changes the database is cut off.
        waited();
        // The port is let go, for the panel and the API to take once the start is done.
        await waiting.close();
      },
    });
  } catch (error) {
    // Given back as the start ends here, for a copy or a core waiting for them, with the port it waited on.
    await waiting.close();
    await acting.release();
    await hold.release();
    if (error instanceof ActingElsewhere) {
      // Another jukecord plays on this database, and nothing would start this one again (run by hand): refused as a
      // start that cannot be is, in a sentence of its own, with nothing made of a first start left behind.
      if (firstStart) unmakeDataFolder(boot.dataDir, folderHold);
      process.stderr.write(`jukecord could not start: ${error.message}\n`);
      return 1;
    }
    // A database that refuses jukecord (a schema newer than this jukecord's, a server set up so that jukecord cannot
    // write) is said in one line too, as an unreachable one is: what to change, never a stack.
    if (!(error instanceof ConnectionError) && !(error instanceof StoreError)) throw error;
    log.error(error instanceof StoreError ? 'jukecord cannot use its database' : 'jukecord cannot reach its database', {
      reason: error.message,
    });
    // A core gives its lease back first: another core need not wait for it to run out.
    await beat?.release();
    await transport?.close();
    // Settings the environment and settings.json give that would be refused anyway are said too, as before the
    // database was waited for: the host mends both in one go.
    const without = allSettings(env, cwd, { file: fileSettings, database: new Map() }, rules);
    if (!without.config) return refuseSettings(without.problems);
    return 1;
  }
  if (boot.database.address.kind !== 'sqlite') {
    log.info('the database is open', { server: `${store.sql.server.product} ${store.sql.server.version}` });
  }
  // The database a copy from a SQLite file went into, used now: that file keeps a note of where its data went.
  settleCopy(boot.dataDir, namedByServer(boot.database.address, store.sql.server));
  // A new database (its schema made by this start) on a data folder jukecord ran on before: its data may be gone (a
  // database volume lost beside a kept data volume, a jukecord.db removed), and it started empty without a word. Said
  // once, with the newest backup and how to put it back; jukecord starts all the same.
  if (store.schemaMade) {
    const lost = usedBefore(boot.dataDir, (file) =>
      restoreWords({ supervisor: supervisorOf(boot.supervisor, env), role: boot.role }, file),
    );
    if (lost) log.warn(lost);
  }
  // Every setting now, with the values saved in the database too. A saved value the rules refuse now is left out and
  // said (the page shows it); a problem of the environment's own keeps jukecord from starting, as before.
  const rows = await store.hostSettings.all();
  await dropMisplaced(store, rows, log);
  const all = allSettings(
    env,
    cwd,
    { file: fileSettings, database: new Map(rows.map((row) => [row.name, row])) },
    rules,
  );
  if (!all.config) {
    await store.close();
    await beat?.release();
    await transport?.close();
    return refuseSettings(all.problems);
  }
  const config: Config = all.config;
  const refused = new Map([...first.refused, ...all.refused]);
  sayRefused(log, refused);
  // The log as the saved settings have it, now that they are read (the lines so far used the environment's).
  takeLog(log, { console: consoleSink, file: fileSink }, config);
  // The shared cache (src/cache): the rates, the login links and failed logins, the searches' and the links' short
  // answers. In this process's memory, all one process needs, unless JUKECORD_CACHE_URL names a Redis or Valkey server
  // (a core's is its bus's unless told otherwise); its reads are counted.
  const sharedCache: Cache = await openCache({
    url: config.cacheUrl,
    prefix: config.bus.prefix,
    log: log.child('cache'),
    service: core ? instance : 'all',
    report: sharedCacheReport(registry),
  });
  // Every server's lane: its changes take turns there, whichever part of jukecord makes them (see core/lanes.ts).
  const lanes = new GuildLanes();
  // The database not answering, as the work timers start meets it (a track's end, a card drawn again, a vote counted
  // again): said once, waited out, and done once it answers (store/outage.ts). One statement every few seconds asks.
  const outage = new DatabaseOutage({
    log: log.child('database'),
    // Answering, and its hold on the database sure: work that waited for a hold being taken again goes on once it is.
    probe: async () => acting.sure() && (await store.health()).ok,
    clock: systemClock,
  });
  // Trouble said in the log and in each server's alerts channel (app/alerts.ts); the bot posts them once it exists.
  let alertSink: AlertSink | null = null;
  const alerts = new Alerts({
    settings: store.settings,
    sink: () => alertSink,
    log: log.child('alerts'),
    clock: systemClock,
  });
  // The watchdog ended the last run (its mark, src/watchdog.ts): said once, here and in the alerts channels (those
  // once the bot is there to post them, below).
  const watchdogMark = path.join(config.dataDir, 'watchdog.json');
  const lastRun = takeWatchdogMark(watchdogMark);
  if (lastRun) {
    log.warn('the watchdog ended the last run: its main thread had stopped answering', {
      stillSeconds: Math.round(lastRun.stillMs / 1000),
    });
  }
  // A listener that fails is logged with its server; the others still hear the change (see Bus).
  const bus = new Bus((event, guildId, error) => log.error('a listener failed', { event, guild: guildId, error }));
  // Whether this process may still act (core/fence.ts): while it is sure of its acting hold on the database, and a core
  // while it is sure of its lease too; the players, the queues and the core's commands ask it before they change or
  // write anything.
  const fence = new Fence(
    () => beat?.sure() ?? true,
    () => acting.sure(),
  );
  const queue = new QueueService(store.queue, bus, lanes, fence);
  const cache = new MediaCache({
    dir: path.join(config.dataDir, 'cache'),
    maxBytes: config.media.cacheMaxBytes,
    log: log.child('cache'),
    metrics: registry,
  });
  cache.init();
  // yt-dlp writes cookies back to the file it was given; it gets a private copy, so a read-only mounted secret works.
  let cookies: string | null = null;
  if (config.media.cookies) {
    cookies = path.join(config.dataDir, 'yt-dlp-cookies.txt');
    fs.copyFileSync(config.media.cookies, cookies);
    fs.chmodSync(cookies, 0o600);
  }
  // The proxy the environment names (HTTPS_PROXY, HTTP_PROXY, NO_PROXY, as curl reads them) for jukecord's requests
  // to the internet: said once, with what jukecord cannot use of it (media/proxy.ts).
  const proxies = proxyRules(env);
  if (proxies.described) log.info('jukecord reaches the internet through a proxy', { proxy: proxies.described });
  for (const problem of proxies.problems) log.warn(problem);
  // Every connection yt-dlp makes goes through the address guard, unless private addresses are allowed (egress.ts);
  // the guard goes through the proxy, after its checks. Without the guard, yt-dlp reads the proxy itself.
  const egress = config.media.allowPrivate
    ? null
    : await startEgressGuard({ log: log.child('egress'), proxy: proxies });
  // Every run of yt-dlp and ffmpeg is counted, and tells whether the program is there (/readyz says so).
  const tools = new ToolWatch(registry);
  const ffmpeg = new Ffmpeg(config.media.ffmpeg, tools);
  // yt-dlp runs YouTube's scripts with this very Node binary (the image has no other JavaScript runtime).
  const ytdlp = new YtDlp({
    proxy: egress?.url ?? null,
    // A run cut off at its time limit while the proxy did not carry its connections says so (egress.ts).
    ...(egress ? { proxyTrouble: (since: number) => egress.troubleSince(since) } : {}),
    cookies,
    binary: config.media.ytdlp,
    jsRuntime: `node:${process.execPath}`,
    timeoutMs: config.media.fetchTimeoutMs,
    maxPlaylist: MAX_PLAYLIST,
    cacheDir: path.join(config.dataDir, 'yt-dlp'),
    tools,
    // A direct link's file is asked its own tags and length, through the same guard (the image has no ffprobe: FFmpeg
    // reads them), within the fetch's time limit and half a minute at most: what it says is a lookup's extra.
    probe: (url, signal) =>
      ffmpeg.tags(url, {
        proxy: egress?.url ?? null,
        ...(signal ? { signal } : {}),
        timeoutMs: Math.min(config.media.fetchTimeoutMs, 30_000),
      }),
  });
  // A yt-dlp too old for YouTube (a distribution's, from source) is said once, as soon as it says its version: the
  // other sites and direct links play with it, YouTube does not.
  void ytdlp.installedVersion().then((version) => {
    const old = version === null ? null : tooOldForYouTube(version);
    if (old) log.warn(old);
  });
  // A program that is not there at all is said at the start too: nothing can be added or played without them, and the
  // start was silent about it.
  for (const asked of [ytdlp.version(), ffmpeg.about()])
    void asked.catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (programMissing(message)) log.warn(plainReason(message));
    });
  const media = new Media({
    cache,
    ytdlp,
    ffmpeg,
    tracks: store.tracks,
    log: log.child('media'),
    timeoutMs: config.media.fetchTimeoutMs,
    // How fetches go tells whether YouTube refuses this jukecord (its check for bots).
    watch: alerts,
    metrics: registry,
    // A track a playlist file described is looked up for real as it is got ready (the actions, made below, do it
    // when it plays, long after they exist).
    realize: (track, signal) => actions.realize(track, signal),
  });
  const players = new Players({
    queue,
    media,
    history: store.history,
    state: store.playerState,
    bus,
    clock: systemClock,
    log: log.child('player'),
    lanes,
    fetchTimeoutMs: config.media.fetchTimeoutMs,
    // A track taken out of a looping queue is told to its server's alerts channel too.
    onLeftLoop: (guildId, track, reason) => void alerts.raise(leftLoopAlert(guildId, track.title, track.id, reason)),
    // A track's end, or a failure, while the database does not answer: the player holds, and goes on once it answers.
    outage,
    // A player of a process that may no longer act changes and writes nothing (see the fence above).
    fence,
  });
  // The servers' players by state and their queues' lengths.
  playerMetrics(registry, { players, queue });
  const prefetcher = new Prefetcher({
    bus,
    players,
    queue,
    media,
    cache,
    clock: systemClock,
    log: log.child('prefetch'),
    count: config.media.prefetch,
  });
  // The search is made after the resolver, whose lookup slots it shares; the resolver asks it for picked results.
  let search: Search | null = null;
  // One check of addresses for everything that adds a track (a typed address, a playlist's entries, autoplay's picks).
  const checkAddress = config.media.allowPrivate ? null : publicAddressesOnly(undefined, undefined, proxies);
  const resolver = new Resolver({
    ytdlp,
    tracks: store.tracks,
    log: log.child('lookup'),
    ...(checkAddress ? { checkAddress } : {}),
    watch: alerts,
    // What YouTube says a recording is, kept for finding its lyrics.
    music: store.music,
    recent: async (source) => (await search?.recent(source)) ?? null,
  });
  search = new Search({ ytdlp, slots: resolver, log: log.child('search'), cache: sharedCache });
  // jukecord's own requests (Deezer, Spotify, Apple Music, a file attached in Discord): public addresses only, through
  // the environment's proxy.
  const fetchOut = publicFetch({ allowPrivate: config.media.allowPrivate, proxy: proxies });
  // Lookups that come in lists (an imported playlist, a link's tracks), three at a time across every list.
  const batch = new BatchLookups();
  const links = new Links({
    fetch: fetchOut,
    ytdlp,
    tracks: store.tracks,
    batch,
    log: log.child('links'),
    services: config.links.services,
    spotify: config.links.spotify,
    cache: sharedCache,
  });
  // A track when a queue runs out, for the servers that turn autoplay on.
  const autoplay = new Autoplay({
    bus,
    players,
    queue,
    store,
    lanes,
    slots: resolver,
    ytdlp,
    ...(checkAddress ? { checkAddress } : {}),
    clock: systemClock,
    log: log.child('autoplay'),
    trackMaxMs: config.media.trackMaxMs,
  });
  // The tracks' covers, fetched once into the cache by the same address rule as yt-dlp's (src/media/covers.ts).
  const covers = new Covers({
    cache,
    log: log.child('covers'),
    allowPrivate: config.media.allowPrivate,
    proxy: proxies,
  });
  // Lyrics from LRCLIB, unless turned off: its requests go through the same address guard as yt-dlp's, and say what
  // asks (LRCLIB wants a client's name, version and home). Made either way (it asks nothing until a track's lyrics are
  // asked for), so turning them on in the settings has them at once.
  const lyricsSource = new Lyrics({
    lyrics: store.lyrics,
    music: store.music,
    lookup: new LrclibClient({
      get: outbound({ proxy: egress?.url ?? null, upstream: proxies }),
      userAgent: `jukecord/${VERSION} (https://github.com/kanggu12/jukecord)`,
    }),
    log: log.child('lyrics'),
  });
  const lyrics = config.lyrics ? lyricsSource : null;
  // Who listens in each server, for the votes to skip: the people in the bot's voice channel and the people listening
  // in browsers, filled in once the bot and the web server below are made.
  const audience = {
    voice: (_guildId: string): readonly string[] => [],
    browsers: (_guildId: string): readonly string[] => [],
  };
  const votes = new SkipVotes({
    players,
    bus,
    clock: systemClock,
    log: log.child('votes'),
    lanes,
    // Asked when a vote is cast or counted again, long after the actions below exist.
    applies: (guildId) => actions.voteSkipApplies(guildId),
    listening: (guildId) => new Set([...audience.voice(guildId), ...audience.browsers(guildId)]),
    outage,
  });
  const actions = new Actions({
    store,
    queue,
    players,
    lanes,
    resolver,
    log: log.child('actions'),
    startedAt: Date.now(),
    queueMax: config.queueMax,
    trackMaxMs: config.media.trackMaxMs,
    lyrics,
    votes,
    bus,
    search,
    autoplay,
    ...(checkAddress ? { checkAddress } : {}),
    batch,
    links,
  });

  const restored = await players.restoreAll(store.tracks, store.playerState);
  if (restored > 0) log.info('restored what was playing before the restart, paused', { servers: restored });
  prefetcher.start();
  // After the restore: a restored player's queue is looked at when it plays on, not all at once at the start.
  autoplay.start();

  // The bot is made before the web server (whose logins ask it about members) and started after it, so the panel
  // answers while Discord connects.
  const bot = config.discord.token
    ? new Bot({
        token: config.discord.token,
        actions,
        players,
        bus,
        ffmpeg,
        settings: store.settings,
        discord: store.discord,
        users: store.users,
        voiceIdleMs: config.voice.idleMs,
        log: log.child('discord'),
        panelUrl: config.publicUrl,
        voiceChannels: store.voiceChannels,
        // Files attached to /playlist import, from Discord's public addresses (the address rule as yt-dlp's).
        fetch: fetchOut,
        outage,
      })
    : null;
  const directory = (): Directory | null => bot;
  if (bot) actions.setVoice(bot.voice, () => bot.ready(), bot);
  // Discord's gateway and the voice connections; without a bot, only that it is not connected.
  discordMetrics(registry, {
    connected: () => bot?.ready() ?? false,
    gateway: () => bot?.gateway() ?? null,
    guilds: () => bot?.guilds().length ?? 0,
    voice: () => bot?.voice.states() ?? new Map(),
  });
  // Whether jukecord can serve, part by part (/readyz and the metrics): the parts it cannot serve without (a core's
  // bus by its own ping), and the ones it reports without depending on them (Discord, when there is a bot, and the
  // media programs).
  const health = new Health({
    parts: [
      databasePart(store),
      transport ? transportPart(transport) : busPart('in-process'),
      cachePart(sharedCache),
      ...(bot ? [discordPart(() => bot.gateway())] : []),
      toolPart('ffmpeg', tools, () => ffmpeg.about()),
      toolPart('yt-dlp', tools, () => ytdlp.version()),
    ],
    discord: () => bot?.ready() ?? false,
    metrics: registry,
  });
  // What runs: the version, this process's role (all of it, or a split jukecord's core) and its backends.
  describeService(registry, {
    version: VERSION,
    role: config.role,
    database: store.sql.dialect,
    bus: transport?.kind ?? 'in-process',
    cache: sharedCache.kind,
  });
  // The bot posts the alerts (it waits for Discord after a start); browser-only, the log alone says them.
  alertSink = bot;
  // The watchdog's restart, read at the start: raised now that the bot is there to post it (raised before, it found no
  // one to post it and was dropped).
  if (lastRun) void alerts.raise(restartedAlert(lastRun.stillMs));
  // A disk that runs low is said once (and again once it had room again).
  alerts.watchDisk(config.dataDir);
  if (bot) audience.voice = (guildId) => bot.voice.people(guildId);

  // Logins. Without a public address the panel is reached on this machine, which is also where Discord sends people
  // back to after logging in.
  // Without a public address: this machine, on the port the browser here uses (compose maps its own; see config).
  const publicUrl = config.publicUrl ?? `http://localhost:${config.publishedPort}`;
  const access = new Access({ settings: store.settings, directory });
  const { clientId, clientSecret } = config.discord;
  // The daily backups' schedule, made below; the self-check asks it for its last failure.
  let schedule: BackupSchedule | null = null;
  const makeSchedule = (at: NonNullable<Config['backups']['at']>, keep: number) =>
    new BackupSchedule({
      store,
      dir: path.join(config.dataDir, 'backups'),
      keep,
      at,
      clock: systemClock,
      log: log.child('backups'),
      alerts,
    });
  // The self-check, of this process's parts; `discordLogin` is whether the panel lets people log in with Discord. It
  // shows the settings in effect: the start's, with every change that applied at once since (a level or a limit set
  // from the page, the command or the API), as the settings service holds them, not the start's alone.
  const doctor = (discordLogin: boolean) =>
    runDoctor({
      config: hostSettings.config,
      store,
      cache,
      ytdlp,
      ffmpeg,
      discordReady: () => bot?.ready() ?? false,
      directory,
      discordLogin,
      // Asked when doctor runs, long after the schedule below is made.
      backupFailure: () => schedule?.lastFailure() ?? null,
      // yt-dlp's newest release, asked of GitHub through jukecord's own requests (the proxy, when there is one).
      latestYtDlp: () => latestYtDlpRelease(fetchOut),
      // The proxy the environment names, tried with a short limit.
      proxies,
    });
  // Listening on every address with no public address, and not in a container: the panel's addresses on this machine's
  // networks, which the start's line and each login link name besides localhost (another machine cannot open that).
  const network = networkUrls({ ...config, supervisor: supervisorOf(config.supervisor, env) });
  // One process: the panel, the API and the live updates here. A core: what its edges need of it instead.
  let web: WebServer | null = null;
  let services: CoreServices | null = null;
  // The host's settings while jukecord runs (src/settings): seen and changed from the panel, the API and the CLI (an
  // edge's are commands to this core). A change that applies at once is handed to its part here (each part is made by
  // now, or is read when the change comes: the web side, the bot, the rest and the backups), and in a split told to
  // every edge over the bus; the rest waits for a restart, which the page offers.
  const parts: LiveParts = {
    log: logParts(log, consoleSink, fileSink),
    limits: actions,
    autoplay,
    // Turned on: the source made above; off: none, and nothing more is asked of LRCLIB.
    lyrics: { setLyrics: (on) => actions.setLyrics(on ? lyricsSource : null) },
    rest: { setAfter: (ms) => rest.setAfter(ms) },
    cache,
    prefetch: prefetcher,
    links,
    backups: {
      setSchedule: (at, keep) => {
        // Off: the schedule stops (kept for its last failure); on: started again at the new time, or made.
        if (at === null) schedule?.stop();
        else if (schedule) {
          schedule.retime(at, keep);
          schedule.start();
        } else {
          schedule = makeSchedule(at, keep);
          schedule.start();
        }
      },
    },
    metrics: { setToken: (token) => (web ? web.setMetricsToken(token) : services?.setMetricsToken(token)) },
    live: () => web?.hub ?? null,
    voice: () => bot?.voice ?? null,
  };
  const hostSettings = new HostSettings({
    env,
    cwd,
    store,
    file: new SettingsFile(config.dataDir),
    rules,
    started: config,
    supervisor: supervisorOf(config.supervisor, env),
    refused,
    log: log.child('settings'),
    role: config.role,
    // Restarting is stopping as on SIGTERM, with the code that has jukecord's supervisor start it again (a database
    // move's switch adds its last copy, made once nothing writes any more); a core tells its edges to restart too.
    restart: (options) => {
      if (transport) void announceRestart(transport, names);
      stop('restart', options?.code ?? RESTART_EXIT_CODE, options);
    },
    // Moving to another database: tried, copied from a connection of its own, switched at a restart.
    move: new DatabaseMove({ dataDir: config.dataDir, current: config.database.address, pool: config.database.pool }),
    apply: (names, next) => applyLive(names, next, parts),
    // A core tells every edge too, over the bus; each takes the change in from the database.
    ...(transport ? { announce: announceOnBus(transport, names, () => hostSettings) } : {}),
    // The services of a split, for the page's Services section: the core's own facts and the edges' reports.
    ...(beat ? { services: async () => (await services?.list()) ?? [] } : {}),
  });
  // Aborted when a core stops: a copy for an edge's browsers stops with it.
  const stopped = new AbortController();
  if (beat && transport) {
    const files = new MediaFiles({
      players,
      queue,
      store,
      cache,
      copy: (track, kind, signal) => media.copy(track, kind, signal),
      covers,
      searched: (context, address) => actions.searched(context, address),
      // Covers fetched for the edges' browsers, counted where the edges count every other rate (the shared cache).
      coverRate: new Limit(sharedCache, 'covers', COVERS, log.child('web')),
      // Audio for the edges' browsers waits while the core is behind (the one watch of the event loop, above).
      behind: () => loop.behind,
      stopping: stopped.signal,
    });
    const secret = config.internal.secret ?? '';
    // What the heartbeats tell the edges from now on (the first goes out once the services below answer).
    facts = () => ({
      discordMode: bot !== null,
      discordReady: bot?.ready() ?? false,
      self: bot?.self() ?? null,
      behind: loop.behind,
    });
    services = await startCoreServices({
      transport,
      names,
      beat,
      bus,
      actions,
      access,
      cache,
      files,
      // How many stay and how many log files there are, as the settings say now (both apply at once).
      backup: () => makeBackup(store, path.join(config.dataDir, 'backups'), hostSettings.config.backups.keep),
      logs: (query) => readLogs(path.join(config.dataDir, 'logs'), query, hostSettings.config.log.files),
      settings: hostSettings,
      doctor,
      // Connections an edge turned away at a cap are jukecord's trouble, told to the alerts channels.
      turnedAway: (away) => void alerts.raise(turnedAwayAlert(away)),
      health,
      behind: () => loop.behind,
      host: config.host,
      port: config.port,
      internal: { port: config.internal.port, secret },
      registry,
      metricsToken: config.metrics.token,
      instance,
      // A command heard once this core may no longer act is neither run nor answered.
      fence,
      log: log.child('core'),
    });
  } else {
    // Logging in through the host's identity provider (OIDC), when it is set up: the provider sends people back to the
    // public address, and after logging out there to the login page.
    const oidcSettings = config.auth.oidc;
    const oidc = oidcSettings
      ? new OidcLogin({
          settings: oidcSettings,
          redirectUri: `${publicUrl}/auth/sso/callback`,
          afterLogout: `${publicUrl}/login`,
          cache: sharedCache,
          log: log.child('sso'),
        })
      : null;
    // Logging in with an account of the host's directory (LDAP, Active Directory), when it is set up.
    const ldap = config.auth.ldap ? new LdapLogin({ settings: config.auth.ldap, log: log.child('directory') }) : null;
    const auth = new Auth({
      store,
      hostToken: ensureHostToken(config.dataDir),
      secureCookies: publicUrl.startsWith('https://'),
      oauth: clientId && clientSecret ? { clientId, clientSecret, redirectUri: `${publicUrl}/auth/callback` } : null,
      // The login links not used yet and the failed logins: on the shared cache (this process's memory by default).
      cache: sharedCache,
      oidc,
      ldap,
      log: log.child('auth'),
      // Every login counted by its way in and how it went (jukecord_logins_total).
      metrics: registry,
    });
    web = await createWebServer({
      host: config.host,
      port: config.port,
      publicUrl,
      trustProxy: config.trustProxy,
      panelDir: PANEL_DIR,
      bus,
      players,
      queue,
      cache,
      copy: (track, kind, signal) => media.copy(track, kind, signal),
      covers,
      log: log.child('web'),
      // Open panels at once (JUKECORD_LIVE_MAX); the caps per login and per address stay at their defaults.
      live: { total: config.liveMax },
      // Behind when the event loop is (the one watch above), so the web server keeps no watch of its own.
      behind: () => loop.behind,
      sharedCache,
      metrics: registry,
      metricsToken: config.metrics.token,
      health,
      // Connections turned away at a cap are jukecord's trouble, told to the alerts channels.
      turnedAway: (away) => void alerts.raise(turnedAwayAlert(away)),
      // A message of the live updates that could not be read from the database is sent once it answers.
      outage,
      deps: {
        actions,
        access,
        auth,
        store,
        presenter: new Presenter(store.users),
        directory,
        publicUrl,
        elsewhere: network,
        logDir: path.join(config.dataDir, 'logs'),
        // How many log files there are, as the settings say now (JUKECORD_LOG_FILES applies at once).
        get logFiles() {
          return hostSettings.config.log.files;
        },
        backupDir: path.join(config.dataDir, 'backups'),
        // How many backups stay, as the settings say now (JUKECORD_BACKUP_KEEP applies at once).
        get backupKeep() {
          return hostSettings.config.backups.keep;
        },
        settings: hostSettings,
        loginSettings: config.auth,
        // The login settings' tests read the settings as they are now, under the values a test brings.
        loginChecks: new LoginChecks({
          env: () => hostSettings.environment(),
          cwd,
          redirectUri: `${publicUrl}/auth/sso/callback`,
          afterLogout: `${publicUrl}/login`,
          log: log.child('auth-test'),
        }),
        discordMode: bot !== null,
        doctor: () => doctor(auth.discordLogin),
      },
    });
  }
  // Who listens in browsers: this process's live updates, or the edges' reports added up by the core.
  const hub = web?.hub ?? null;
  const listenersIn = (guildId: string): number =>
    hub ? hub.listeners(guildId).count : (services?.audience.count(guildId) ?? 0);
  // A playing server that nobody hears anywhere (the bot not in its voice channel, no browser playing along) pauses
  // after a while, instead of fetching and counting plays for nobody (JUKECORD_REST_AFTER).
  const rest = new Rest({
    bus,
    players,
    lanes,
    inVoice: (guildId) => (bot ? bot.voice.channel(guildId) !== null : false),
    listeners: listenersIn,
    clock: systemClock,
    afterMs: config.restAfterMs,
    log: log.child('rest'),
    outage,
  });
  rest.start();
  // A Mac does not go to sleep over playing music (nothing to do on other systems).
  const awake = new Awake({ bus, log: log.child('awake') });
  awake.start();

  // A backup every day at the host's time of day (JUKECORD_BACKUP_AT), when one is set. Kept (stopped) when the
  // settings turn it off, so its last failure is still said and a backup under way is still waited for at the stop.
  schedule = config.backups.at ? makeSchedule(config.backups.at, config.backups.keep) : null;
  schedule?.start();

  // A revoked listening link ends its guests' live connections at once, whichever way it was revoked (on every edge).
  actions.setEndGuests((linkId) => (hub ? hub.endGuests(linkId) : services?.endGuests(linkId)));
  audience.browsers = (guildId) => (hub ? hub.listeningPeople(guildId) : (services?.audience.people(guildId) ?? []));
  // Stopping: halt the players, save where every server is, leave voice, close the database, in that order. Set up
  // before the panel and Discord start, so a stop during a slow Discord login still saves the positions.
  let stopping = false;
  // `code` is what the process exits with once stopped: 0, or a restart's (for what runs jukecord to start it again).
  // `last` runs once every part that writes has stopped, before the database closes (a database move's last copy).
  // `handOver` is a stop because another jukecord may act now (a core whose lease went unrenewed): nothing more is
  // written, the positions included, since the other one's are the ones that count.
  const stop = (
    signal: string,
    code = 0,
    after: { readonly last?: () => Promise<void>; readonly withinMs?: number; readonly handOver?: boolean } = {},
  ): void => {
    if (stopping) return;
    stopping = true;
    // Before anything else, and before any wait: a core takes no more commands (one stepping down may hear commands
    // another core runs too), and one that hands over writes nothing more from anywhere.
    void services?.stopCommands().catch(() => {});
    if (after.handOver) fence.close();
    log.info(code === RESTART_EXIT_CODE ? 'restarting' : 'stopping', { signal });
    // Ten seconds to stop cleanly (more for a last copy); a stuck network call must not keep a container from
    // restarting.
    const withinMs = after.withinMs ?? 10_000;
    setTimeout(() => {
      log.error(`stopping took longer than ${Math.round(withinMs / 1000)} s; exiting anyway`);
      process.exit(1);
    }, withinMs).unref();
    // Every player stops where it is, first: its clock, its timers, the fetch of a track getting ready. Nothing moves
    // on from here (a track ending, a fetch answering, a seek waiting), so the save below is the last write of the
    // players, a database move's last copy sees everything they wrote, and no track ends on a database closed under it.
    players.halt();
    // What would change the players or the queues by itself stops with them: autoplay's picks, the rest of an unheard
    // server (leaving voice below is jukecord stopping, not nobody listening), the tracks fetched ahead.
    autoplay.stop();
    rest.stop();
    awake.stop();
    prefetcher.stop();
    // Every program still running ends now with its whole process group (a track's download, a lookup, a search), and
    // any started from here on at once: each runs in a group of its own, which this process's end does not reach. The
    // exit below waits for them, so none goes on writing into the cache of a jukecord that is gone.
    const programs = endPrograms();
    // Covers being fetched stop with jukecord (each would end by its own time limit otherwise).
    covers.stop();
    // Nothing waits for the database to answer any more: what could not be saved is said, and stays unsaved.
    outage.stop();
    alerts.stop();
    schedule?.stop();
    // Where every server is, saved (each in its server's turn, after a change under way), unless another jukecord acts
    // now; a failure of that is jukecord's own trouble, thrown as before. Then the panels are told (they reconnect to
    // the next jukecord; a core's edges hear its goodbye and tell theirs), then Discord, then the database.
    void (after.handOver ? Promise.resolve() : players.checkpointAll()).then(
      () =>
        (web ? web.close() : (services?.stop() ?? Promise.resolve()))
          .catch(() => {})
          .then(() => {
            stopped.abort();
          })
          // A stop that hands over closes the voice connections without a word to Discord: the jukecord that acts now
          // shares the bot, and a word of leaving would pull it out of the channels it is in.
          .then(() => bot?.stop({ handOver: after.handOver === true }))
          .then(() => egress?.close())
          // A daily backup being written is let finish (within the ten seconds): cut off, it is no backup.
          .then(() => schedule?.idle())
          // The last of a database move, with nothing writing any more (its failure is its own to say).
          .then(() => after.last?.())
          .finally(() => {
            // Closed once no transaction holds it, with the shared cache, and once every program ended above has
            // exited. A core gives its lease back last, once it has left Discord and its database: a core waiting for
            // the lease never meets this one there. Then out.
            void Promise.allSettled([store.close(), sharedCache.close(), programs])
              .then(() => Promise.all([acting.release(), hold.release()]))
              .then(() => folderHold.release())
              .then(() => beat?.release())
              .catch(() => {})
              .then(() => transport?.close())
              .catch(() => {})
              .finally(() => process.exit(code));
          }),
      throwFromTimer,
    );
  };
  // Every time, not once: the same stop can come twice (a service manager signals every process of the service, and
  // a terminal's Ctrl+C reaches the program's launcher, which hands it on, as well as jukecord), and a second signal
  // with no listener left would end jukecord before it saved where every server was. stop() takes the first only, and
  // its own time limit ends a stop that hangs.
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
  // The programs' launcher gone without a word (killed): stopped as on SIGTERM.
  launcher.onGone(() => stop('the launcher is gone'));
  // This core can no longer be sure it holds the lease (another took it, or the bus was out of reach for as long as
  // the lease lasts): it stops without writing anything more, and its restart policy starts it again, to wait for the
  // lease.
  lostLease = () => stop('this core no longer holds its lease', 1, { handOver: true });
  // A hold on the database found taken while it was lost: another jukecord acts on it now (this one writes nothing more
  // and stops, as a core whose lease went), or a copy is filling it (this one restarts, which waits for the copy as a
  // start does, and writes nothing into what the copy writes).
  heldElsewhere = (by) =>
    by === 'acting'
      ? stop('another jukecord acts on the database', 1, { handOver: true })
      : stop('jukecord db copy took the database', RESTART_EXIT_CODE, { handOver: true });
  // A crash saves where every server is too, so a restart comes back there (best effort: the crash may be in that), and
  // ends the programs still running, as a stop does.
  crashCheckpoint = async () => {
    const programs = endPrograms();
    await players.checkpointAll();
    await programs;
  };

  if (web) {
    await web.listen();
    // Where it listens ("[::]:8795" for IPv6), the address of its links, and, listening on every address with no public
    // address, the ones other machines reach it at (a link to localhost opens on this machine only). These lines and
    // the two below whatever the log level: a host needs them to use jukecord at all.
    log.always('the panel and the API are up', {
      listen: hostAndPort(config.host, config.port),
      open: publicUrl,
      ...(network.length > 0 ? { network: network.join(' ') } : {}),
    });
    // How the host logs in, for the way jukecord runs: the first start's only way in, browser-only.
    log.always(loginLine({ supervisor: supervisorOf(config.supervisor, env) }));
    // In a cluster with no public address, where the links' localhost leads (the Ingress's address is not known here).
    const cluster =
      config.publicUrl === null
        ? clusterLinkNote({ supervisor: supervisorOf(config.supervisor, env), port: config.port, path: null })
        : null;
    if (cluster) log.always(cluster);
  }
  // A main thread that stops answering for half a minute ends the process, so the restart policy starts it again
  // (Docker restarts what exits, not what hangs).
  startWatchdog(30_000, watchdogMark);

  if (bot) {
    // The bot logs in once the panel is up; a login that fails (Discord out of reach, the token refused) is said in
    // Discord's terms and tried again, jukecord running browser-only meanwhile (discord/bot.ts): it never ends here.
    await bot.start();
  } else {
    log.info('no Discord token (JUKECORD_DISCORD_TOKEN): running browser-only');
  }
  return 0;
}

/**
 * An edge: the panel, the API, the live updates, logins and the browsers' audio, over the core (roles/edge.ts). It
 * opens the database (logins are its rows), the shared cache (the rates, the login links and failed logins, the SSO
 * logins under way) and the bus, and nothing of the music. Its numbers are this process's own: the web server's,
 * the bus's, the shared cache's and the runtime's (the music's are the core's).
 *
 * The host's settings are the core's to show and change (an edge carries those calls to it); an edge takes in each
 * change the core announces, from the database, and applies what is its own at once (its log, its cap of live
 * connections, its metrics token).
 */
async function runEdge(start: {
  readonly boot: Config;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly fileSettings: FileSettings;
  readonly rules: LayerRules;
  readonly log: RootLogger;
  readonly sinks: { readonly console: ConsoleSink; readonly file: FileSink };
  readonly registry: MetricsRegistry;
  readonly loop: EventLoop;
}): Promise<number> {
  const { boot, env, cwd, rules, log, registry, loop } = start;
  const name = serviceId('edge');
  const transport = await RedisTransport.open(boot.bus.url ?? '', { log: log.child('bus'), service: name });
  // The database every service shares, opened as one process opens it (see main), and held while this edge runs, as a
  // core holds it: `jukecord db copy` refuses to copy into it, and a copy under way is waited for before the schema is
  // brought up to date.
  let store: Store;
  let hold: DatabaseHold = { sure: () => true, release: async () => {} };
  // A copy that took the database while this edge's hold was lost (store/hold.ts): the edge restarts, which waits for
  // the copy as a start does (filled in once stopping is set up below; still starting, it ends at once).
  let copyTookIt = (): void => process.exit(1);
  try {
    store = await openStore(boot.database.address, {
      pool: boot.database.pool,
      log: log.child('database'),
      report: databaseReport(registry),
      beforeSchema: async () => {
        // A copy into the database may take long: a launcher gone meanwhile ends the wait, as in main.
        const waited = launcher.whileWaiting(() => {
          log.info('stopping', { signal: 'the launcher is gone' });
          process.exit(0);
        });
        hold = await holdDatabase(boot.database.address, log.child('database'), { taken: () => copyTookIt() });
        waited();
      },
    });
  } catch (error) {
    // Given back as the start ends here, for a copy waiting for it.
    await hold.release();
    // As in main: a refusal said in one line, as an unreachable database is.
    if (!(error instanceof ConnectionError) && !(error instanceof StoreError)) throw error;
    log.error(error instanceof StoreError ? 'jukecord cannot use its database' : 'jukecord cannot reach its database', {
      reason: error.message,
    });
    await transport.close();
    return 1;
  }
  // Every setting, with the values saved in the database (a split's settings.json ones come from the environment).
  const all = allSettings(
    env,
    cwd,
    { file: start.fileSettings, database: new Map((await store.hostSettings.all()).map((row) => [row.name, row])) },
    rules,
  );
  if (!all.config) {
    await Promise.allSettled([store.close(), transport.close()]);
    return refuseSettings(all.problems);
  }
  const config: Config = all.config;
  sayRefused(log, all.refused);
  takeLog(log, start.sinks, config);
  // The shared cache, on the bus's server unless JUKECORD_CACHE_URL says otherwise: what the edges count and keep
  // together, so a login link made on one edge works on another and a login through SSO started on one ends on another.
  const sharedCache = await openCache({
    url: config.cacheUrl,
    prefix: config.bus.prefix,
    log: log.child('cache'),
    service: name,
    report: sharedCacheReport(registry),
  });
  // This edge's own bus: the core's events are announced on it, and its live updates hear them there.
  const bus = new Bus((event, guildId, error) => log.error('a listener failed', { event, guild: guildId, error }));
  const publicUrl = config.publicUrl ?? `http://localhost:${config.publishedPort}`;
  const { clientId, clientSecret } = config.discord;
  // Logging in through the host's identity provider and directory happens where the browser is: here. The provider
  // sends people back to the public address, which may be any edge.
  const oidcSettings = config.auth.oidc;
  const oidc = oidcSettings
    ? new OidcLogin({
        settings: oidcSettings,
        redirectUri: `${publicUrl}/auth/sso/callback`,
        afterLogout: `${publicUrl}/login`,
        cache: sharedCache,
        log: log.child('sso'),
      })
    : null;
  const ldap = config.auth.ldap ? new LdapLogin({ settings: config.auth.ldap, log: log.child('directory') }) : null;
  // Logins are this edge's: sessions, tokens and listening links are rows every edge reads, and the login links and
  // failed logins are on the shared cache. The host token is this edge's own (its data folder), for the jukecord
  // command run beside it.
  const auth = new Auth({
    store,
    hostToken: ensureHostToken(config.dataDir),
    secureCookies: publicUrl.startsWith('https://'),
    oauth: clientId && clientSecret ? { clientId, clientSecret, redirectUri: `${publicUrl}/auth/callback` } : null,
    cache: sharedCache,
    oidc,
    ldap,
    log: log.child('auth'),
    // Every login counted by its way in and how it went (jukecord_logins_total).
    metrics: registry,
  });
  // The settings as this edge holds them: what it started with, with the changes that apply at once taken in (its log,
  // its cap of live connections, its metrics token: per process, each edge its own). It serves nothing: the page's
  // calls go to the core (remoteSettings, below).
  let edge: Awaited<ReturnType<typeof startEdge>> | null = null;
  const own = new HostSettings({
    env,
    cwd,
    store,
    file: new SettingsFile(config.dataDir),
    rules,
    started: config,
    supervisor: supervisorOf(config.supervisor, env),
    refused: all.refused,
    log: log.child('settings'),
    role: 'edge',
    apply: (names, next) =>
      applyLive(
        // An edge has none of the music's parts: only what is its own applies here.
        names.filter((setting) => EDGE_LIVE.has(setting)),
        next,
        edgeParts(log, start.sinks, () => edge?.web ?? null),
      ),
  });
  const takingIn = await takeInFromBus(transport, busNames(config.bus.prefix), own, log.child('settings'));
  edge = await startEdge({
    name,
    transport,
    names: busNames(config.bus.prefix),
    bus,
    store,
    auth,
    presenter: new Presenter(store.users),
    sharedCache,
    registry,
    coreUrl: config.internal.coreUrl ?? '',
    secret: config.internal.secret ?? '',
    fetchTimeoutMs: config.media.fetchTimeoutMs,
    // This edge's settings in effect, for doctor: its own, with the changes it took in.
    config: () => own.config,
    web: {
      host: config.host,
      port: config.port,
      publicUrl,
      trustProxy: config.trustProxy,
      panelDir: PANEL_DIR,
      // Open panels at once on this edge (JUKECORD_LIVE_MAX counts per edge).
      live: { total: config.liveMax },
      logDir: path.join(config.dataDir, 'logs'),
      logFiles: config.log.files,
      backupDir: path.join(config.dataDir, 'backups'),
      backupKeep: config.backups.keep,
      // Behind when this edge's event loop is (the one watch, in main).
      behind: () => loop.behind,
      metricsToken: config.metrics.token,
      loginSettings: config.auth,
      // The login settings' tests run here, where logging in happens, with the settings as they are now.
      loginChecks: new LoginChecks({
        env: () => own.environment(),
        cwd,
        redirectUri: `${publicUrl}/auth/sso/callback`,
        afterLogout: `${publicUrl}/login`,
        log: log.child('auth-test'),
      }),
      // The host's settings: the core's, over the bus, with this edge's own values where it reads them from its own
      // environment (the port, the data folder, the core's address ...), which the core cannot know.
      settings: (client) => edgeSettings(remoteSettings(client), own, name),
    },
    log,
  });
  // What runs: the version, an edge, and its backends.
  describeService(registry, {
    version: VERSION,
    role: 'edge',
    database: store.sql.dialect,
    bus: transport.kind,
    cache: sharedCache.kind,
  });
  let stopping = false;
  // `code` is what the edge exits with: 0, or a restart's when the core told every service to restart.
  const stop = (signal: string, code = 0): void => {
    if (stopping) return;
    stopping = true;
    log.info(code === RESTART_EXIT_CODE ? 'restarting' : 'stopping', { signal });
    // Ten seconds to stop cleanly, as one process has.
    setTimeout(() => {
      log.error('stopping took longer than 10 s; exiting anyway');
      process.exit(1);
    }, 10_000).unref();
    // The panels first (they reconnect to another edge), then the bus, then the database and the shared cache.
    const running = edge;
    void (running ? running.web.close() : Promise.resolve())
      .catch(() => {})
      .then(() => takingIn.stop())
      .then(() => running?.stop())
      .finally(() => {
        void Promise.allSettled([transport.close(), store.close(), sharedCache.close(), hold.release()]).finally(() => {
          folderHold.release();
          process.exit(code);
        });
      });
  };
  copyTookIt = () => stop('jukecord db copy took the database', RESTART_EXIT_CODE);
  // The core asked every service to restart (the page's Restart): this edge too, a moment apart from the others, so
  // the front always has an edge to send browsers to.
  takingIn.onRestart(() => {
    const spreadMs = 1000 + Math.floor(Math.random() * 9000);
    log.info('restarting with the core, in a moment', { inSeconds: Math.round(spreadMs / 1000) });
    setTimeout(() => stop('restart', RESTART_EXIT_CODE), spreadMs).unref();
  });
  // Every time, not once, as one process (a second signal of the same stop must not cut the edge's short).
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
  launcher.onGone(() => stop('the launcher is gone'));
  await edge.web.listen();
  // Whatever the log level, as one process says them: a host needs them to use jukecord at all.
  log.always('the panel and the API are up (an edge)', {
    listen: hostAndPort(config.host, config.port),
    open: publicUrl,
    core: config.internal.coreUrl,
  });
  // How the host logs in through this edge, for the way it runs.
  log.always(loginLine({ supervisor: supervisorOf(config.supervisor, env), edge: true }));
  // A main thread that stops answering for half a minute ends this edge too, so its restart policy starts it again.
  startWatchdog(30_000, path.join(config.dataDir, 'watchdog.json'));
  return 0;
}

// The settings an edge applies at once on its own: its log, its cap of live connections and its metrics token (the
// others that apply at once are the music's, the core's).
const EDGE_LIVE = new Set([
  'JUKECORD_LOG_LEVEL',
  'JUKECORD_LOG_FORMAT',
  'JUKECORD_LOG_MAX',
  'JUKECORD_LOG_FILES',
  'JUKECORD_LIVE_MAX',
  'JUKECORD_METRICS_TOKEN',
]);

// What an edge's settings change in it: the log, and the web server's cap and metrics token (the rest is the core's).
function edgeParts(
  log: RootLogger,
  sinks: { readonly console: ConsoleSink; readonly file: FileSink },
  web: () => WebServer | null,
): LiveParts {
  const none = { setLimits: () => {} };
  return {
    log: logParts(log, sinks.console, sinks.file),
    limits: none,
    autoplay: { setTrackMax: () => {} },
    lyrics: { setLyrics: () => {} },
    rest: { setAfter: () => {} },
    cache: { setMaxBytes: () => {} },
    prefetch: { setCount: () => {} },
    links: { setServices: () => {}, setSpotify: () => {} },
    backups: { setSchedule: () => {} },
    metrics: { setToken: (token) => web()?.setMetricsToken(token) },
    live: () => web()?.hub ?? null,
    voice: () => null,
  };
}

// The log's parts the settings change: its level (every child's), the console's lines and the file's rotation.
function logParts(log: RootLogger, console: ConsoleSink, file: FileSink): LiveParts['log'] {
  return {
    setLevel: (level) => log.setLevel(level),
    setFormat: (format) => console.setFormat(format),
    setLimits: (limits) => file.setLimits(limits),
  };
}

// The log as the settings have it once every one is read (the first lines used the environment's and settings.json's).
function takeLog(
  log: RootLogger,
  sinks: { readonly console: ConsoleSink; readonly file: FileSink },
  config: Config,
): void {
  log.setLevel(config.log.level);
  sinks.console.setFormat(config.log.format);
  sinks.file.setLimits(config.log);
}

// Drops the database's rows of settings it never holds (where a saved secret goes, the programs and files jukecord
// runs or reads: settings.json's, which only the host's own process writes), written there by something else (a copy
// of another jukecord's data, a holder of the database's password): never read (see storedIn), and gone, so the page
// does not list them. A database that will not drop them keeps them, unread.
async function dropMisplaced(store: Store, rows: readonly SavedSetting[], log: RootLogger): Promise<void> {
  const names = rows.filter((row) => findDefinition(row.name)?.guarded === true).map((row) => row.name);
  if (names.length === 0) return;
  try {
    await store.hostSettings.remove(names);
    log.warn('the database held settings it never keeps; they were dropped unread', { settings: names });
  } catch (error) {
    log.warn('the database holds settings it never keeps; they stay unread', { settings: names, error });
  }
}

// What a new database on a data folder jukecord ran on before is said with (see main), or null when the folder shows no
// earlier run: its daily backups (the newest named, with how to put it back), or a host token older than this start.
function usedBefore(dataDir: string, restore: (file: string) => string): string | null {
  const newest = listBackups(path.join(dataDir, 'backups'))[0];
  if (newest)
    return `the database is new, though this data folder was used before: if its data was lost, put back the newest backup, ${path.basename(newest.file)} (${restore(newest.file)})`;
  try {
    // Made by an earlier start: this one makes it after the database is open.
    if (fs.statSync(path.join(dataDir, 'host-token')).mtimeMs < performance.timeOrigin)
      return 'the database is new, though this data folder was used before (its host token is from an earlier start); it holds no backup to put back';
  } catch {
    // No token: a first start.
  }
  return null;
}

// Takes away the data folder a first start made, when the start is refused before it ran: its log, then the hold's
// file while still held (nobody else holds it then: the next to come makes it again), then the folder, if nothing else
// is in it. Whatever cannot be removed stays (Windows, say, keeps a file that is open).
function unmakeDataFolder(dir: string, hold: FolderHold): void {
  for (const made of [path.join(dir, 'logs'), path.join(dir, HOLD_FILE)]) {
    try {
      fs.rmSync(made, { recursive: true, force: true });
    } catch {
      // Left as it is.
    }
  }
  hold.release();
  try {
    fs.rmdirSync(dir);
  } catch {
    // Not empty (something else came into it), or not this user's to remove: left as it is.
  }
}

// Says each saved setting the rules refuse now: its default or the environment's value is in use (the page says so).
function sayRefused(log: RootLogger, refused: ReadonlyMap<string, { readonly why: string }>): void {
  for (const [name, entry] of refused) {
    log.warn('a saved setting is refused; its default or the environment’s value is in use', {
      setting: name,
      reason: entry.why,
    });
  }
}

main().then(
  (code) => {
    if (code !== 0) process.exit(code);
  },
  (error: unknown) => {
    // The commonest failures in a sentence with what to do (a port in use, a full disk, a folder this user may not
    // write); their trace too when the log is at debug. Anything else with its trace, which says where it came from.
    const said = startFailure(error, startContext);
    const trace = error instanceof Error ? (error.stack ?? error.message) : String(error);
    const debug = process.env.JUKECORD_LOG_LEVEL?.trim().toLowerCase() === 'debug';
    process.stderr.write(`jukecord could not start: ${said ?? trace}\n${said && debug ? `${trace}\n` : ''}`);
    process.exit(1);
  },
);
