/**
 * The Node.js jukecord needs (src/node-version.ts): compared part by part, said in one sentence, and the same as
 * package.json's engines.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { NODE_NEEDED, nodeIsEnough, tooOld } from '../../src/node-version.ts';

describe('the Node.js jukecord needs', () => {
  it('takes 24.11 and newer, and nothing older', () => {
    for (const version of ['24.11.0', '24.11.1', 'v24.12.0', '25.0.0', '26.13.1']) assert.ok(nodeIsEnough(version));
    for (const version of ['24.10.9', '22.23.4', 'v20.19.0', '18.20.8']) assert.equal(nodeIsEnough(version), false);
  });

  it('says what it needs and what this is, in one sentence', () => {
    assert.equal(
      tooOld('v22.23.4'),
      'jukecord needs Node.js 24.11 or newer; this is Node.js 22.23.4 (https://nodejs.org)',
    );
  });

  it('needs what package.json says', () => {
    const file = fileURLToPath(new URL('../../package.json', import.meta.url));
    const engines = (JSON.parse(fs.readFileSync(file, 'utf8')) as { engines: { node: string } }).engines.node;
    // ">=24.11": the same version, without the zero patch the constant writes out.
    assert.equal(engines, `>=${NODE_NEEDED.replace(/\.0$/, '')}`);
  });
});
