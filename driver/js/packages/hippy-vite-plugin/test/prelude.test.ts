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
 * The polyfills have to be in front of the entry on the dev server too.
 *
 * A device is missing the same pieces of the standard library either side of a release — no
 * `window`, no `URL` on some engines — so a project whose entry touches them starts fine from a
 * built bundle and dies on the first dev load if the prelude only applies to the build.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { hippy } from '../src/plugin.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, 'fixtures/prelude');
const PORT = 39899;

// Two markers that name each other nowhere, so finding one says the module itself was bundled.
const PRELUDE_MARKER = 'hippy-prelude-was-here';
const ENTRY_MARKER = 'hippy-entry-was-here';

test.before(() => {
  fs.mkdirSync(path.join(fixture, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(fixture, 'src/polyfill.js'),
    `global.marker = ${JSON.stringify(PRELUDE_MARKER)};\n`,
  );
  fs.writeFileSync(
    path.join(fixture, 'src/main.js'),
    `global.entry = ${JSON.stringify(ENTRY_MARKER)};\n`,
  );
});

test('a prelude declared on hippy() reaches the served entry chunk', async () => {
  const server = await createServer({
    root: fixture,
    configFile: false,
    logLevel: 'error',
    server: { host: '127.0.0.1', port: PORT, strictPort: true },
    plugins: [
      hippy({
        entry: 'src/main.js',
        bundleName: 'PreludeTest',
        prelude: [path.join(fixture, 'src/polyfill.js')],
        // The style pipeline needs the parser and has nothing to do with this.
        css: false,
      }),
    ],
  });

  try {
    await server.listen();
    const bundledDev = (server.environments.client as { bundledDev?: { memoryFiles?: { size: number } } })
      .bundledDev;
    for (let i = 0; i < 100 && !bundledDev?.memoryFiles?.size; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }

    const entry = await (await fetch(`http://127.0.0.1:${PORT}/assets/main.js`)).text();

    assert.ok(entry.includes(PRELUDE_MARKER), 'the prelude never reached the served chunk');
    assert.ok(entry.includes(ENTRY_MARKER), 'the entry never reached the served chunk');
    assert.ok(
      entry.indexOf(PRELUDE_MARKER) < entry.indexOf(ENTRY_MARKER),
      'the prelude was bundled after the entry it is supposed to precede',
    );
  } finally {
    await server.close();
  }
});

test.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
