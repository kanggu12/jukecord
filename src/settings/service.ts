/**
 * The host's settings while jukecord runs: what each is and where its value comes from, changing them (checked by the
 * same rules as at the start, all or nothing), putting them back to their defaults, and taking a change in, which
 * applies at once what can (the log's level, the limits, the lyrics ...) and marks the rest as waiting for a restart.
 *
 * The web layer calls this and nothing else, so a split jukecord can carry these calls from an edge to its core as it
 * carries the actions. A change is told to the services through one function (`announce`): in one process it takes
 * the change in here; a split jukecord points it at its bus, and every service takes it in from the database.
 *
 * Saved values live in two places (src/settings/layers.ts): settings.json for the bootstrap settings and the secrets,
 * the database for the rest. A change to both writes the database first (one transaction) and settings.json after; if
 * the file cannot be written, the database's part is put back, so a change is kept whole or not at all.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ActionError } from '../app/errors.ts';
import { readAuthorities, trustedInstead } from '../authorities.ts';
import type { Config, ConfigFiles, Supervisor } from '../config.ts';
import type { Logger } from '../log.ts';
import { commandWord, typedWord } from '../reach.ts';
import { ConnectionError, DATABASE_DOWN, DATABASE_RETRY_MS } from '../store/network.ts';
import { type CopiedOut, copiedOut, noteCopiedOut } from '../store/note.ts';
import { RevisionConflict, type SavedSetting, type SettingWrite, type Store } from '../store/store.ts';
import { Lock } from '../util/lock.ts';
import {
  authoritiesFile,
  type CertificateFacts,
  certificateFacts,
  checkAuthorities,
  forgetAuthorities,
  keepAuthorities,
  keptByThePage,
  trustedWith,
} from './authorities.ts';
import {
  findDefinition,
  GROUPS,
  type GroupDefinition,
  SETTINGS,
  type SettingDefinition,
  storedIn,
  type Words,
} from './definitions.ts';
import { type BotTest, type DiscordLoginTest, testBot, testDiscordLogin } from './discord.ts';
import type { SettingsFile } from './file.ts';
import {
  environmentVariable,
  type LayerRules,
  mergedEnvironment,
  type SavedLayers,
  savedOf,
  sourceOf,
  strays,
} from './layers.ts';
import {
  type DatabaseMove,
  type DatabaseTest,
  databaseAnswers,
  type MoveFailure,
  type MoveState,
  withPassword,
} from './move.ts';
import { problemsOf, readLayers, type SettingProblem, withoutNames } from './read.ts';
import { moveRefusal, restartRefusal } from './restart.ts';
import { type ServerTest, type ServerUse, testServer } from './servers.ts';
import { sameValue, shownValue } from './values.ts';

/** A change refused by the settings' rules: every problem it would bring, each with the settings it is about. */
// The secrets that are addresses: shown as where they are (their user and password left out).
const SHOWN = new Set(['JUKECORD_DATABASE_URL', 'JUKECORD_BUS_URL', 'JUKECORD_CACHE_URL']);

export type { SettingProblem } from './read.ts';
export { startingSettings } from './read.ts';

export class SettingsRefused extends ActionError {
  constructor(problems: readonly SettingProblem[]) {
    super('invalid', problems.map((problem) => problem.message).join('; '), { problems });
  }
}

/**
 * What a change of a setting the environment sets is told: where it is set (its own variable, or the variable that
 * sets it, a secret's _FILE), and what to do. It said "set by the environment (JUKECORD_LOG_LEVEL)", the name twice.
 * `edge`: the environment of the edge that answers, in a split.
 */
export function setInEnvironment(name: string, variable: string, edge = false): string {
  const by = variable === name ? '' : ` by ${variable}`;
  return edge
    ? `${name} is set${by} in this edge's environment; change it there, then start this edge again`
    : `${name} is set${by} in the environment jukecord starts with; change it there, then start jukecord again`;
}

/** Why a setting cannot be changed here: set by the environment, read from it alone in a split, or the data folder. */
export type LockReason = 'environment' | 'split' | 'start';

/** One setting as the page, the API and the CLI show it. */
export interface SettingState {
  readonly name: string;
  readonly group: string;
  readonly part: string | null;
  readonly kind: SettingDefinition['kind'];
  readonly label: Words;
  readonly help: Words;
  readonly default: string | null;
  readonly defaultNote: Words | null;
  readonly min: string | null;
  readonly max: string | null;
  readonly choices: readonly string[] | null;
  readonly separator: string | null;
  readonly off: string | null;
  readonly words: readonly string[] | null;
  readonly maxLength: number | null;
  readonly applies: 'now' | 'restart';
  readonly bootstrap: boolean;
  readonly secret: boolean;
  readonly roles: readonly string[];
  /** Its text as it reads after a restart (what the layers say now); null when unset, and always for a secret. */
  readonly value: string | null;
  /** Whether it has a value: for a secret, all that is ever said of it. */
  readonly set: boolean;
  /** What a secret may say of itself: the database's address without its user and password; null otherwise. */
  readonly shown: string | null;
  readonly source: 'environment' | 'saved' | 'default';
  /** The variable that sets it, when the environment does. */
  readonly variable: string | null;
  /** Whether it can be changed here, and why not when it cannot. */
  readonly editable: boolean;
  readonly locked: LockReason | null;
  /** Its saved revision (0: never saved), for a change to say what it read (see HostSettings.change). */
  readonly revision: number;
  /** Whether its value waits for a restart (it applies then, and differs from the one in use). */
  readonly pending: boolean;
  /** The value in use while one waits for a restart (never for a secret). */
  readonly running: string | null;
  /** A saved value of it that was refused when jukecord started, why (the default or the environment's is in use). */
  readonly refused: string | null;
  /**
   * A value saved under the environment's, which the environment hides and which applies again once it no longer sets
   * the setting (a reset takes it away); `value` null for a secret, which is never shown. Null when nothing is saved
   * under it, and for a setting the environment does not set.
   */
  readonly savedUnder: { readonly value: string | null } | null;
  /**
   * Whose value this is in a split jukecord: the answering edge's own ('edge': a setting the edges read from their own
   * environment, which the edge fills in, see edgeView), or the core's ('core': its environment, or the value every
   * service shares from the database, or the default); null in one process, which has one value of each.
   */
  readonly service: 'core' | 'edge' | null;
}

/** A service of a split jukecord, as the page's Services section lists it. */
export interface ServiceInfo {
  readonly role: 'core' | 'edge';
  /** Its run's name on the bus (a new one at every start). */
  readonly name: string;
  readonly version: string;
  /** When it started; null when it did not say. */
  readonly startedAt: number | null;
  /** Whether it is ready to serve (its readiness check), when it said. */
  readonly ready: boolean | null;
  /** When it was last heard of. */
  readonly seenAt: number;
}

/** How a restart ends: its exit code, what runs before the database closes, and how long it all may take. */
export interface RestartOptions {
  readonly code?: number;
  readonly last?: () => Promise<void>;
  readonly withinMs?: number;
}

