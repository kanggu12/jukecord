/**
 * The host's own certificate authorities (JUKECORD_CA_FILE): a PEM file with one or more CA certificates, which every
 * TLS connection jukecord makes trusts besides the ones it trusts already. A database, a bus, an identity provider or a
 * directory whose certificate a private authority signed (a company's, a cluster's) then needs nothing of its own.
 *
 * They are added once, at the start, before any connection (src/main.ts, and the jukecord command's entry), to Node's
 * default list: the authorities Node ships with, the ones NODE_EXTRA_CA_CERTS adds when someone sets it, and the
 * system's when Node is told to read them. A connection given its own authority keeps it and trusts that alone, as
 * before: the database's sslrootcert, the directory's JUKECORD_LDAP_CA_FILE. Every client jukecord uses (pg, mysql2,
 * @redis/client, ldapts, openid-client through fetch, Discord's, its own requests) passes no authority of its own when
 * its own setting is absent, so it trusts the extended list (tests/unit/authorities.test.ts shows each one).
 *
 * yt-dlp and FFmpeg are programs of their own, with their own trust: this does not reach them.
 */
import { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import tls from 'node:tls';

/** The authorities of JUKECORD_CA_FILE: where they came from, and each certificate in PEM. */
export interface Authorities {
  readonly file: string;
  readonly certificates: readonly string[];
}

// One certificate in PEM: what lies between its two lines, those included.
const PEM = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;

/**
 * The certificates of a PEM text, each one Node can read, or why not: a text without one, or one that is not a
 * certificate (cut short, or something else between the lines). Anything around them (a bundle's comments) is left.
 */
export function certificatesIn(text: string): { certificates: string[] } | { problem: string } {
  const found = text.match(PEM) ?? [];
  if (found.length === 0) return { problem: 'has no certificate in PEM form (-----BEGIN CERTIFICATE-----)' };
  for (const [index, pem] of found.entries()) {
    try {
      new X509Certificate(pem);
    } catch (error) {
      return {
        problem: `has a certificate that cannot be read (the ${ordinal(index + 1)}: ${error instanceof Error ? error.message : String(error)})`,
      };
    }
  }
  return { certificates: found };
}

// The files of this machine, as src/config.ts reads them (its tests give their own).
const DISK = {
  read: (file: string) => fs.readFileSync(file, 'utf8'),
  readable: (file: string) => {
    try {
      fs.accessSync(file, fs.constants.R_OK);
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  },
  exists: (file: string) => fs.existsSync(file),
};

/**
 * Reads JUKECORD_CA_FILE as the settings do (a path from the working folder), or says what is wrong with it: a file
 * that is not there apart from one that cannot be read (its user, its mode). Nothing is trusted here; see
 * trustAuthorities.
 */
export function readAuthorities(
  file: string | null,
  cwd: string,
  files: { read(file: string): string; readable(file: string): boolean; exists?(file: string): boolean } = DISK,
): { authorities: Authorities | null; problem: string | null } {
  if (file === null) return { authorities: null, problem: null };
  const full = path.resolve(cwd, file);
  if (!files.readable(full)) {
    // Not there at all (a first start that names a file not copied in yet), or there but not readable by jukecord.
    const there = files.exists ? files.exists(full) : true;
    return { authorities: null, problem: `JUKECORD_CA_FILE: ${full} ${there ? 'cannot be read' : 'is not there'}` };
  }
  const read = certificatesIn(files.read(full));
  if ('problem' in read) return { authorities: null, problem: `JUKECORD_CA_FILE: ${full} ${read.problem}` };
  return { authorities: { file: full, certificates: read.certificates }, problem: null };
}

// Node's own default list as it was before the host's authorities were added to it (see trustedInstead); null while
// none were.
let nodeOwn: string[] | null = null;

/**
 * Trusts the authorities besides Node's default list, for every TLS connection made after this, in this thread (the
 * main one: jukecord makes none in its workers). Returns how many were added.
 */
export function trustAuthorities(authorities: Authorities): number {
  // Node's own list, kept before it is changed: what a change of the host's authorities is tried with.
  nodeOwn ??= tls.getCACertificates('default');
  const current = tls.getCACertificates('default');
  // Each certificate once, however often it is asked for (the command trusts the environment's file first, and
  // `jukecord db` then what the settings name, which may be the same file).
  const known = new Set(current.map((pem) => pem.trim()));
  const added = authorities.certificates.filter((pem) => !known.has(pem.trim()));
  if (added.length > 0) tls.setDefaultCACertificates([...current, ...added]);
  return added.length;
}

/**
 * What a TLS connection trusts with these authorities of the host's in place of the ones in use: Node's own list
 * (without the host's added at the start) and these. A change of JUKECORD_CA_FILE is tried with it before it is
 * saved, as the next start would trust (src/settings/service.ts).
 */
export function trustedInstead(certificates: readonly string[]): string[] {
  return [...(nodeOwn ?? tls.getCACertificates('default')), ...certificates];
}

// The codes Node gives a certificate it cannot trace to an authority it trusts: the failures JUKECORD_CA_FILE answers
// (an expired certificate, or one made out to another name, is another matter, and is said as it is).
const NO_AUTHORITY = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
]);

