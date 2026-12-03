/**
 * What jukecord's port answers while its start waits for another jukecord (src/roles/waiting.ts), and that the port is
 * let go as the wait ends, whatever is connected to it: a connection that never said a word (a browser opens spare
 * ones) or half a request kept the start waiting for good.
 */
import assert from 'node:assert/strict';
import net from 'node:net';
import { describe, it } from 'node:test';
import { createLogger, MemorySink } from '../../src/log.ts';
import { WaitingAnswers } from '../../src/roles/waiting.ts';

// A port nothing listens on: one the system gives, let go at once.
async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as net.AddressInfo).port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// The answers of a start that waits for another jukecord, listening.
async function waiting(): Promise<{ answers: WaitingAnswers; port: number }> {
  const port = await freePort();
  const answers = new WaitingAnswers('127.0.0.1', port, createLogger({ level: 'debug', sinks: [new MemorySink()] }));
  answers.set('another');
  // Listening a moment later: asked until it answers.
  for (let tries = 0; ; tries += 1) {
    try {
      await (await fetch(`http://127.0.0.1:${port}/healthz`, { headers: { connection: 'close' } })).text();
      return { answers, port };
    } catch (error) {
      if (tries > 200) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

// A connection that sends `text` (or nothing) and is left so.
async function connection(port: number, text: string): Promise<net.Socket> {
  const socket = net.connect(port, '127.0.0.1');
  // Cut by the server in the end, which is no failure here.
  socket.on('error', () => {});
  await new Promise<void>((resolve) => socket.once('connect', () => resolve()));
  if (text) await new Promise<void>((resolve) => socket.write(text, () => resolve()));
  // Taken by the server before the wait ends.
  await new Promise((resolve) => setTimeout(resolve, 100));
  return socket;
}

describe('the port of a start that waits', () => {
  for (const [what, text] of [
    ['a connection that never said a word', ''],
    ['half a request', 'GET /readyz HTTP/1.1\r\nHost: jukecord\r\nX-Half: '],
    ['a request whose body never came', 'POST /api/v1/x HTTP/1.1\r\nHost: jukecord\r\nContent-Length: 100\r\n\r\n{'],
  ] as const) {
    it(`is let go soon after the wait is over, with ${what} on it`, { timeout: 60_000 }, async () => {
      const { answers, port } = await waiting();
      const socket = await connection(port, text);
      try {
        // Ten seconds for what takes half of one: it took for ever.
        let late: NodeJS.Timeout | undefined;
        const closed = await Promise.race([
          answers.close().then(() => true),
          new Promise<boolean>((resolve) => {
            late = setTimeout(() => resolve(false), 10_000);
          }),
        ]);
        clearTimeout(late);
        assert.ok(closed, 'the port was still held ten seconds after the wait');
        // Free for the panel and the API.
        const next = net.createServer();
        await new Promise<void>((resolve, reject) => {
          next.once('error', reject);
          next.listen(port, '127.0.0.1', () => resolve());
        });
        await new Promise((resolve) => next.close(resolve));
      } finally {
        socket.destroy();
      }
    });
  }

  it('lets an answer under way finish as the wait ends', async () => {
    const { answers, port } = await waiting();
    const asked = fetch(`http://127.0.0.1:${port}/readyz`);
    // The request is with the server (its connection made) before the wait ends.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const closed = answers.close();
    assert.equal((await asked).status, 503);
    await closed;
  });

  it('shows a browser a page in both languages, and everything else the API’s answer', async () => {
    const { answers, port } = await waiting();
    const at = `http://127.0.0.1:${port}`;
    // Closed after each answer, so nothing is left for the end.
    const get = (path: string, accept: string) => fetch(`${at}${path}`, { headers: { accept, connection: 'close' } });
    try {
      for (const path of ['/', '/servers/1']) {
        const page = await get(path, 'text/html,application/xhtml+xml,*/*;q=0.8');
        assert.equal(page.status, 503);
        assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
        assert.equal(page.headers.get('cache-control'), 'no-store');
        assert.ok(Number(page.headers.get('retry-after')) > 0);
        const text = await page.text();
        assert.match(text, /<p>jukecord waits: another jukecord /);
        assert.match(text, /<p lang="ko">jukecord가 기다리는 중입니다\. 다른 jukecord가 /);
      }
      // A program, and the API whoever asks: the sentence as the API's error.
      for (const [path, accept] of [
        ['/', '*/*'],
        ['/api/v1/status', 'text/html'],
      ] as const) {
        const answer = await get(path, accept);
        assert.equal(answer.status, 503);
        assert.equal(((await answer.json()) as { error: { code: string } }).error.code, 'waiting');
      }
    } finally {
      await answers.close();
    }
  });
});