/** Everything the settings page shows. */
export interface HostSettingsView {
  readonly groups: readonly GroupDefinition[];
  readonly settings: readonly SettingState[];
  readonly restart: {
    /** The settings whose change waits for a restart. */
    readonly pending: readonly string[];
    /** What starts jukecord again after a restart. */
    readonly supervisor: string;
    /** Why a restart cannot be asked for here, or null. */
    readonly refusal: string | null;
  };
  /** Which service answers (one process is `all`). */
  readonly role: 'all' | 'core' | 'edge';
  /** Saved names that are no setting kept where they are (a newer jukecord's, a hand edit); left unused. */
  readonly strays: readonly string[];
  /** The database move under way or done, and the last switch that did not finish (from the run before). */
  readonly move: { readonly state: MoveState | null; readonly lastFailure: MoveFailure | null };
  /** The services of a split jukecord (the core and each edge); none in one process. */
  readonly services: readonly ServiceInfo[];
  /** The host's certificate authorities: where they come from and what the file holds. */
  readonly authorities: AuthoritiesView;
  /** The edge that answered, by its run's name on the bus, whose own values the settings marked `edge` are; null in one process. */
  readonly edge: string | null;
  /**
   * Where Docker Compose publishes jukecord on its machine, as compose.yaml passes it in: the address (JUKECORD_BIND,
   * 127.0.0.1 unless the host opens it wider) and the port (JUKECORD_PUBLISHED_PORT). The page said where jukecord
   * listens inside its container (every network, port 8795), which no one outside it reaches. Null where nothing
   * publishes it (it listens where JUKECORD_HOST and JUKECORD_PORT say).
   */
  readonly published: { readonly address: string; readonly port: number } | null;
  /**
   * How a database move is done by hand where nothing starts jukecord again (see moveRefusal): the jukecord command as
   * its host types it where this jukecord runs, and the database in use as that command's `db copy` takes it (a
   * server's, which may hold a password, as the word `configured`). Null where a move can be done from the page.
   */
  readonly byHand?: { readonly command: string; readonly database: string } | null;
  /**
   * Where the data of the SQLite database in use was copied to be used, and when (store/note.ts): a start on the file
   * after its data went elsewhere (the new address dropped) went on without a word. Null when it was not.
   */
  readonly copiedTo?: CopiedOut | null;
  /**
   * The address the Discord login sends people back to, `<public address>/auth/callback`, as the settings read now (a
   * restart's): the application's OAuth2 redirects at Discord must list it, which the page shows while the login is set
   * up (the host learnt it only from the check once it had failed).
   */
  readonly discordRedirect: string;
  /** The address the identity provider sends people back to, `<public address>/auth/sso/callback`, for its client. */
  readonly ssoRedirect: string;
  /**
   * The bot's ID, as its token says it (a token's first part is the ID, which Discord shows to anyone): the page's link
   * that adds the bot to a server needs it, and a saved token never comes back. Null without a token written as one.
   */
  readonly discordBot: string | null;
}

/** The host's certificate authorities as the page, the API and the command show them. */
export interface AuthoritiesView {
  /** The file JUKECORD_CA_FILE names, as it reads after a restart (the environment's, the saved one); null for none. */
  readonly file: string | null;
  readonly source: 'environment' | 'saved' | 'default';
  /** The variable that sets it, when the environment does. */
  readonly variable: string | null;
  /** Why it cannot be changed here (set by the environment, a split's), or null. */
  readonly locked: LockReason | null;
  /** Whether the file is one the page keeps in the data folder (its Remove removes the file too). */
  readonly kept: boolean;
  /** What the file holds now, certificate by certificate. */
  readonly certificates: readonly CertificateFacts[];
  /** Why the file cannot be read now (moved, emptied), or null. */
  readonly problem: string | null;
  /** Whether they differ from the ones this process trusts (since its start): a restart applies them. */
  readonly pending: boolean;
  /** How many authorities this process trusts besides Node's own (read at its start). */
  readonly inUse: number;
  /** The setting's saved revision (0: never saved). */
  readonly revision: number;
}

/** One setting a change touched, as the change's summary shows it (a secret's values never). */
export interface ChangedSetting {
  readonly name: string;
  readonly from: string | null;
  readonly to: string | null;
  readonly applies: 'now' | 'restart';
}

/** A setting a reset of several names left out, as one that cannot be put back here by itself, and why. */
export interface RefusedSetting {
  readonly name: string;
  readonly message: string;
}

export interface HostSettingsOptions {
  /** The environment jukecord started with. */
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly files?: ConfigFiles;
  /** The database the runtime settings are saved in. */
  readonly store: Store;
  /** settings.json in the data folder. */
  readonly file: SettingsFile;
  readonly rules: LayerRules;
  /** The settings jukecord started with (what applies after a restart is compared with them). */
  readonly started: Config;
  /** What starts jukecord again after a restart. */
  readonly supervisor: Supervisor;
  /** Saved values refused at the start, by name, with their revision and why (see refusedAtStart). */
  readonly refused?: ReadonlyMap<string, { readonly revision: number; readonly why: string }>;
  /** Applies the settings that changed and apply at once, as the next Config has them. */
  readonly apply: (names: readonly string[], next: Config) => void;
  /**
   * Restarts jukecord (stops it as on SIGTERM and exits with `code`, for its supervisor to start it again), running
   * `last` once every part that writes has stopped and before the database closes, within `withinMs` in all; absent
   * where it cannot (tests).
   */
  readonly restart?: (options?: RestartOptions) => void;
  /** The database move (src/settings/move.ts); absent where none can be made (tests of the rest). */
  readonly move?: DatabaseMove;
  /** The services of a split jukecord, for the page's Services section (the core's settings service has them). */
  readonly services?: () => Promise<readonly ServiceInfo[]>;
  /** Tells every service that settings changed (in one process: this service's own take-in). */
  readonly announce?: (names: readonly string[]) => Promise<void>;
  readonly log: Pick<Logger, 'info' | 'warn' | 'error'>;
  readonly role?: 'all' | 'core' | 'edge';
  /** Discord's API for the Discord login's test (tests only: they never reach Discord). */
  readonly discord?: { readonly api?: string; readonly fetch?: typeof fetch };
  /** How long a page waits for the database before it is told the database does not answer (tests shorten it). */
  readonly answerMs?: number;
}

// The service's methods the web layer calls.
type PortMethod =
  | 'view'
  | 'change'
  | 'reset'
  | 'restartNow'
  | 'testDatabase'
  | 'testServer'
  | 'testDiscordLogin'
  | 'testBot'
  | 'authorities'
  | 'importAuthorities'
  | 'removeAuthorities'
  | 'startMove'
  | 'moveState'
  | 'cancelMove'
  | 'switchMove';

/**
 * What the web layer asks of the settings: the service itself in one process, the core's over the bus in a split's
 * edge (src/settings/bus.ts), each answer now or later.
 */
export type HostSettingsPort = {
  readonly [K in PortMethod]: (
    ...args: Parameters<HostSettings[K]>
  ) => Awaited<ReturnType<HostSettings[K]>> | Promise<Awaited<ReturnType<HostSettings[K]>>>;
};

export class HostSettings {
  private readonly options: HostSettingsOptions;
  // One change at a time in this process, and one take-in at a time: each applies in the order they were made.
  private readonly changing = new Lock();
  private readonly takingIn = new Lock();
  // What this process stops for, once one is asked: a restart, or a move's switch. The stop honours its first caller
  // only, so the other is refused instead of being dropped unsaid.
  private stopping: 'restart' | 'switch' | null = null;
  // The settings in use: the start's, with every change that applies at once taken in since.
  private current: Config;

  constructor(options: HostSettingsOptions) {
    this.options = options;
    this.current = options.started;
  }

  /** The settings in use now (the start's, with the changes that apply at once). */
  get config(): Config {
    return this.current;
  }

  /** What starts jukecord again after a restart. */
  get supervisor(): Supervisor {
    return this.options.supervisor;
  }

  /** The saved values: settings.json's, and the database's (which may not answer: a ConnectionError). */
  async layers(): Promise<SavedLayers> {
    const file = this.options.file.read();
    const rows = await this.options.store.hostSettings.all();
    return { file, database: new Map(rows.map((row) => [row.name, row])) };
  }

