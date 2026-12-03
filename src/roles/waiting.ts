/**
 * What a jukecord that waits to act on its database answers on its port meanwhile (src/main.ts, store/hold.ts): a
 * second one process a supervisor runs, or a split's core, while another jukecord acts on the database, or while its
 * own earlier connection to it, cut on the way, still holds it. A start that waits listens nowhere else yet: nothing
 * answered there, so a cluster's probes took it for a process that does not start (and ended it, to start it again),
 * and `jukecord status` said only that it was still starting.
 *
 * /healthz says it runs (it does: it waits, as it should); /readyz says it is not ready, and why, in a fixed sentence
 * (never an address: /readyz needs no login); everything else, the API's /status among it, is 503 with the same
 * sentence as the API's error, and when to ask again; a browser gets the sentence as a plain page. Its port is given
 * back as the wait ends, before the panel and the API take it, whatever is connected to it.
 */
import Fastify, { type FastifyInstance } from 'fastify';
import type { Logger } from '../log.ts';

/** Why a start waits, in the words its port answers with. */
export const WAITING_WORDS = {
  another: 'jukecord waits: another jukecord acts on its database, and only one may; it starts once that one stops',
  own: 'jukecord waits: its own earlier connection to its database still holds it (cut on the way); it starts once the database ends that connection',
} as const;

// The same in Korean, for the page a person sees (the API speaks English).
const WAITING_WORDS_KO: Readonly<Record<keyof typeof WAITING_WORDS, string>> = {
  another:
    'jukecord가 기다리는 중입니다. 다른 jukecord가 이 데이터베이스를 쓰고 있고, 한 번에 하나만 쓸 수 있습니다. 그 jukecord가 멈추면 시작합니다',
  own: 'jukecord가 기다리는 중입니다. 도중에 끊긴 이전 연결이 아직 데이터베이스를 잡고 있습니다. 데이터베이스가 그 연결을 끝내면 시작합니다',
};

// How long the answers under way get to finish once the wait is over, before every connection left is closed. Each
// answer is made at once, so this is the time for its bytes to leave.
const LET_GO_MS = 500;

// How long a request is told to wait before it asks again (Retry-After), in seconds: the start goes on within a second
// of the other's stop, and a person asking again sooner learns nothing new.
const ASK_AGAIN_S = 30;

/** The answers on the port while a start waits, served from the first wait on and closed as it ends. */
export class WaitingAnswers {
  private readonly host: string;
  private readonly port: number;
  private readonly log: Logger;
  // Why it waits now (null: it does not), read by every answer.
  private why: keyof typeof WAITING_WORDS | null = null;
  // The server, once listening (or the failure to listen, said once), while the start waits.
  private server: Promise<FastifyInstance | null> | null = null;
  // The closing of the servers let go so far: the port is free once it is over.
  private closed: Promise<void> = Promise.resolve();

  constructor(host: string, port: number, log: Logger) {
    this.host = host;
    this.port = port;
    this.log = log;
  }

  /** The start waits, for this reason (served at once the first time), or waits no more (null: the port is let go). */
  set(why: keyof typeof WAITING_WORDS | null): void {
    this.why = why;
    if (why !== null) {
      this.server ??= this.listen();
      return;
    }
    const server = this.server;
    this.server = null;
    // After whatever was let go before it, so close() waits for every one.
    this.closed = this.closed.then(async () => {
      const app = await server;
      if (!app) return;
      // Closing waits for every connection that may still send a request: a browser's spare one that never said a
      // word, a request sent by half. Node.js stops counting their time limits as it closes, so one of them kept the
      // start waiting for good, with the database held and nobody acting on it. What is left is cut.
      const cut = setTimeout(() => app.server.closeAllConnections(), LET_GO_MS);
      try {
        await app.close();
      } catch {
        // Not closed as it should be: the port is tried again by the panel and the API, which say why if it is taken.
      } finally {
        clearTimeout(cut);
      }
    });
  }

  /** Lets the port go: resolves once nothing listens there any more (the panel and the API take it next). */
  async close(): Promise<void> {
    this.set(null);
    await this.closed;
  }

  // Listens on the port the panel and the API will have. One that cannot (taken meanwhile) is said, and the wait goes
  // on without it.
  private async listen(): Promise<FastifyInstance | null> {
    const app = Fastify({ logger: false, bodyLimit: 1024 });
    // The sentence for now: a request answered as the wait ends hears the last reason.
    const words = (): string => WAITING_WORDS[this.why ?? 'another'];
    app.get('/healthz', async (_request, reply) => reply.type('text/plain').send('ok\n'));
    app.get('/readyz', async (_request, reply) =>
      reply
        .code(503)
        .header('cache-control', 'no-store')
        .send({ ready: false, discord: false, parts: {}, waiting: words() }),
    );
    // Every other path, of every method: the API's error, with when to ask again.
    app.setNotFoundHandler(async (request, reply) => {
      reply.code(503).header('retry-after', String(ASK_AGAIN_S)).header('cache-control', 'no-store');
      // Someone opening the panel in a browser: a plain page with the same sentence, as for a panel that is not built
      // (web/server.ts), in both of the panel's languages, since nothing here knows which one was chosen.
      const page =
        request.method === 'GET' &&
        String(request.headers.accept ?? '').includes('text/html') &&
        !request.url.startsWith('/api/');
      if (page)
        return reply
          .type('text/html; charset=utf-8')
          .send(
            `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>jukecord</title><p>${words()}.</p><p lang="ko">${WAITING_WORDS_KO[this.why ?? 'another']}.</p></html>`,
          );
      return reply.send({ error: { code: 'waiting', message: words() } });
    });
    try {
      await app.listen({ host: this.host, port: this.port });
      return app;
    } catch (error) {
      this.log.warn('could not answer on the port while waiting to act on the database; waiting all the same', {
        reason: error instanceof Error ? error.message : String(error),
      });
      await app.close().catch(() => {});
      return null;
    }
  }
}
