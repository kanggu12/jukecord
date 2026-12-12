/**
 * Where people reach this jukecord, and how its host types the jukecord command here: what the start's lines say (the
 * address it listens on, the addresses other machines reach it at, the command that logs this computer in) and what
 * the messages that name a command say, for the way jukecord runs (the release's launcher, Docker, Kubernetes, a
 * checkout of the source).
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Supervisor } from './config.ts';
import { supervisorOf } from './settings/restart.ts';

/** An address and a port as people write them: an IPv6 address in brackets ("[::]:8795"), any other as it is. */
export function hostAndPort(host: string, port: number): string {
  // "::" and "::1" hold colons of their own: without brackets ":::8795" cannot be read.
  return net.isIPv6(host) ? `[${host}]:${port}` : `${host}:${port}`;
}

/** Whether jukecord listens on every address of the machine (0.0.0.0 for IPv4, :: for both). */
export function everyAddress(host: string): boolean {
  return host === '0.0.0.0' || host === '::' || host === '0:0:0:0:0:0:0:0';
}

// Interfaces of containers and virtual machines on this machine (Docker's bridges and their ends, libvirt's, a
// hypervisor's host-only networks, a cluster's): no other machine reaches jukecord through them. On a Mac they are
// bridge100 and up (macOS's own network for virtual machines, which most of its apps use), its ends vmenet0 and up, and
// Parallels' vnic0 and up; bridge0, the Mac's Thunderbolt ports or a Linux machine's own bridge, stays.
const INSIDE =
  /^(docker|br-|veth|virbr|vboxnet|vmnet|cni|flannel|cali|kube|podman|lxcbr|lxdbr|bridge1\d\d|vmenet|vnic\d)/;

/** Whether this process runs in a container, whose own addresses are not the ones other machines reach. */
export function inContainer(exists: (file: string) => boolean = fs.existsSync): boolean {
  // Docker writes /.dockerenv into every container, Podman /run/.containerenv.
  return exists('/.dockerenv') || exists('/run/.containerenv');
}

/**
 * The addresses other machines may reach this one at, for a jukecord that listens on every address: each interface's
 * address that is not the machine's own (loopback), not one a link only reaches (169.254.x.x, fe80::), and not one of
 * a container's or a virtual machine's network on it. IPv4 first; IPv6 only when jukecord listens on :: too.
 */
export function networkAddresses(
  host: string,
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): string[] {
  const v4: string[] = [];
  const v6: string[] = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (INSIDE.test(name)) continue;
    for (const entry of entries ?? []) {
      if (entry.internal) continue;
      if (entry.family === 'IPv4' && !entry.address.startsWith('169.254.')) v4.push(entry.address);
      // A global IPv6 address, when jukecord listens on IPv6 at all (0.0.0.0 is IPv4 only).
      else if (entry.family === 'IPv6' && host !== '0.0.0.0' && !/^fe[89ab]/i.test(entry.address))
        v6.push(entry.address);
    }
  }
  // Each once (an address on two interfaces), the IPv4 ones first: what most networks between machines carry.
  return [...new Set([...v4, ...v6])];
}

/**
 * The panel's address at each of those addresses, for a jukecord that listens on every address with no public
 * address set and not in a container (where its own addresses are not where people reach it): none otherwise.
 */
export function networkUrls(options: {
  readonly host: string;
  readonly port: number;
  readonly publicUrl: string | null;
  readonly supervisor: Supervisor;
  readonly container?: boolean;
  readonly interfaces?: NodeJS.Dict<os.NetworkInterfaceInfo[]>;
}): string[] {
  // A public address is the one every link carries; one interface, or the loopback, is where it listens.
  if (options.publicUrl !== null || !everyAddress(options.host)) return [];
  // Docker publishes the container's port on the machine's addresses, and a cluster has its own way in: the addresses
  // inside are none of them.
  if (options.supervisor === 'docker' || options.supervisor === 'kubernetes') return [];
  if (options.container ?? inContainer()) return [];
  return networkAddresses(options.host, options.interfaces).map(
    (address) => `http://${hostAndPort(address, options.port)}`,
  );
}

