/**
 * Where people reach jukecord and how its host types the command (src/reach.ts): the address it listens on as people
 * write it, the addresses other machines reach it at when it listens on every one, and the line that says how to log
 * in, for each way jukecord runs.
 */
import assert from 'node:assert/strict';
import type os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { COMMANDS } from '../../src/cli/commands.ts';
import {
  clusterLinkNote,
  commandHere,
  commandWord,
  helpCommand,
  hostAndPort,
  loginLine,
  networkAddresses,
  networkUrls,
  restoreWords,
  typedWord,
} from '../../src/reach.ts';

// A machine's interfaces as Node lists them: the loopback, a network card with IPv4 and IPv6 (a global and a
// link-local address), Docker's bridge and a container's end of it.
function entry(address: string, family: 'IPv4' | 'IPv6', internal = false): os.NetworkInterfaceInfo {
  const common = { address, netmask: '', mac: '00:00:00:00:00:00', internal, cidr: null };
  return family === 'IPv4' ? { ...common, family } : { ...common, family, scopeid: 0 };
}
const MACHINE: NodeJS.Dict<os.NetworkInterfaceInfo[]> = {
  lo: [entry('127.0.0.1', 'IPv4', true), entry('::1', 'IPv6', true)],
  eth0: [entry('192.168.1.20', 'IPv4'), entry('2001:db8::20', 'IPv6'), entry('fe80::1', 'IPv6')],
  docker0: [entry('172.17.0.1', 'IPv4')],
  veth1234: [entry('169.254.10.1', 'IPv4')],
};

describe('the address jukecord listens on', () => {
  it('writes an IPv6 address in brackets, as people read one with a port', () => {
    assert.equal(hostAndPort('::', 8795), '[::]:8795');
    assert.equal(hostAndPort('::1', 8795), '[::1]:8795');
    assert.equal(hostAndPort('0.0.0.0', 8795), '0.0.0.0:8795');
    assert.equal(hostAndPort('music.example.com', 443), 'music.example.com:443');
  });
});

describe('the addresses other machines reach jukecord at', () => {
  it('lists the network card’s addresses, IPv4 first, and none of the machine’s own or of its containers', () => {
    assert.deepEqual(networkAddresses('::', MACHINE), ['192.168.1.20', '2001:db8::20']);
    // 0.0.0.0 listens on IPv4 alone.
    assert.deepEqual(networkAddresses('0.0.0.0', MACHINE), ['192.168.1.20']);
  });

  it("leaves out a Mac's networks of virtual machines, and keeps its bridge of Thunderbolt ports and a VPN's", () => {
    const mac: NodeJS.Dict<os.NetworkInterfaceInfo[]> = {
      lo0: [entry('127.0.0.1', 'IPv4', true)],
      en0: [entry('192.168.1.30', 'IPv4')],
      bridge0: [entry('10.0.5.1', 'IPv4')],
      bridge100: [entry('192.168.64.1', 'IPv4')],
      vmenet0: [entry('192.168.65.1', 'IPv4')],
      vnic0: [entry('10.211.55.2', 'IPv4')],
      utun4: [entry('100.101.102.103', 'IPv4')],
    };
    assert.deepEqual(networkAddresses('0.0.0.0', mac), ['192.168.1.30', '10.0.5.1', '100.101.102.103']);
  });

  it('gives the panel at each when it listens on every address with no public address, outside a container', () => {
    const base = {
      port: 8795,
      publicUrl: null,
      supervisor: 'launcher' as const,
      container: false,
      interfaces: MACHINE,
    };
    assert.deepEqual(networkUrls({ ...base, host: '0.0.0.0' }), ['http://192.168.1.20:8795']);
    assert.deepEqual(networkUrls({ ...base, host: '::' }), ['http://192.168.1.20:8795', 'http://[2001:db8::20]:8795']);
    // This machine alone, a public address every link carries, Docker's or a cluster's own way in: none.
    assert.deepEqual(networkUrls({ ...base, host: '127.0.0.1' }), []);
    assert.deepEqual(networkUrls({ ...base, host: '0.0.0.0', publicUrl: 'https://music.example.com' }), []);
    assert.deepEqual(networkUrls({ ...base, host: '0.0.0.0', supervisor: 'docker' }), []);
    assert.deepEqual(networkUrls({ ...base, host: '0.0.0.0', supervisor: 'kubernetes' }), []);
    assert.deepEqual(networkUrls({ ...base, host: '0.0.0.0', container: true }), []);
  });
});