// Node's own advice for such a certificate (Node 23.8 and later add it to the message): a flag of Node's, which a host
// of jukecord does not pass; the setting that does the same is said in its place.
const NODE_ADVICE = /; if the root CA is installed locally, try running Node\.js with --use-system-ca/g;

/** Whether an error, or one that caused it (fetch's "fetch failed" wraps the TLS error), is such a certificate. */
export function untrustedAuthority(error: unknown): boolean {
  // Down the causes, a few deep at most: a wrapper's wrapper is as far as any client goes.
  let at: unknown = error;
  for (let depth = 0; at instanceof Error && depth < 5; depth += 1) {
    const code = (at as Error & { code?: unknown }).code;
    if (typeof code === 'string' && NO_AUTHORITY.has(code)) return true;
    at = at.cause;
  }
  return false;
}

/** A failure's words without Node's advice to run it with --use-system-ca. */
export function withoutNodeAdvice(text: string): string {
  return text.replace(NODE_ADVICE, '');
}

/**
 * A failure's words as jukecord says them: Node's advice taken out, and, for a certificate that leads to no authority
 * jukecord trusts, what to do about it in jukecord's own setting.
 */
export function withAuthorityHint(text: string, error: unknown): string {
  const plain = withoutNodeAdvice(text);
  if (!untrustedAuthority(error)) return plain;
  return `${plain}; to trust the authority that signed it, name its certificate in JUKECORD_CA_FILE`;
}

/** How the start and the self-check say it: "2 extra authorities from /run/jukecord-ca/ca.crt". */
export function describeAuthorities(authorities: Authorities | null): string {
  if (authorities === null) return "Node's own";
  const count = authorities.certificates.length;
  return `${count} extra ${count === 1 ? 'authority' : 'authorities'} from ${authorities.file}, besides Node's own`;
}

/**
 * A fetch whose TLS trusts `ca` in place of the default list, for a test of an identity provider with authorities the
 * settings page has not saved yet (the process's own fetch trusts what the start trusted, and no more). Enough of
 * fetch for openid-client and jukecord's own requests: a method, headers, a body of text, a form or bytes, an abort
 * signal; the answer read whole, and redirects not followed (none of those requests follows one).
 */
export function trustingFetch(ca: readonly string[]): typeof fetch {
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init.method ?? (input instanceof Request ? input.method : 'GET');
    const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
    // The body as bytes: text, a form (with its type when none was said), or bytes as they are.
    const raw = init.body;
    let body: Buffer | undefined;
    if (typeof raw === 'string') body = Buffer.from(raw);
    else if (raw instanceof URLSearchParams) {
      body = Buffer.from(raw.toString());
      if (!headers.has('content-type')) headers.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8');
    } else if (raw instanceof ArrayBuffer) body = Buffer.from(raw);
    else if (ArrayBuffer.isView(raw)) body = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
    else if (raw !== undefined && raw !== null) throw new TypeError('this fetch sends text, a form or bytes only');
    if (body) headers.set('content-length', String(body.length));
    const transport = url.protocol === 'https:' ? https : http;
    return await new Promise<Response>((resolve, reject) => {
      const request = transport.request(
        url,
        {
          method,
          headers: Object.fromEntries(headers),
          // The authorities given, for an https address only (a plain one has nothing to check).
          ...(url.protocol === 'https:' ? { ca: [...ca] } : {}),
          ...(init.signal ? { signal: init.signal } : {}),
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('error', reject);
          response.on('end', () => {
            const answer = new Headers();
            for (const [name, value] of Object.entries(response.headers))
              for (const one of [value ?? []].flat()) answer.append(name, one);
            const status = response.statusCode ?? 502;
            // A status that has no body (204, 205, 304) is given none.
            resolve(
              new Response([204, 205, 304].includes(status) ? null : Buffer.concat(chunks), {
                status,
                statusText: response.statusMessage ?? '',
                headers: answer,
              }),
            );
          });
        },
      );
      request.on('error', reject);
      request.end(body);
    });
  }) as typeof fetch;
}

// "first", "second" ... for the message about one certificate of several.
function ordinal(n: number): string {
  return ['first', 'second', 'third', 'fourth', 'fifth'][n - 1] ?? `${n}th`;
}