/** Where jukecord runs, as far as how its command is typed there goes. */
export interface Here {
  readonly supervisor: Supervisor;
  readonly platform?: NodeJS.Platform;
  /** The folder jukecord was started in (a checkout's command is typed from there). */
  readonly cwd?: string;
  /** The pod's name in Kubernetes (the machine's name is the pod's). */
  readonly hostname?: string;
  /** The jukecord command's file beside this one: src/cli/main.ts in a checkout, .js in the image and the programs. */
  readonly cli?: string;
  /** Whether a file is there (tests stand a folder in for the machine's). */
  readonly exists?: (file: string) => boolean;
  /** An edge of a split, which the one process's front door does not run. */
  readonly edge?: boolean;
  /** The environment (POD_NAMESPACE, the pod's namespace, which the chart gives it); this process's by default. */
  readonly env?: NodeJS.ProcessEnv;
}

// Where a pod's service account keeps its namespace: mounted only with the account's token, which the chart does not
// mount (nothing in jukecord talks to the Kubernetes API).
const NAMESPACE_FILE = '/var/run/secrets/kubernetes.io/serviceaccount/namespace';

/**
 * The namespace of the pod jukecord runs in, for every kubectl command it names (kubectl's own default is the one its
 * context is set to, which need not be the pod's): POD_NAMESPACE, which the chart sets from the pod itself, or the
 * service account's file where one is mounted; null when neither says (a command without it, as before).
 */
export function namespaceHere(
  env: NodeJS.ProcessEnv = process.env,
  exists: (file: string) => boolean = fs.existsSync,
): string | null {
  const given = env.POD_NAMESPACE?.trim();
  if (given) return given;
  try {
    return exists(NAMESPACE_FILE) ? fs.readFileSync(NAMESPACE_FILE, 'utf8').trim() || null : null;
  } catch {
    // Not readable: none to name.
    return null;
  }
}

/** The jukecord command as the host types it here, and whether it has the launcher's and front door's word `open`. */
export interface Typed {
  readonly command: string;
  readonly open: boolean;
}

// The command's file, beside this one: a checkout's is TypeScript, the image's and the programs' JavaScript.
const CLI = fileURLToPath(new URL(`./cli/main${path.extname(fileURLToPath(import.meta.url))}`, import.meta.url));

/**
 * A word of a command as it is typed, for the commands jukecord names to be copied: in quotes when a shell would read
 * it otherwise. A folder's name may hold a space, and macOS's own for a program's data does (Application Support): the
 * command that puts a backup back was cut in two there.
 */
export function typedWord(word: string, platform: NodeJS.Platform = process.platform): string {
  const windows = platform === 'win32';
  // Letters of any language, figures, and the signs no shell has a meaning for (on Windows a backslash too, and the
  // tilde of a short name, RUNNER~1).
  if ((windows ? /^[\p{L}\p{M}\p{N}_@%+=:,./\\~-]+$/u : /^[\p{L}\p{M}\p{N}_@%+=:,./-]+$/u).test(word)) return word;
  return windows ? `"${word}"` : `'${word.replaceAll("'", "'\\''")}'`;
}

// A path as typed from the folder jukecord started in: relative when it is under that folder ("./jukecord",
// "src/cli/main.ts"), whole otherwise.
function typedPath(file: string, cwd: string, dot: boolean, platform: NodeJS.Platform): string {
  const relative = path.relative(cwd, file);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return typedWord(file, platform);
  // A program in the folder itself is typed with ./ (the shell does not look there by itself).
  return typedWord(dot && !relative.includes(path.sep) ? `.${path.sep}${relative}` : relative, platform);
}

/**
 * The jukecord command as the host types it where this jukecord runs: the release's launcher in its folder, the
 * command in a container, kubectl into the pod, or Node with the checkout's file.
 */
