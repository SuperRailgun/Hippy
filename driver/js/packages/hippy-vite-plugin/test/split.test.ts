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
 * Splitting is only worth anything if a module used by both the business bundle and a child bundle
 * ends up compiled once. These tests build a fixture where that overlap exists and check where the
 * shared code physically landed, then run the result to confirm the pieces still link up.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { buildHippy } from '../src/build.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, 'fixtures/split');
const outDir = path.join(fixture, 'dist-test');

/** A marker that appears in any bundle carrying a copy of the shared module. */
const MARKER = 'SHARED_MODULE_MARKER';

function writeFixture(): void {
  fs.rmSync(fixture, { recursive: true, force: true });
  fs.mkdirSync(path.join(fixture, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(fixture, 'src/shared.js'),
    `export const label = ${JSON.stringify(MARKER)};\nexport const shout = () => label + '!';\n`,
  );
  fs.writeFileSync(
    path.join(fixture, 'src/lazy.js'),
    "import { shout } from './shared.js';\nexport default () => shout() + '-lazy';\n",
  );
  fs.writeFileSync(
    path.join(fixture, 'src/main.js'),
    "import { shout } from './shared.js';\n"
    + "global.__MAIN__ = shout() + '-main';\n"
    + "global.__LOAD_LAZY__ = () => import(/* webpackChunkName: \"lazy\" */ './lazy.js');\n",
  );
}

/**
 * Whether a bundle carries the shared module's code.
 *
 * Counting occurrences would be brittle -- constant folding can inline the literal more than once
 * -- so this only asks whether the code is present at all, which is the question that matters.
 */
function carriesShared(file: string): boolean {
  return fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(MARKER);
}

async function buildFixture(split: { modules: string[] } | undefined) {
  fs.rmSync(outDir, { recursive: true, force: true });
  return buildHippy({
    root: fixture,
    entry: 'src/main.js',
    platforms: ['android'],
    outDir: 'dist-test',
    vendor: [],
    minify: false,
    ...(split ? { split } : {}),
  });
}

test.before(writeFixture);
test.after(() => fs.rmSync(fixture, { recursive: true, force: true }));

test('without splitting, a module used by both bundles is compiled into each', async () => {
  await buildFixture(undefined);
  const dir = path.join(outDir, 'android');

  assert.equal(carriesShared(path.join(dir, 'index.android.js')), true);
  assert.equal(carriesShared(path.join(dir, 'lazy.android.js')), true, 'expected the duplicate copy');
  assert.equal(fs.existsSync(path.join(dir, 'shared.android.js')), false);
});

test('with splitting, the shared module is compiled once and referenced', async () => {
  const { results } = await buildFixture({ modules: ['src/shared.js'] });
  const dir = path.join(outDir, 'android');

  assert.deepEqual(results[0]!.artifacts, ['shared', 'index', 'lazy']);
  assert.equal(carriesShared(path.join(dir, 'shared.android.js')), true);
  assert.equal(carriesShared(path.join(dir, 'index.android.js')), false, 'business bundle kept a copy');
  assert.equal(carriesShared(path.join(dir, 'lazy.android.js')), false, 'child bundle kept a copy');

  // Both consumers must reach the same registry the shared bundle publishes onto.
  for (const file of ['index.android.js', 'lazy.android.js']) {
    const code = fs.readFileSync(path.join(dir, file), 'utf8');
    assert.match(code, /hippyShared/, `${file} does not read the shared registry`);
  }
});

test('the split bundles still link up at runtime', async () => {
  const dir = path.join(outDir, 'android');
  const context = vm.createContext({});
  vm.runInContext('globalThis.global = globalThis;', context);
  const logs: string[] = [];
  Object.assign(context, {
    console: { log: () => {}, warn: () => {}, error: (...a: unknown[]) => logs.push(a.join(' ')), info: () => {} },
    setTimeout,
  });

  // Stand in for native: evaluate the requested child bundle in the same global scope.
  Object.assign(context, {
    dynamicLoad: (url: string, cb: (err: Error | null) => void) => {
      try {
        const file = path.join(dir, path.basename(url));
        vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: path.basename(file) });
        cb(null);
      } catch (err) {
        cb(err as Error);
      }
    },
  });

  const run = (file: string) => vm.runInContext(
    fs.readFileSync(path.join(dir, file), 'utf8'),
    context,
    { filename: file },
  );

  run('shared.android.js');
  run('index.android.js');

  assert.equal((context as Record<string, unknown>).__MAIN__, `${MARKER}!-main`);

  const lazy = await (context as Record<string, () => Promise<{ default: () => string }>>).__LOAD_LAZY__();
  assert.equal(lazy.default(), `${MARKER}!-lazy`);
  assert.deepEqual(logs, []);
});
