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
 * Drives the HMR dev server the way a device would: fetch the bundle, connect the socket with a
 * client id, edit a source file, and check that a patch arrives instead of a reload.
 *
 * The patch is what makes module-level HMR possible at all here, so the test asserts on its
 * substance -- that it names the changed module and is a classic script the engine could evaluate
 * -- rather than only that a message was delivered.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { createHippyDevServer } from '../src/dev/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, 'fixtures/hmr');
const outDir = path.join(fixture, 'dist-test');
const entryFile = path.join(fixture, 'src/main.js');
const featureFile = path.join(fixture, 'src/feature.js');
const PORT = 39873;

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

interface Message { type: string; data?: unknown }

async function collectUntil(
  messages: Message[],
  predicate: (messages: Message[]) => boolean,
  timeout = 30000,
): Promise<boolean> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (predicate(messages)) return true;
    await wait(50);
  }
  return false;
}

function writeFixture(): void {
  fs.rmSync(fixture, { recursive: true, force: true });
  fs.mkdirSync(path.join(fixture, 'src'), { recursive: true });
  fs.writeFileSync(featureFile, "export const greet = () => 'ORIGINAL';\n");
  fs.writeFileSync(
    entryFile,
    "import { greet } from './feature.js';\nglobal.__GREETING__ = greet();\n",
  );
}

test('rolldown-hmr pushes a module patch instead of reloading', async (t) => {
  writeFixture();

  const server = await createHippyDevServer({
    root: fixture,
    entry: 'src/main.js',
    platforms: ['android'],
    outDir: 'dist-test',
    vendor: [],
    strategy: 'rolldown-hmr',
    port: PORT,
    host: '127.0.0.1',
    minify: false,
  });

  t.after(async () => {
    await server.close();
    fs.rmSync(fixture, { recursive: true, force: true });
  });

  assert.equal(server.strategy, 'rolldown-hmr');

  // The bundle must still be a classic script: dev mode swaps scope hoisting for a module
  // registry, which is exactly the change that could have introduced ESM syntax.
  const served = await (await fetch(`${server.url}/${server.bundleName}`)).text();
  assert.doesNotMatch(served, /^\s*(?:import|export)\s/m, 'dev bundle is not a classic script');
  assert.match(served, /__rolldown_runtime__/, 'dev runtime was not injected');
  assert.doesNotMatch(served, /document\.createElement/, 'browser-only default runtime leaked in');

  const messages: Message[] = [];
  const clientId = 'hippy-test-client';
  const socket = new WebSocket(`ws://127.0.0.1:${PORT}/ws?clientId=${clientId}`);
  await new Promise<void>((resolve, reject) => {
    socket.on('open', () => resolve());
    socket.on('error', reject);
  });
  socket.on('message', raw => messages.push(JSON.parse(raw.toString()) as Message));

  // Give the engine a moment to record what this client was served.
  await wait(500);

  messages.length = 0;
  fs.writeFileSync(featureFile, "export const greet = () => 'PATCHED';\n");

  const arrived = await collectUntil(messages, m => m.some(x => x.type === 'hmr:patch'));
  assert.ok(arrived, `expected an hmr:patch, got ${JSON.stringify(messages.map(m => m.type))}`);
  assert.ok(
    !messages.some(m => m.type === 'ok'),
    'a patch should not be followed by a reload instruction',
  );

  const patch = messages.find(m => m.type === 'hmr:patch')!.data as string;
  assert.match(patch, /registerFactory/, 'patch does not register a module factory');
  assert.match(patch, /feature\.js/, 'patch does not name the changed module');
  assert.match(patch, /PATCHED/, 'patch does not carry the new code');
  assert.doesNotMatch(patch, /^\s*(?:import|export)\s/m, 'patch is not a classic script');

  socket.close();
});

test.after(() => fs.rmSync(path.join(fixture, 'dist-test'), { recursive: true, force: true }));