  // The layers without the saved values refused at the start, while they are the ones refused (a newer save of one is
  // read again).
  private usable(layers: SavedLayers): SavedLayers {
    const refused = this.options.refused;
    if (!refused || refused.size === 0) return layers;
    const out = new Set<string>();
    for (const [name, entry] of refused) {
      const setting = findDefinition(name);
      if (setting && (savedOf(setting, layers)?.revision ?? 0) === entry.revision) out.add(name);
    }
    return out.size === 0 ? layers : withoutNames(layers, out);
  }

  // The settings over some layers, as they would read after a restart.
  private read(layers: SavedLayers): { config: Config | null; problems: readonly string[] } {
    const { env, cwd, files, rules } = this.options;
    return readLayers(env, cwd, files, this.usable(layers), rules);
  }

  /**
   * The environment as the settings read now: the real one with the saved values under it (the login settings' tests
   * read it, so a test without values tries what would apply after a restart).
   */
  async environment(): Promise<NodeJS.ProcessEnv> {
    const { env, rules } = this.options;
    try {
      return mergedEnvironment(env, this.usable(await this.answered(this.layers())), rules);
    } catch (error) {
      if (error instanceof ConnectionError)
        throw new ActionError('unavailable', DATABASE_DOWN, { retryAfterMs: DATABASE_RETRY_MS });
      throw error;
    }
  }

  /** Every setting with its value, where it comes from, and its state. */
  async view(): Promise<HostSettingsView> {
    let layers: SavedLayers;
    try {
      layers = await this.answered(this.layers());
    } catch (error) {
      // The database not answering is said as such (503), not as jukecord's own failure.
      if (error instanceof ConnectionError)
        throw new ActionError('unavailable', DATABASE_DOWN, { retryAfterMs: DATABASE_RETRY_MS });
      throw error;
    }
    const services = (await this.options.services?.()) ?? [];
    const shown = this.viewOf(layers);
    // The SQLite database in use, when its data went to another one (a note beside it).
    const address = this.current.database.address;
    const copiedTo = address.kind === 'sqlite' ? copiedOut(address.file) : null;
    return {
      ...shown,
      services,
      authorities: this.authoritiesOf(shown),
      edge: null,
      published: this.published(),
      copiedTo,
    };
  }

  // Where Compose publishes this process (see HostSettingsView.published): Docker's supervisor, with the address
  // compose.yaml passes in; null anywhere else (a JUKECORD_BIND carried over in a .env moved from Compose is no
  // publishing of anything's).
  private published(): HostSettingsView['published'] {
    const address = this.options.env.JUKECORD_BIND?.trim();
    if (this.options.supervisor !== 'docker' || !address) return null;
    return { address, port: this.current.publishedPort };
  }

  /**
   * The core's view as an edge of a split shows it: each setting an edge reads from its own environment (in a split,
   * what settings.json would hold, and any the edge's environment sets) with this edge's own value, locked, in place
   * of the core's, which was what the page showed of the port, the data folder, the role and the core's address.
   * Marked `service: 'edge'`; the others `core`. This service is the edge's own settings (its environment, its start).
   */
  edgeView(view: HostSettingsView, edge: string): HostSettingsView {
    // Where this edge is published, by its own environment (the front's address and port in a split's Compose).
    return {
      ...view,
      settings: view.settings.map((setting) => this.edgeSetting(setting)),
      edge,
      published: this.published(),
    };
  }

  /** Whether this edge's own environment sets a setting (a change of it through this edge would change nothing here). */
  setsHere(name: string): string | null {
    const setting = findDefinition(name);
    return setting ? environmentVariable(setting, this.options.env) : null;
  }

  // One setting as this edge holds it, when it is one of the edge's own (see edgeView).
  private edgeSetting(setting: SettingState): SettingState {
    const own = findDefinition(setting.name);
    if (!own?.roles.includes('edge')) return { ...setting, service: 'core' };
    const { env, rules } = this.options;
    const variable = environmentVariable(own, env);
    // A value every service shares (saved in the database), which this edge's environment does not override.
    if (variable === null && !rules.environmentOnly(own)) return { ...setting, service: 'core' };
    const secret = own.secret === true;
    // The environment's text (not a file's, which is a secret's), or the default when it sets none.
    const text = variable === null ? own.default : variable === own.name ? (env[own.name]?.trim() ?? null) : null;
    return {
      ...setting,
      value: secret ? null : text,
      set: secret ? shownValue(this.current, own.name) !== null : text !== null && text !== '',
      shown: SHOWN.has(own.name) ? shownValue(this.current, own.name) : null,
      source: variable === null ? 'default' : 'environment',
      variable,
      editable: false,
      locked: variable === null ? 'split' : 'environment',
      pending: false,
      running: null,
      refused: null,
      // Its environment's alone: nothing of the database's is under it here.
      savedUnder: null,
      service: 'edge',
    };
  }

  // The authorities as the view's setting has them, with what the file holds now.
  private authoritiesOf(
    shown: Omit<HostSettingsView, 'services' | 'authorities' | 'edge' | 'published'>,
  ): AuthoritiesView {
    const setting = shown.settings.find((entry) => entry.name === CA_FILE);
    const dataDir = this.options.started.dataDir;
    const named = setting?.value ?? null;
    // The file as the start would read it (a path from the working folder), and what it holds now.
    const read = readAuthorities(named, this.options.cwd);
    const file = read.authorities?.file ?? (named === null ? null : path.resolve(this.options.cwd, named));
    return {
      file,
      source: setting?.source ?? 'default',
      variable: setting?.variable ?? null,
      locked: setting?.locked ?? null,
      kept: keptByThePage(dataDir, file),
      certificates: read.authorities ? certificateFacts(read.authorities.certificates) : [],
      problem: read.problem,
      pending: setting?.pending ?? false,
      inUse: this.options.started.ca?.certificates.length ?? 0,
      revision: setting?.revision ?? 0,
    };
  }

