/**
 * A port for a program a test starts itself: one nothing listens on, and that nothing is given meanwhile. The port a
 * system hands out when asked for any (0) is from the range it gives every connection that goes out: let go, it could be
 * another test's a moment later, before the program listened on it, and its start was refused. Below that range on
 * Linux, macOS and Windows, only a test that picks the same number at random could take it.
 */
import net from 'node:net';

export async function freePort(): Promise<number> {
  for (;;) {
    const port = 20_000 + Math.floor(Math.random() * 10_000);
    const free = await new Promise<boolean>((resolve) => {
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
    });
    if (free) return port;
  }
}