export function commandHere(here: Here): Typed {
  const platform = here.platform ?? process.platform;
  const exists = here.exists ?? fs.existsSync;
  if (here.supervisor === 'launcher')
    return { command: platform === 'win32' ? '.\\jukecord' : './jukecord', open: true };
  // The image has the command on its PATH.
  if (here.supervisor === 'docker') return { command: 'jukecord', open: false };
  if (here.supervisor === 'kubernetes') {
    // The pod's namespace (see namespaceHere); without one, the one kubectl is set to. It was read from the service
    // account's file alone, which the chart's pods do not have, so every line named the pod without it.
    const namespace = namespaceHere(here.env, exists);
    const pod = here.hostname ?? os.hostname();
    return { command: `kubectl${namespace ? ` -n ${namespace}` : ''} exec ${pod} -- jukecord`, open: false };
  }
  const cli = here.cli ?? CLI;
  const cwd = here.cwd ?? process.cwd();
  // The release's programs run another way (a systemd unit of the host's own, say): their launcher, beside lib/.
  const root = path.resolve(path.dirname(cli), '..', '..', '..', '..');
  const launcher = path.join(root, platform === 'win32' ? 'jukecord.cmd' : 'jukecord');
  if (
    cli.endsWith('.js') &&
    path.basename(path.dirname(path.dirname(path.dirname(cli)))) === 'app' &&
    exists(launcher)
  ) {
    return {
      command: typedPath(platform === 'win32' ? launcher.replace(/\.cmd$/, '') : launcher, cwd, true, platform),
      open: true,
    };
  }
  // The image run without Compose's setting: its command is on the PATH there too.
  if (cli.endsWith('.js') && inContainer(exists)) return { command: 'jukecord', open: false };
  // A checkout: Node with the command's file.
  return { command: `node ${typedPath(cli, cwd, false, platform)}`, open: false };
}

/** The one line that says how to log in to the panel from this computer, for the way jukecord runs. */
export function loginLine(here: Here): string {
  const typed = commandHere(here);
  // In the image: the front door's word (for one process), or the command in the container.
  if (here.supervisor === 'docker') {
    return here.edge
      ? 'log in to the panel: jukecord link in this container'
      : 'log in to the panel: ./jukecord open in the checkout (Docker Compose), or jukecord link in this container';
  }
  if (here.supervisor === 'kubernetes') return `log in to the panel: ${typed.command} link`;
  // The launcher's own word opens the browser too; in another terminal, as this one runs jukecord.
  return `log in to the panel from this computer: ${typed.command} ${typed.open ? 'open' : 'link'}, in another terminal`;
}

/**
 * What a link to localhost means in a cluster, where jukecord does not know the address people reach it at (no public
 * address: no JUKECORD_PUBLIC_URL, the chart's publicUrl): it opens through kubectl port-forward to the pod, and
 * through an Ingress or a load balancer its path goes after their address. Null outside a cluster, where localhost is
 * this machine and the link opens there as it is.
 */
export function clusterLinkNote(options: {
  readonly supervisor: Supervisor;
  /** The panel's port in the pod. */
  readonly port: number;
  /** The link's path ("/auth/link/<code>"), or null for the panel itself. */
  readonly path: string | null;
  readonly hostname?: string;
  /** Where the pod's namespace is read from (see namespaceHere); this process's by default. */
  readonly env?: NodeJS.ProcessEnv;
  readonly exists?: (file: string) => boolean;
}): string | null {
  if (options.supervisor !== 'kubernetes') return null;
  const pod = options.hostname ?? os.hostname();
  // In the pod's namespace, as the other kubectl lines: it named the pod alone.
  const namespace = namespaceHere(options.env, options.exists);
  const through = `kubectl${namespace ? ` -n ${namespace}` : ''} port-forward ${pod} ${options.port}`;
  return options.path === null
    ? `no public address is set (publicUrl): its links carry localhost, which opens through ${through}`
    : `no public address is set (publicUrl): this link opens through ${through}; through an Ingress, open ${options.path} at its address`;
}