  // The view over layers already read (the services are added by view()).
  private viewOf(layers: SavedLayers): Omit<HostSettingsView, 'services' | 'authorities' | 'edge' | 'published'> {
    const { env, rules, started } = this.options;
    const usable = this.usable(layers);
    // As it would read after a restart; when that cannot be read (a saved value refused meanwhile), what runs.
    const next = this.read(layers).config ?? this.current;
    const settings = SETTINGS.filter((setting) => setting.panel !== false).map((setting): SettingState => {
      const source = sourceOf(setting, env, usable, rules);
      const variable = source.kind === 'environment' ? source.variable : null;
      const saved = savedOf(setting, layers);
      const locked: LockReason | null =
        setting.layer === 'environment'
          ? 'start'
          : variable !== null
            ? 'environment'
            : rules.environmentOnly(setting)
              ? 'split'
              : null;
      // The text as it reads: the environment's (not a file's, which is a secret's), the saved one, or the default.
      const text =
        source.kind === 'environment'
          ? variable === setting.name
            ? (env[setting.name]?.trim() ?? null)
            : null
          : source.kind === 'saved'
            ? (saved?.value ?? null)
            : setting.default;
      // A login that comes on, or goes off, brings its other settings with it, each at its default: nothing the host
      // changed ("8 changes wait" after four).
      const came = loginOff(started, setting.part) && source.kind === 'default';
      const went =
        loginOff(next, setting.part) &&
        source.kind === 'default' &&
        (shownValue(started, setting.name) ?? setting.default) === setting.default;
      const pending = setting.applies === 'restart' && !came && !went && !sameValue(started, next, setting.name);
      const secret = setting.secret === true;
      const refused = this.options.refused?.get(setting.name);
      return {
        name: setting.name,
        group: setting.group,
        part: setting.part ?? null,
        kind: setting.kind,
        label: setting.label,
        help: setting.help,
        default: setting.default,
        defaultNote: setting.defaultNote ?? null,
        min: setting.min ?? null,
        max: setting.max ?? null,
        choices: setting.choices ?? null,
        separator: setting.separator ?? null,
        off: setting.off ?? null,
        words: setting.words ?? null,
        maxLength: setting.maxLength ?? null,
        applies: setting.applies,
        bootstrap: setting.layer === 'bootstrap',
        secret,
        roles: setting.roles,
        value: secret ? null : text,
        set: secret ? shownValue(next, setting.name) !== null : text !== null && text !== '',
        // What an address that holds a password may say of itself (where it is, never who).
        shown: SHOWN.has(setting.name) ? shownValue(next, setting.name) : null,
        source: source.kind,
        variable,
        editable: locked === null,
        locked,
        revision: saved?.revision ?? 0,
        pending,
        running: pending && !secret ? shownValue(started, setting.name) : null,
        refused:
          refused && (saved?.revision ?? 0) === refused.revision && source.kind !== 'environment' ? refused.why : null,
        // Saved, and hidden by the environment's value (it came back unseen once the environment no longer set it).
        savedUnder:
          source.kind === 'environment' && saved?.value != null ? { value: secret ? null : saved.value } : null,
        // One process has one value of each; a split's core says its own (an edge puts in its own, see edgeView).
        service: this.options.role === 'core' ? 'core' : this.options.role === 'edge' ? 'edge' : null,
      };
    });
    const pending = settings.filter((setting) => setting.pending).map((setting) => setting.name);
    return {
      groups: GROUPS,
      settings,
      restart: {
        pending,
        supervisor: this.options.supervisor,
        refusal: restartRefusal(this.options.supervisor),
      },
      role: this.options.role ?? 'all',
      strays: strays(layers),
      move: { state: this.options.move?.current ?? null, lastFailure: this.options.move?.lastFailure() ?? null },
      byHand: this.byHand(),
      discordRedirect: discordRedirectOf(next),
      ssoRedirect: `${addressOf(next)}/auth/sso/callback`,
      discordBot: botIdOf(next.discord.token),
    };
  }

  // How a move is done by hand where the page cannot end one (nothing starts jukecord again): the command's word here
  // and the database in use as `db copy` takes it. The page said "jukecord db copy" alone, which fails as written
  // (copy takes the database to copy from) and is not the word a checkout's host types.
  private byHand(): { command: string; database: string } | null {
    if (moveRefusal(this.options.supervisor) === null) return null;
    const address = this.options.started.database.address;
    return {
      command: commandWord(this.options.env),
      // A file by its path; a server by the word for the one configured, as its address may hold a password the page
      // must not show. As it is typed: a folder's name may hold a space.
      database: address.kind === 'sqlite' ? typedWord(`sqlite:${address.file}`) : 'configured',
    };
  }

  /**
   * Changes settings: each name to its new text, or to null for its default. All or nothing: a change the settings'
   * rules refuse (as at the start, with the other settings as they are) changes nothing and says every problem; a
   * setting set by the environment cannot be changed here. With `revisions`, a setting changed meanwhile by someone
   * else (its revision is not the one given) is a conflict, and nothing is written.
   */
  async change(
    values: Readonly<Record<string, string | null>>,
    revisions?: Readonly<Record<string, number>>,
    steps: ChangeSteps = {},
  ): Promise<{ changed: ChangedSetting[]; view: HostSettingsView; refused?: RefusedSetting[] }> {
    // A reset of several names puts back the ones it may; the ones it may not are said in the answer (see leftOut).
    const { kept, refused } = this.leftOut(values);
    // The change runs to its end whatever the page does: under the lock, one change after another in the order they
    // came, then taken in by every service. A database that stops answering holds it (its statements wait for the
    // server); the page is not held with it.
    const work = (async () => {
      const release = await this.changing.acquire();
      let changed: ChangedSetting[];
      try {
        // What the change needs first (the file of authorities it names), under the lock with it.
        steps.before?.();
        changed = await this.write(kept, revisions);
      } finally {
        // What the change leaves to put in order (the page's files of authorities), under the same lock, written or
        // refused: no other change can name or drop a file meanwhile.
        try {
          steps.after?.();
        } catch (error) {
          this.options.log.warn('could not tidy up after a change of settings', { error });
        }
        release();
      }
      // Every service takes the change in (here: what applies at once is applied, the rest waits for a restart).
      if (changed.length > 0)
        await (this.options.announce ?? ((names) => this.takeIn(names)))(changed.map((c) => c.name));
      return changed;
    })();
    let changed: ChangedSetting[];
    try {
      changed = await this.answered(work, LATE_CHANGE);
    } catch (error) {
      // Not answered in time: what the change comes to later is said in the log (the page reads the settings again).
      if (error instanceof ActionError && error.message === LATE_CHANGE)
        work.then(
          (late) =>
            this.options.log.info('a change was saved after the page stopped waiting', {
              names: late.map((change) => change.name),
            }),
          (failed) => this.options.log.warn('a change the page stopped waiting for was not saved', { error: failed }),
        );
      throw error;
    }
    return { changed, view: await this.view(), ...(refused.length > 0 ? { refused } : {}) };
  }

  /**
   * A reset of several names (each value null, as `jukecord settings reset` sends several): a name that cannot be put
   * back here by itself (JUKECORD_DATABASE_URL, which changes by moving the database; a setting set where jukecord
   * starts, or read from each service's environment in a split; no setting at all) is left out and said with why, and
   * the others are put back, checked together as ever. One saved database address in the list refused every other
   * name with it. A change with a value in it, and a reset of one name, stay all or nothing; a reset that leaves
   * nothing to put back is refused as its first name would be alone.
   */
  private leftOut(values: Readonly<Record<string, string | null>>): {
    kept: Readonly<Record<string, string | null>>;
    refused: RefusedSetting[];
  } {
    const entries = Object.entries(values);
    // A reset is each value null, or empty, which write takes as the default too (the API's checks may hand a null
    // over as an empty text).
    const resets = entries.every(([, value]) => value === null || value.trim() === '');
    if (entries.length < 2 || !resets) return { kept: values, refused: [] };
    const kept: Record<string, string | null> = {};
    const refused: RefusedSetting[] = [];
    // The first refusal, thrown as it is when no name is left.
    let first: ActionError | null = null;
    for (const [name] of entries) {
      try {
        // Each name by the rules that refuse it alone, whatever the others are (write checks them all again).
        this.changeable(name, true);
        if (name === DATABASE_URL) throw new ActionError('conflict', MOVE_INSTEAD);
        kept[name] = null;
      } catch (error) {
        if (!(error instanceof ActionError)) throw error;
        first ??= error;
        refused.push({ name, message: error.message });
      }
    }
    if (first !== null && Object.keys(kept).length === 0) throw first;
    return { kept, refused };
  }

