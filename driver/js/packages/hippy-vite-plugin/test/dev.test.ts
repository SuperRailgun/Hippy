/*
 * Tencent is pleased to support the open source community by making
 * Hippy available.
 *
 * Copyright (C) 2017-2026 THL A29 Limited, a Tencent company.
 * All rights reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *   http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * Drives the dev server the way a device would: connect over the WebSocket, edit a source file,
 * and check the update protocol plays out.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { createHippyDevServer } from '../src/dev/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, 'fixtures/vue-css');
const entryFile = path.join(fixture, 'src/main.js');
const outDir = path.join(fixture, 'dist-dev-test');
const PORT = 39871;

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Collect socket messages until `predicate` is satisfied or the deadline passes. */
async function collectUntil(
  messages: { type: string }[],
  predicate: (messages: { type: string }[]) => boolean,
  timeout = 20000,
): Promise<boolean> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (predicate(messages)) return true;
    await wait(25);
  }
  return false;
}

test('dev server serves the bundle and drives updates over the socket', async (t) => {
  const original = fs.readFileSync(entryFile, 'utf8');
  fs.rmSync(outDir, { recursive: true, force: true });

  const server = await createHippyDevServer({
    root: fixture,
    entry: 'src/main.js',
    platforms: ['android'],
    outDir: 'dist-dev-test',
    vendor: [],
    css: true,
    port: PORT,
    host: '127.0.0.1',
  });

  t.after(async () => {
    fs.writeFileSync(entryFile, original);
    await server.close();
    fs.rmSync(outDir, { recursive: true, force: true });
  });

  const initial = await server.rebuild({ initial: true });
  assert.ok(initial.hash, 'initial build produced no hash');

  // The dev bundle is served under the name the debug server expects.
  const response = await fetch(`${server.url}/index.bundle`);
  assert.equal(response.status, 200);
  const served = await response.text();
  assert.match(served, /__hippyDevClient__/, 'dev client was not injected into the bundle');

  // Path traversal must not escape the bundle directory.
  const escaped = await fetch(`${server.url}/../../package.json`);
  assert.equal(escaped.status, 404);

  const messages: { type: string }[] = [];
  const socket = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  await new Promise((resolve, reject) => {
    socket.on('open', resolve);
    socket.on('error', reject);
  });
  socket.on('message', raw => messages.push(JSON.parse(raw.toString())));

  // A rebuild that changes nothing should report `still-ok` rather than restart the app.
  messages.length = 0;
  await server.rebuild();
  assert.ok(
    await collectUntil(messages, m => m.some(x => x.type === 'still-ok')),
    `expected still-ok, got ${JSON.stringify(messages)}`,
  );
  assert.ok(!messages.some(m => m.type === 'ok'), 'an unchanged rebuild should not ask for a reload');

  // A real edit should produce a new hash and an `ok`, which is what makes the client reload.
  messages.length = 0;
  fs.writeFileSync(entryFile, `${original}\nglobal.__TEST_EDITED__ = true;\n`);
  const updated = await server.rebuild();
  assert.notEqual(updated.hash, initial.hash, 'hash did not change after an edit');
  assert.ok(
    await collectUntil(messages, m => m.some(x => x.type === 'ok')),
    `expected ok, got ${JSON.stringify(messages)}`,
  );
  assert.ok(messages.some(m => m.type === 'invalid'), 'client was not told a rebuild had started');

  // The edit is actually in the served bundle, not just in the hash.
  const rebuilt = await (await fetch(`${server.url}/index.bundle`)).text();
  assert.match(rebuilt, /__TEST_EDITED__/);

  socket.close();
});