describe('how the host logs in, for the way jukecord runs', () => {
  it('names the launcher’s own word in the release’s folder, on each system', () => {
    assert.equal(
      loginLine({ supervisor: 'launcher', platform: 'linux' }),
      'log in to the panel from this computer: ./jukecord open, in another terminal',
    );
    assert.equal(
      loginLine({ supervisor: 'launcher', platform: 'win32' }),
      'log in to the panel from this computer: .\\jukecord open, in another terminal',
    );
  });

  it('names the checkout’s command from the folder jukecord started in', () => {
    const checkout = path.resolve('jukecord-checkout');
    const cli = path.join(checkout, 'src', 'cli', 'main.ts');
    const none = { supervisor: 'none' as const, cli, exists: () => false };
    assert.equal(
      loginLine({ ...none, cwd: checkout }),
      `log in to the panel from this computer: node ${path.join('src', 'cli', 'main.ts')} link, in another terminal`,
    );
    // Started elsewhere: the whole path.
    assert.equal(commandHere({ ...none, cwd: path.resolve('elsewhere') }).command, `node ${cli}`);
  });

  it('quotes a path a shell would cut in two, as macOS’s folder for a program’s data is', () => {
    const mac = { supervisor: 'launcher' as const, platform: 'darwin' as const };
    assert.equal(
      restoreWords(mac, '/Users/mina/Library/Application Support/jukecord/backups/jukecord-1.db'),
      "stop jukecord, then ./jukecord restore '/Users/mina/Library/Application Support/jukecord/backups/jukecord-1.db'",
    );
    // As it is where nothing needs quoting, letters of another language among it.
    assert.equal(
      restoreWords({ ...mac, platform: 'linux' }, '/home/미나/jukecord/backups/jukecord-1.db'),
      'stop jukecord, then ./jukecord restore /home/미나/jukecord/backups/jukecord-1.db',
    );
    assert.equal(typedWord("/srv/mina's music/$data", 'linux'), "'/srv/mina'\\''s music/$data'");
    assert.equal(typedWord('C:\\Users\\Mina\\jukecord', 'win32'), 'C:\\Users\\Mina\\jukecord');
    // A short name, as Windows makes them for its own folders.
    assert.equal(typedWord('C:\\Users\\MINA~1\\jukecord', 'win32'), 'C:\\Users\\MINA~1\\jukecord');
    assert.equal(typedWord('D:\\my music\\jukecord', 'win32'), '"D:\\my music\\jukecord"');
    // The command's own path too: a checkout in such a folder, its command typed from elsewhere.
    const cli = path.resolve('my music', 'src', 'cli', 'main.ts');
    const typed = commandHere({ supervisor: 'none', cli, cwd: path.resolve('elsewhere'), exists: () => false });
    assert.equal(typed.command, `node ${typedWord(cli)}`);
    assert.notEqual(typedWord(cli), cli);
  });

  // Linux's paths, which a Windows machine does not make.
  const unit = { skip: process.platform === 'win32' && 'a unit of Linux' };
  it('names a release’s launcher when it runs another way (a unit of the host’s own)', unit, () => {
    const release = path.resolve('jukecord-0.5.0-linux-x64');
    const cli = path.join(release, 'lib', 'app', 'src', 'cli', 'main.js');
    const launcher = path.join(release, 'jukecord');
    const typed = commandHere({
      supervisor: 'systemd',
      platform: 'linux',
      cli,
      cwd: release,
      exists: (file) => file === launcher,
    });
    assert.deepEqual(typed, { command: './jukecord', open: true });
  });

  it('names the command in a container, and kubectl into the pod', () => {
    assert.equal(
      loginLine({ supervisor: 'docker' }),
      'log in to the panel: ./jukecord open in the checkout (Docker Compose), or jukecord link in this container',
    );
    assert.equal(
      loginLine({ supervisor: 'docker', edge: true }),
      'log in to the panel: jukecord link in this container',
    );
    assert.equal(
      loginLine({ supervisor: 'kubernetes', hostname: 'jukecord-7d9f8-abcde', exists: () => false, env: {} }),
      'log in to the panel: kubectl exec jukecord-7d9f8-abcde -- jukecord link',
    );
    // The chart gives the pod its namespace (POD_NAMESPACE): the service account's file is not mounted there, and the
    // line named the pod without it.
    assert.equal(
      loginLine({
        supervisor: 'kubernetes',
        hostname: 'jukecord-7d9f8-abcde',
        exists: () => false,
        env: { POD_NAMESPACE: 'music' },
      }),
      'log in to the panel: kubectl -n music exec jukecord-7d9f8-abcde -- jukecord link',
    );
  });
});

