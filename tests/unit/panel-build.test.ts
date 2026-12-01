/**
 * The panel's build, run from source: none there (npm run build not run) or one older than its source. The start said
 * the panel was up and a browser met {"error":{"code":"not-found","message":"no such address: GET /"}}; it now says
 * to build it, at the start and in a plain page at /.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { panelBuildProblem } from '../../src/web/server.ts';
import { testServer } from '../support/web.ts';

// Panels of this test's own: a source (panel/src, its stylesheet) and, when asked, a build (panel/dist/index.html).
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-panel-build-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
let count = 0;
function panel(options: { built: 'none' | 'older' | 'newer'; source?: boolean }): string {
  count += 1;
  const dir = path.join(root, `panel-${count}`);
  // An hour ago and now, apart enough for any file system's clock.
  const hourAgo = new Date(Date.now() - 3_600_000);
  if (options.source !== false) {
    fs.mkdirSync(path.join(dir, 'src', 'views'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'views', 'player.ts'), 'export {};\n');
    fs.writeFileSync(path.join(dir, 'style.css'), 'body {}\n');
    if (options.built === 'newer') {
      for (const file of ['src/views/player.ts', 'style.css']) fs.utimesSync(path.join(dir, file), hourAgo, hourAgo);
    }
  }
  if (options.built !== 'none') {
    fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'dist', 'index.html'), '<!doctype html><title>jukecord</title>\n');
    if (options.built === 'older') fs.utimesSync(path.join(dir, 'dist', 'index.html'), hourAgo, hourAgo);
  }
  return path.join(dir, 'dist');
}

describe("the panel's build", () => {
  it('is served when it is there and at least as new as its source, or there with no source (an image, a release)', () => {
    assert.equal(panelBuildProblem(panel({ built: 'newer' })), null);
    assert.equal(panelBuildProblem(panel({ built: 'older', source: false })), null);
    assert.equal(panelBuildProblem(panel({ built: 'none' })), 'missing');
    assert.equal(panelBuildProblem(panel({ built: 'older' })), 'stale');
  });

  it('missing or older than its source, is said at the start and in a plain page at /, whatever a client accepts', async () => {
    for (const [built, words] of [
      ['none', 'the panel is not built here: run npm run build'],
      ['older', 'the panel built here is older than its source (panel/src): run npm run build'],
    ] as const) {
      const server = await testServer({ panelDir: panel({ built }) });
      try {
        assert.ok(
          server.logs.records.some((record) => record.level === 'warn' && record.msg.startsWith(words)),
          `${built}: ${JSON.stringify(server.logs.records.map((record) => record.msg))}`,
        );
        // As curl asks (any type), and as a browser does: a page, where it was a 404 in JSON.
        for (const accept of ['*/*', 'text/html,application/xhtml+xml']) {
          const page = await server.web.app.inject({ method: 'GET', url: '/', headers: { accept } });
          assert.equal(page.statusCode, 200, accept);
          assert.match(String(page.headers['content-type']), /^text\/html/);
          assert.ok(page.body.includes(words), page.body);
        }
        // The API's own addresses still answer in JSON.
        const api = await server.web.app.inject({ method: 'GET', url: '/api/v1/nothing-here' });
        assert.equal(api.statusCode, 404);
      } finally {
        await server.close();
      }
    }
  });
});