  /**
   * Waits for the database for as long as a page does: a server that stops answering (paused, or cut off on the way
   * with nothing closed) leaves its statements waiting, and the page is told it does not answer instead (503). The
   * work itself goes on.
   */
  private answered<T>(work: Promise<T>, said = DATABASE_DOWN): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      // As every request that meets a database out of reach is told (src/store/network.ts): the same words and wait.
      timer = setTimeout(
        () => reject(new ActionError('unavailable', said, { retryAfterMs: DATABASE_RETRY_MS })),
        this.options.answerMs ?? ANSWER_MS,
      );
      timer.unref();
    });
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
  }

  /** Puts settings back to their defaults (or to the environment's value, which a saved one no longer hides). */
  reset(names: readonly string[], revisions?: Readonly<Record<string, number>>) {
    return this.change(Object.fromEntries(names.map((name) => [name, null])), revisions);
  }

  // The change itself, under the lock: checked, then written to the database and settings.json.
  private async write(
    values: Readonly<Record<string, string | null>>,
    revisions?: Readonly<Record<string, number>>,
  ): Promise<ChangedSetting[]> {
    const entries = Object.entries(values);
    if (entries.length === 0) throw new ActionError('invalid', 'say which settings to change');
    // Each name a setting this page can change; a reset of one the environment sets takes away what is saved under it.
    for (const [name, value] of entries) this.changeable(name, value === null);
    // The database's address is changed by moving the database (its rows copied there first, then the switch): a new
    // address saved alone started jukecord on a database without them at the next restart. The page offers only the
    // move; the command and the API are told where it is.
    if (entries.some(([name]) => name === DATABASE_URL)) throw new ActionError('conflict', MOVE_INSTEAD);
    let layers: SavedLayers;
    try {
      layers = await this.layers();
    } catch (error) {
      throw outage(error);
    }
    // Spaces around a value are no part of it (as the environment's are read); an empty value is the default.
    const changes: SettingWrite[] = [];
    for (const [name, value] of entries) {
      const setting = findDefinition(name) as SettingDefinition;
      const text = value === null ? null : value.trim() === '' ? null : value.trim();
      const saved = savedOf(setting, layers);
      // Saving what is saved already changes nothing (and keeps its revision).
      if ((saved?.value ?? null) === text) continue;
      changes.push({ name, value: text });
    }
    if (changes.length === 0) return [];
    // What was given a value, the same as before too: a password typed again for a new server is usually the old one.
    const given = entries.filter(([, value]) => value !== null && value.trim() !== '').map(([name]) => name);
    // settings.json's revisions are this process's to check (only this jukecord writes its data folder's file).
    const fileChanges = changes.filter(
      (change) => storedIn(findDefinition(change.name) as SettingDefinition) === 'file',
    );
    const databaseChanges = changes.filter((change) => !fileChanges.includes(change));
    const staleInFile = fileChanges
      .map((change) => change.name)
      .filter((name) => revisions?.[name] !== undefined && (layers.file.get(name)?.revision ?? 0) !== revisions[name]);
    if (staleInFile.length > 0) throw conflict(staleInFile);
    // A saved secret is never sent to a place the change moves its way to (another directory, another provider, the
    // same directory unencrypted): the host types it again for the new place, or puts it away.
    const moved = secretsMoved(layers, changes, given);
    if (moved.length > 0) throw this.refusedWithWayOut(layers, changes, moved);
    // Authorities named by hand (a path typed, not a PEM given to the page) are held to what an import is: an
    // authority's certificate at least, never a key, nothing else in the file.
    const authorities = changes.find((change) => change.name === CA_FILE && change.value !== null);
    if (authorities?.value) {
      const checked = checkFile(path.resolve(this.options.cwd, authorities.value));
      if (checked) throw new SettingsRefused([{ names: [CA_FILE], message: `${CA_FILE}: ${checked}` }]);
    }
    // The settings as they would read with the change, by the start's rules, the other settings as they are: a
    // problem the change brings refuses it (one there before, a file gone meanwhile, is not this change's).
    const candidate = withChanges(layers, fileChanges, databaseChanges);
    const before = new Set(this.read(layers).problems);
    const after = this.read(candidate);
    const brought = problemsOf(after.problems.filter((problem) => !before.has(problem)));
    if (brought.length > 0) throw this.refusedWithWayOut(layers, changes, brought);
    // What the next start connects to with the change, tried now as the page's tests try it: refused, nothing saved,
    // when it cannot be reached (see unreachable).
    if (after.config) {
      const unreachable = await this.unreachable(
        changes.map((change) => change.name),
        after.config,
      );
      if (unreachable.length > 0) throw new SettingsRefused(unreachable);
    }
    const shown = (config: Config | null, name: string): string | null =>
      config && !findDefinition(name)?.secret ? shownValue(config, name) : null;
    const was = this.read(layers).config;
    // The database's part first, in one transaction (it checks its own revisions): nothing written when it fails.
    let written: SavedSetting[] = [];
    if (databaseChanges.length > 0) {
      try {
        written = await this.options.store.hostSettings.write(databaseChanges, revisions);
      } catch (error) {
        if (error instanceof RevisionConflict) throw conflict(error.names);
        throw outage(error);
      }
    }
    // Then settings.json's; when it cannot be written, the database's part goes back to what it was.
    if (fileChanges.length > 0) {
      try {
        await this.options.file.write(fileChanges, revisions);
      } catch (error) {
        if (written.length > 0) await this.undo(databaseChanges, layers);
        if (error instanceof RevisionConflict) throw conflict(error.names);
        this.options.log.error('settings.json could not be written; nothing was saved', { error });
        throw new ActionError('unavailable', 'settings.json could not be written; nothing was saved');
      }
    }
    // Said in the log by name only: values (secrets among them) never go there.
    this.options.log.info('settings changed', { names: changes.map((change) => change.name) });
    return changes.map((change) => ({
      name: change.name,
      from: shown(was, change.name),
      to: shown(after.config, change.name),
      applies: findDefinition(change.name)?.applies ?? 'restart',
    }));
  }

  // The problems a change would bring, by the start's rules (a saved secret sent elsewhere first), none when it goes.
  private problemsWith(layers: SavedLayers, changes: readonly SettingWrite[]): SettingProblem[] {
    const moved = secretsMoved(layers, changes);
    if (moved.length > 0) return moved;
    const file = changes.filter((change) => storedIn(findDefinition(change.name) as SettingDefinition) === 'file');
    const candidate = withChanges(
      layers,
      file,
      changes.filter((change) => !file.includes(change)),
    );
    const before = new Set(this.read(layers).problems);
    return problemsOf(this.read(candidate).problems.filter((problem) => !before.has(problem)));
  }

  /**
   * A change refused for its problems, and when it only puts settings back, the way out: the settings to put back with
   * them, so the reset goes through (SSO taken off: its issuer, client and groups, each refused alone by the others'
   * rules). Found from the settings the problems name that are saved, added until the reset goes, or else every saved
   * setting of the same part (a way of logging in off whole). Said as one more problem, naming them all.
   */
  private refusedWithWayOut(
    layers: SavedLayers,
    changes: readonly SettingWrite[],
    problems: readonly SettingProblem[],
  ): SettingsRefused {
    if (!changes.every((change) => change.value === null)) return new SettingsRefused(problems);
    const asked = new Set(changes.map((change) => change.name));
    // A setting worth putting back: saved, and not set by the environment (whose value stays whatever is saved).
    const putBack = (name: string): boolean => {
      const setting = findDefinition(name);
      return (
        setting != null &&
        savedOf(setting, layers)?.value != null &&
        environmentVariable(setting, this.options.env) === null
      );
    };
    const goes = (names: ReadonlySet<string>): boolean =>
      this.problemsWith(
        layers,
        [...names].map((name) => ({ name, value: null })),
      ).length === 0;
    let found: Set<string> | null = null;
    // The saved settings the refusals name, round after round (each set may bring the next rule's).
    const named = new Set(asked);
    let refused: readonly SettingProblem[] = problems;
    for (let round = 0; round < 5 && found === null; round += 1) {
      const more = refused.flatMap((problem) => problem.names).filter((name) => !named.has(name) && putBack(name));
      if (more.length === 0) break;
      for (const name of more) named.add(name);
      refused = this.problemsWith(
        layers,
        [...named].map((name) => ({ name, value: null })),
      );
      if (refused.length === 0) found = named;
    }
    // Every saved setting of the parts asked about.
    if (found === null) {
      const parts = new Set([...asked].map((name) => findDefinition(name)?.part).filter((part) => part !== undefined));
      const whole = new Set([
        ...asked,
        ...SETTINGS.filter(
          (setting) => setting.part !== undefined && parts.has(setting.part) && putBack(setting.name),
        ).map((setting) => setting.name),
      ]);
      if (whole.size > asked.size && goes(whole)) found = whole;
    }
    if (found === null) return new SettingsRefused(problems);
    // In the table's order, as the page and the guide list them.
    const together = SETTINGS.map((setting) => setting.name).filter((name) => found?.has(name));
    // Names alone, with commas: a list both languages read (an "and" would stay English in Korean).
    return new SettingsRefused([
      ...problems,
      { names: together, message: `reset them together: ${together.join(', ')}` },
    ]);
  }

  // What the next start would connect to with a change and could not, each in the words of the page's own test: a
  // shared cache it cannot reach (src/settings/servers.ts), and with new authorities, the database and the cache over
  // TLS (an authority left out that signed one of them). Saved, such a change stopped the next start (a minute of
  // waiting for the cache, then again at every restart), and under Compose no page was left to mend it.
  private async unreachable(names: readonly string[], next: Config): Promise<SettingProblem[]> {
    const problems: SettingProblem[] = [];
    const authorities = names.includes(CA_FILE);
    // The authorities the next start trusts, when the change gives it others: Node's own and the new ones (the ones
    // in use now go with the old file). Unchanged, what this process trusts now is what the next start trusts.
    const trust = authorities ? trustedInstead(next.ca?.certificates ?? []) : undefined;
    // The shared cache: a server the change names, or one over TLS that new authorities must still let in.
    const cache = next.cacheUrl;
    if (cache !== 'memory' && (names.includes(CACHE_URL) || (authorities && /^(rediss|valkeys):/i.test(cache)))) {
      const test = await testServer(cache, 'cache', trust);
      if (!test.ok)
        problems.push({
          names: [names.includes(CACHE_URL) ? CACHE_URL : CA_FILE],
          message: `${CACHE_URL}: ${test.problem}`,
        });
    }
    // The database over TLS, with new authorities (its address is the move's to change, which tests it).
    const database = next.database.address;
    if (authorities && database.kind !== 'sqlite' && database.tls !== 'disable') {
      const problem = await databaseAnswers(database, trust);
      if (problem !== null)
        problems.push({ names: [CA_FILE], message: `${CA_FILE}: with these authorities, ${problem}` });
    }
    return problems;
  }

  // Puts the database's rows of a change back to what they were (settings.json could not take its part).
  private async undo(changes: readonly SettingWrite[], layers: SavedLayers): Promise<void> {
    try {
      await this.options.store.hostSettings.write(
        changes.map((change) => ({ name: change.name, value: layers.database.get(change.name)?.value ?? null })),
      );
    } catch (error) {
      // The database refused the way back too: what it holds is the change, said so (the file kept what it had).
      this.options.log.error('a change was saved in the database but not in settings.json, and could not be undone', {
        names: changes.map((change) => change.name),
        error,
      });
    }
  }

  /**
   * Tries a database's address without saving or changing anything (see DatabaseMove.test); with `ca`, trusting the
   * authorities of that PEM too (the page's, not saved yet).
   */
  testDatabase(url: string, ca?: string, password?: string): Promise<DatabaseTest> {
    return this.mover().test(withPassword(url, password), this.trustFor(ca));
  }

  /**
   * The authorities a test's connection trusts for a PEM the page gives (its certificates and the ones in use), or
   * none when it gives none. A PEM that is no authority's is refused, as importing it would be.
   */
  trustFor(ca?: string | null): readonly string[] | undefined {
    if (ca === undefined || ca === null || ca.trim() === '') return undefined;
    const checked = checkAuthorities(ca);
    if ('problem' in checked)
      throw new SettingsRefused([{ names: [CA_FILE], message: `${CA_FILE}: ${checked.problem}` }]);
    return trustedWith(checked.certificates);
  }

  /** The host's certificate authorities as the page shows them (see AuthoritiesView). */
  async authorities(): Promise<AuthoritiesView> {
    return (await this.view()).authorities;
  }

  /**
   * Takes a PEM of certificate authorities from the page or the command: checked (an authority's certificate at
   * least, never a key), kept in the data folder as a file of its own (0600), and JUKECORD_CA_FILE saved to name it in
   * settings.json; a restart applies it. The files the page kept before go once the new one is saved.
   */
  async importAuthorities(pem: string): Promise<{ changed: ChangedSetting[]; view: HostSettingsView }> {
    this.changeable(CA_FILE);
    const checked = checkAuthorities(pem);
    if ('problem' in checked)
      throw new SettingsRefused([{ names: [CA_FILE], message: `${CA_FILE}: ${checked.problem}` }]);
    // Named by what is in it (the same certificates are the same file), written under the change's lock just before
    // the change names it; after it, the files the page kept that settings.json does not name go, under the same lock.
    const dataDir = this.options.started.dataDir;
    const file = authoritiesFile(dataDir, checked.certificates);
    const result = await this.change({ [CA_FILE]: file }, undefined, {
      before: () => keepAuthorities(dataDir, checked.certificates),
      after: () => this.tidyAuthorities(),
    });
    this.options.log.info('the certificate authorities were saved; a restart applies them', {
      file,
      count: checked.certificates.length,
    });
    return result;
  }

  /** Puts the authorities away (JUKECORD_CA_FILE back to none): the page's files go; a file named by hand stays. */
  async removeAuthorities(): Promise<{ changed: ChangedSetting[]; view: HostSettingsView }> {
    this.changeable(CA_FILE);
    return this.change({ [CA_FILE]: null }, undefined, { after: () => this.tidyAuthorities() });
  }

  // The files of authorities the page kept, but the one settings.json names now (read again, under the change's lock,
  // after its write): what an import or a removal leaves, whichever came last, without taking a file still named.
  private tidyAuthorities(): void {
    const named = this.options.file.read().get(CA_FILE)?.value ?? null;
    forgetAuthorities(this.options.started.dataDir, named === null ? null : path.resolve(this.options.cwd, named));
  }

  /**
   * Tests the Discord login's application with the settings as they are, or with the page's values not saved yet:
   * its client ID and secret at Discord's token endpoint, and the address Discord sends people back to
   * (src/settings/discord.ts). Only Discord's own address is asked, so a saved secret goes nowhere a request names.
   */
  async testDiscordLogin(values: Readonly<Record<string, string>> = {}): Promise<DiscordLoginTest> {
    // The login's own settings, and the ones its return address is made of; nothing else is the form's to try here.
    for (const name of Object.keys(values))
      if (!DISCORD_LOGIN.includes(name)) throw new ActionError('invalid', `${name} is no setting of the Discord login`);
    let layers: SavedLayers;
    try {
      layers = await this.layers();
    } catch (error) {
      throw outage(error);
    }
    // The settings as they would read with the form's values, by the start's rules (the environment still wins).
    const changes = Object.entries(values).map(([name, value]) => ({
      name,
      value: value.trim() === '' ? null : value.trim(),
    }));
    const inFile = changes.filter((change) => storedIn(findDefinition(change.name) as SettingDefinition) === 'file');
    const read = this.read(
      withChanges(
        layers,
        inFile,
        changes.filter((change) => !inFile.includes(change)),
      ),
    );
    // Settings that do not read (a malformed ID, say): their own problems, as a save would say them.
    if (!read.config) throw new SettingsRefused(problemsOf(read.problems));
    const config = read.config;
    return testDiscordLogin({
      clientId: config.discord.clientId,
      clientSecret: config.discord.clientSecret,
      redirectUri: discordRedirectOf(config),
      ...(this.options.discord ?? {}),
    });
  }

  /**
   * Tries a bot's token at Discord without saving it or starting a bot: the one given (typed and not saved yet), else
   * the one the settings hold now (the environment's, a _FILE's, or saved here). Only Discord's own address is asked,
   * and the token is said in no answer or log line (src/settings/discord.ts).
   */
  async testBot(token?: string): Promise<BotTest> {
    let layers: SavedLayers;
    try {
      layers = await this.layers();
    } catch (error) {
      throw outage(error);
    }
    // The settings as they read now: the token in use when none is given, and the Discord login's application.
    const read = this.read(layers);
    const given = token?.trim() ?? '';
    // With no token given, one that does not read is said as a save would say it (not as no token at all).
    if (!given && !read.config) throw new SettingsRefused(problemsOf(read.problems));
    return testBot({
      token: given || (read.config?.discord.token ?? null),
      clientId: read.config?.discord.clientId ?? null,
      ...(this.options.discord ?? {}),
    });
  }

  /** Tries an address for the shared cache or the bus without saving or changing anything (src/settings/servers.ts). */
  testServer(url: string, use: ServerUse, ca?: string): Promise<ServerTest> {
    return testServer(url, use, this.trustFor(ca));
  }

  /**
   * Starts moving to another database: refused where the database's address is not this page's to change (set by
   * the environment, or a split's); the copy runs on, its state in moveState().
   */
  async startMove(url: string, replace: boolean, password?: string): Promise<MoveState> {
    this.changeable('JUKECORD_DATABASE_URL');
    // A move ends in a restart, which nothing would make here: refused before its copy, as its switch is (and a
    // restart), with the way that works without one.
    const refusal = moveRefusal(this.options.supervisor);
    if (refusal) throw new ActionError('conflict', refusal);
    const move = this.mover();
    // The password given apart from the address goes into it here (see withPassword).
    const state = await move.start(withPassword(url, password), replace);
    // A new move: the last one's failure is no news any more.
    move.clearFailure();
    this.options.log.info('moving to another database: copying', { to: state.where, replace });
    return state;
  }

  /** The move under way or done, and the last switch that did not finish. */
  moveState(): { readonly state: MoveState | null; readonly lastFailure: MoveFailure | null } {
    const move = this.mover();
    return { state: move.current, lastFailure: move.lastFailure() };
  }

  /**
   * Stops a move's copy under way (the target keeps what it held) and forgets the move; `stopped` says whether there
   * was one, which the command line and the page say (a cancel of none was said as a move stopped).
   */
  async cancelMove(): Promise<{ readonly stopped: boolean }> {
    const stopped = await this.mover().cancel();
    // Said in the log only for a move there was.
    if (stopped) this.options.log.info('the database move was cancelled');
    return { stopped };
  }

  /**
   * Switches to the database a finished copy went into: jukecord stops as for a restart, copies once more after every
   * part that writes has stopped, writes the new address to settings.json, and is started again on it by what runs it.
   * Refused (409) where nothing would start it again (a terminal running it by hand), as a restart is: it went on
   * before, and jukecord stopped on the new address with nobody to start it. A failure of that last copy writes
   * nothing: jukecord starts again on the database it used, and the page says why. Asked again while it switches, the
   * switch under way is the answer.
   */
  switchMove(): { readonly where: string; readonly restarts: boolean; readonly supervisor: Supervisor } {
    this.changeable('JUKECORD_DATABASE_URL');
    const move = this.mover();
    const restart = this.options.restart;
    if (!restart) throw new ActionError('unavailable', 'jukecord cannot restart itself here');
    // Nothing would start jukecord again on the new database: said as a restart says it, with what to do.
    const refusal = restartRefusal(this.options.supervisor);
    if (refusal) throw new ActionError('conflict', refusal);
    if (this.stopping === 'restart')
      throw new ActionError('conflict', 'jukecord is restarting; switch to the database once it is back');
    // Asked twice: the switch under way is the answer (it said there was no finished copy, which there was).
    const under = move.current;
    if (this.stopping === 'switch' && under?.phase === 'switching')
      return { where: under.where, restarts: true, supervisor: this.options.supervisor };
    const { where } = move.switching();
    this.stopping = 'switch';
    // The last copy may take as long as the first did, and then some: the stop waits for it.
    const copyMs = move.current?.ms ?? 0;
    const last = async () => {
      try {
        const url = await move.finalCopy();
        await this.options.file.write([{ name: 'JUKECORD_DATABASE_URL', value: url }]);
        move.clearFailure();
        // The SQLite file it leaves keeps a note of where its data went, which a start on it later says (store/note.ts).
        const left = this.current.database.address;
        if (left.kind === 'sqlite') noteCopiedOut(left.file, where);
        // What runs jukecord starts it again a moment after this (the switch is refused where nothing would).
        this.options.log.info('moved to another database; jukecord starts again on it', { to: where });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        move.recordFailure(reason);
        this.options.log.error(
          'the move to another database did not finish; jukecord starts again on the one it used',
          {
            to: where,
            reason,
          },
        );
      }
    };
    const withinMs = 10_000 + 3 * copyMs + 30_000;
    // Started again, by the restart's own code, for what runs jukecord.
    setTimeout(() => restart({ last, withinMs }), 200);
    this.options.log.info('switching to another database', { to: where });
    return { where, restarts: true, supervisor: this.options.supervisor };
  }

  // The move, where one can be made.
  private mover(): DatabaseMove {
    const move = this.options.move;
    if (!move) throw new ActionError('unavailable', 'the database cannot be moved from here');
    return move;
  }

  // Refuses a setting this page cannot change here (the environment's, the data folder, a split's), saying why.
  // Refuses a name this page cannot change. `resetting`: a reset, which may take away a value saved under the
  // environment's (it was refused, and the saved value came back unseen once the environment no longer set it).
  private changeable(name: string, resetting = false): void {
    const { env, rules } = this.options;
    const setting = findDefinition(name);
    if (!setting || setting.panel === false) throw new ActionError('invalid', `${name} is not a jukecord setting`);
    if (setting.layer === 'environment')
      throw new ActionError('conflict', `${name} is set where jukecord starts, not here`);
    const variable = environmentVariable(setting, env);
    if (variable !== null && !resetting) throw new ActionError('conflict', setInEnvironment(name, variable));
    if (rules.environmentOnly(setting))
      throw new ActionError('conflict', `${name} comes from each service's environment in a split jukecord`);
  }

  /**
   * Restarts jukecord: it stops as on SIGTERM, a moment after this answer, for its supervisor to start it again.
   * Refused, saying why, where nothing would start it again (a terminal running it by hand).
   */
  restartNow(): { readonly supervisor: Supervisor } {
    const refusal = restartRefusal(this.options.supervisor);
    if (refusal) throw new ActionError('conflict', refusal);
    const restart = this.options.restart;
    if (!restart) throw new ActionError('unavailable', 'jukecord cannot restart itself here');
    // A switch to another database restarts it already, on that database: a restart now would stop it without the
    // switch's last copy.
    if (this.stopping === 'switch')
      throw new ActionError('conflict', 'jukecord is switching to another database; it starts again on it');
    // Asked twice: the restart under way is the answer.
    if (this.stopping === 'restart') return { supervisor: this.options.supervisor };
    this.stopping = 'restart';
    // A moment later: the answer reaches whoever asked before the panels are told that jukecord is restarting.
    setTimeout(restart, 200);
    this.options.log.info('restarting, as asked', { supervisor: this.options.supervisor });
    return { supervisor: this.options.supervisor };
  }

  /**
   * Takes in a change of the saved settings (this service's own, or another's, told by announce): what applies at
   * once is applied, in the order changes came; the rest waits for a restart (the view says so).
   */
  async takeIn(names: readonly string[] = []): Promise<void> {
    const release = await this.takingIn.acquire();
    try {
      let layers: SavedLayers;
      try {
        layers = await this.layers();
      } catch (error) {
        this.options.log.warn('could not read the saved settings to take a change in', { names, error });
        return;
      }
      const { config, problems } = this.read(layers);
      if (!config) {
        // Saved by another service with a value this one refuses (a file it does not have, say): what runs stays.
        this.options.log.warn('the saved settings are refused here; the ones in use stay', { problems });
        return;
      }
      const live = SETTINGS.filter(
        (setting) => setting.applies === 'now' && !sameValue(this.current, config, setting.name),
      ).map((setting) => setting.name);
      if (live.length > 0) {
        this.options.apply(live, config);
        this.options.log.info('settings applied', { names: live });
      }
      // What applies at once is in use now; the rest stays as it started (see view's pending).
      this.current = inUse(this.current, config);
    } finally {
      release();
    }
  }
}