describe('a link to localhost in a cluster', () => {
  it('says it opens through kubectl port-forward, and where its path goes through an Ingress', () => {
    assert.equal(
      clusterLinkNote({
        supervisor: 'kubernetes',
        port: 8795,
        path: '/auth/link/abc',
        hostname: 'jukecord-0',
        env: {},
        exists: () => false,
      }),
      'no public address is set (publicUrl): this link opens through kubectl port-forward jukecord-0 8795; through an Ingress, open /auth/link/abc at its address',
    );
    assert.match(
      clusterLinkNote({
        supervisor: 'kubernetes',
        port: 8795,
        path: null,
        hostname: 'jukecord-0',
        env: {},
        exists: () => false,
      }) ?? '',
      /^no public address is set \(publicUrl\): its links carry localhost, which opens through kubectl port-forward jukecord-0 8795$/,
    );
    // In its namespace, as every line that names kubectl: the port-forward named the pod alone.
    assert.equal(
      clusterLinkNote({
        supervisor: 'kubernetes',
        port: 8795,
        path: '/auth/link/abc',
        hostname: 'jukecord-0',
        env: { POD_NAMESPACE: 'music' },
      }),
      'no public address is set (publicUrl): this link opens through kubectl -n music port-forward jukecord-0 8795; through an Ingress, open /auth/link/abc at its address',
    );
    // Outside a cluster, localhost is this machine: nothing to say.
    assert.equal(clusterLinkNote({ supervisor: 'launcher', port: 8795, path: '/auth/link/abc' }), null);
  });
});

describe('the help a message points at', () => {
  it('is asked for as it is typed where the command runs', () => {
    // The release's launcher and the front door both set JUKECORD_SUPERVISOR for the command they run.
    assert.equal(helpCommand({ JUKECORD_SUPERVISOR: 'launcher' }, 'linux'), './jukecord help');
    assert.equal(helpCommand({ JUKECORD_SUPERVISOR: 'launcher' }, 'win32'), '.\\jukecord help');
    assert.equal(helpCommand({ JUKECORD_SUPERVISOR: 'docker' }, 'linux'), './jukecord help');
    assert.equal(helpCommand({ KUBERNETES_SERVICE_HOST: '10.96.0.1' }, 'linux'), 'jukecord help');
    // A checkout: Node with the command's file.
    assert.match(helpCommand({}), /^node .*main\.ts help$/);
  });

  it('names a command in a hint as it is typed there, never a bare jukecord the host does not type', () => {
    // The front door and the release launcher: ./jukecord, as their hosts type every command.
    assert.equal(commandWord({ JUKECORD_SUPERVISOR: 'docker' }, 'linux'), './jukecord');
    assert.equal(commandWord({ JUKECORD_SUPERVISOR: 'launcher' }, 'linux'), './jukecord');
    // A pod: the image's command on the path.
    assert.equal(commandWord({ KUBERNETES_SERVICE_HOST: '10.96.0.1' }, 'linux'), 'jukecord');
    // A hint built by a command says the same, read from the environment it runs in.
    const kept = process.env.JUKECORD_SUPERVISOR;
    process.env.JUKECORD_SUPERVISOR = 'docker';
    try {
      const join = Object.values(COMMANDS).find((command) => command.name === 'join');
      assert.throws(
        () => join?.request?.({ args: ['not-an-id'], flags: new Map() } as never, {} as never),
        /see \.\/jukecord channels/,
      );
    } finally {
      if (kept === undefined) delete process.env.JUKECORD_SUPERVISOR;
      else process.env.JUKECORD_SUPERVISOR = kept;
    }
  });
});