/**
 * How the host asks for the jukecord command's help where it runs, for a message that points there: the front door's
 * and the release launcher's `./jukecord help` (which both set JUKECORD_SUPERVISOR for the command they run), the
 * command in a pod, Node with a checkout's file. It said "jukecord --help", which none of them types.
 */
export function helpCommand(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string {
  return `${commandWord(env, platform)} help`;
}

/**
 * How the host types the jukecord command where it runs, for any message that names one of its commands ("see
 * ./jukecord servers"): the same choice as helpCommand's. The hints named a bare "jukecord", which the front door's,
 * the release programs' and a checkout's hosts do not type.
 */
export function commandWord(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const supervisor = supervisorIn(env);
  // In Compose's container the command is reached through the front door beside compose.yaml.
  if (supervisor === 'docker') return './jukecord';
  // In a pod the image's own command is on the path.
  if (supervisor === 'kubernetes') return 'jukecord';
  // The release programs' launcher, systemd's unit and a checkout: the command for this machine.
  return commandHere({ supervisor, platform }).command;
}

/**
 * How the host starts jukecord where its command runs, for a command that finds none running on this machine (it
 * said only that jukecord was not answering, before the first start too): the release launcher's start, the front
 * door's up for Compose, npm's script in a checkout. Null in a pod, which its cluster starts, under a systemd unit
 * of the host's own (named as the host named it), and in the image run without Compose: nothing typed there starts it.
 */
export function startCommand(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  here: Pick<Here, 'cli' | 'cwd' | 'exists'> = {},
): string | null {
  const supervisor = supervisorIn(env);
  // Compose's container: its front door, beside compose.yaml.
  if (supervisor === 'docker') return './jukecord up';
  if (supervisor === 'kubernetes' || supervisor === 'systemd') return null;
  const typed = commandHere({ supervisor, platform, ...here });
  // The release's programs, by their launcher (named as it is typed from here).
  if (typed.open) return `${typed.command} start`;
  // The image without Compose: nothing of the host's to type in it.
  if (!typed.command.startsWith('node ')) return null;
  // A checkout: npm's script, in its folder (named when the command was typed from another).
  const root = path.resolve(path.dirname(here.cli ?? CLI), '..', '..');
  return path.resolve(here.cwd ?? process.cwd()) === root ? 'npm start' : `npm start in ${root}`;
}

/**
 * How the host puts a backup of the data folder back where jukecord runs (`file`, as jukecord sees it): with Compose
 * copied out of the volume and given to the front door's restore, in a cluster as its guide says, elsewhere through
 * the command's restore once jukecord is stopped.
 */
export function restoreWords(here: Here & { readonly role?: string }, file: string): string {
  // Compose's one process: its service is jukecord; the split's core is put back as the guide's split says.
  if (here.supervisor === 'docker')
    return here.role === 'core'
      ? 'copy it out of the volume and put it back as docs/INSTALL.md says for a split'
      : `docker compose cp jukecord:${file} ., then ./jukecord restore ${path.basename(file)}`;
  if (here.supervisor === 'kubernetes') return 'as docs/KUBERNETES.md says (Backup and restore)';
  return `stop jukecord, then ${commandHere(here).command} restore ${typedWord(file, here.platform)}`;
}

// What starts jukecord here, as JUKECORD_SUPERVISOR says (the front door, the launcher and a unit set it for the
// command they run) or as found from where it runs; a word it does not know counts as none.
function supervisorIn(env: NodeJS.ProcessEnv): Supervisor {
  const said = env.JUKECORD_SUPERVISOR?.trim().toLowerCase();
  const setting = SUPERVISORS.find((name) => name === said) ?? null;
  return supervisorOf(setting, env);
}

// The supervisors JUKECORD_SUPERVISOR names (the settings' table checks it; a word it does not know counts as none).
const SUPERVISORS: readonly Supervisor[] = ['docker', 'kubernetes', 'systemd', 'launcher', 'none'];