// The secrets that go to a place other settings name: the directory's service password goes to its address, over its
// StartTLS, to the server its certificates prove, as its service account; the identity provider's client secret to
// its issuer, as its client. The same as the login tests hold them to (src/auth/check.ts, SECRET_GOES).
export const DESTINATIONS: readonly { readonly secret: string; readonly to: readonly string[] }[] = [
  {
    secret: 'JUKECORD_LDAP_BIND_PASSWORD',
    to: ['JUKECORD_LDAP_URL', 'JUKECORD_LDAP_STARTTLS', 'JUKECORD_LDAP_CA_FILE', 'JUKECORD_LDAP_BIND_DN'],
  },
  { secret: 'JUKECORD_OIDC_CLIENT_SECRET', to: ['JUKECORD_OIDC_ISSUER', 'JUKECORD_OIDC_CLIENT_ID'] },
];

/**
 * The problems of a change that would send a saved secret to a new place: one of the settings that say where the
 * secret goes changes (and its way stays on), the secret is saved, and the change does not give it again. `given` are
 * the settings the host typed a value for, the saved one again included (which `changes` leaves out, as it changes
 * nothing): typed again for the new place, it goes there, or the change was refused over and over for want of it.
 */
export function secretsMoved(
  layers: SavedLayers,
  changes: readonly SettingWrite[],
  given: readonly string[] = [],
): { names: string[]; message: string }[] {
  const problems: { names: string[]; message: string }[] = [];
  const changed = new Map(changes.map((change) => [change.name, change.value]));
  for (const { secret, to } of DESTINATIONS) {
    const moving = to.filter((name) => changed.has(name));
    if (moving.length === 0) continue;
    // The first of them is the way's address.
    const address = to[0] ?? '';
    // Put back to nothing by this change: the way is off and the secret goes nowhere.
    if (changed.has(address) && changed.get(address) === null) continue;
    // Saved (in settings.json, where secrets are kept), and not given again or put away by this change.
    const saved = layers.file.get(secret)?.value ?? null;
    if (saved === null || changed.has(secret) || given.includes(secret)) continue;
    problems.push({
      names: [secret, ...moving],
      message: `${secret}: type it again for the new ${moving.join(', ')}; a saved secret is not sent to another place`,
    });
  }
  return problems;
}

/** What a change does under its lock around its write: before it, and after it whatever came of it. */
interface ChangeSteps {
  readonly before?: () => void;
  readonly after?: () => void;
}

// What is wrong with a file of authorities named by hand, by the import's checks, or null (a file that cannot be read
// is the start's own problem, which the change's reading says).
function checkFile(file: string): string | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const checked = checkAuthorities(text);
  return 'problem' in checked ? checked.problem : null;
}

// The host's certificate authorities' setting, which the page keeps a file for.
const CA_FILE = 'JUKECORD_CA_FILE';
// The shared cache's address, tried before it is saved (see unreachable).
const CACHE_URL = 'JUKECORD_CACHE_URL';

// The database's address, which only a database move changes (see write), and what a change of it is told.
const DATABASE_URL = 'JUKECORD_DATABASE_URL';
export const MOVE_INSTEAD =
  'JUKECORD_DATABASE_URL changes by moving the database, which copies its rows there first: jukecord settings move-database <address>, or POST /api/v1/settings/database-move';

// How long a page waits for the settings' database (see HostSettings.answered): far more than a server that answers
// takes (a save is milliseconds), and short enough that a page says the database is silent rather than hang.
const ANSWER_MS = 10_000;
// What a page is told of a change the database has not answered for in that time.
const LATE_CHANGE = 'the database does not answer; the change may still be saved when it does';

// The settings the Discord login's test takes from the page's form: its own, and what its return address is made of.
const DISCORD_LOGIN = [
  'JUKECORD_DISCORD_CLIENT_ID',
  'JUKECORD_DISCORD_CLIENT_SECRET',
  'JUKECORD_PUBLIC_URL',
  'JUKECORD_PUBLISHED_PORT',
];

// Where people reach jukecord with a config: its public address, or, with none, localhost on the published port, as the
// start makes it (main.ts).
function addressOf(config: Config): string {
  return config.publicUrl ?? `http://localhost:${config.publishedPort}`;
}

// The address the Discord login sends people back to with a config.
function discordRedirectOf(config: Config): string {
  return `${addressOf(config)}/auth/callback`;
}

// Whether a way of logging in, named by its settings' part, is off in a config (its settings then hold nothing).
function loginOff(config: Config, part: string | undefined): boolean {
  if (part === 'sso') return config.auth.oidc === null;
  if (part === 'directory') return config.auth.ldap === null;
  return false;
}

// The ID in a bot's token: its first part, in base 64, is a Discord ID (17 to 20 digits). Null for anything else.
function botIdOf(token: string | null): string | null {
  const id = Buffer.from(token?.split('.')[0] ?? '', 'base64url').toString('latin1');
  return /^\d{17,20}$/.test(id) ? id : null;
}

// The layers with a change in them.
function withChanges(
  layers: SavedLayers,
  fileChanges: readonly SettingWrite[],
  databaseChanges: readonly SettingWrite[],
): SavedLayers {
  const file = new Map(layers.file);
  const database = new Map(layers.database);
  for (const change of fileChanges) {
    file.set(change.name, { ...change, revision: (file.get(change.name)?.revision ?? 0) + 1, updatedAt: Date.now() });
  }
  for (const change of databaseChanges) {
    database.set(change.name, {
      ...change,
      revision: (database.get(change.name)?.revision ?? 0) + 1,
      updatedAt: Date.now(),
    });
  }
  return { file, database };
}

/**
 * The Config in use after a change is taken in: the next one's values of the settings that apply at once, the
 * current one's of the others (they wait for a restart). A test holds it to the settings table, setting by setting.
 */
export function inUse(current: Config, next: Config): Config {
  return {
    ...current,
    queueMax: next.queueMax,
    liveMax: next.liveMax,
    restAfterMs: next.restAfterMs,
    lyrics: next.lyrics,
    voice: { ...current.voice, idleMs: next.voice.idleMs },
    media: {
      ...current.media,
      cacheMaxBytes: next.media.cacheMaxBytes,
      prefetch: next.media.prefetch,
      trackMaxMs: next.media.trackMaxMs,
    },
    backups: next.backups,
    log: next.log,
    metrics: next.metrics,
    links: next.links,
  };
}

// A conflict: settings changed by someone else since they were read.
function conflict(names: readonly string[]): ActionError {
  return new ActionError('conflict', `changed by someone else meanwhile: ${names.join(', ')}; read them again`);
}

// The database not answering, said as such: nothing was saved.
function outage(error: unknown): unknown {
  if (error instanceof ConnectionError) {
    return new ActionError('unavailable', 'the database does not answer; nothing was saved', { retryAfterMs: 5000 });
  }
  return error;
}
