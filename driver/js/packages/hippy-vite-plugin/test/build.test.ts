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
 * End-to-end checks: build a fixture and evaluate the result the way native would, so the
 * assertions are about behaviour rather than about the shape of the emitted text.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { buildHippy } from '../src/build.ts';
import { HIPPY_GLOBAL_STYLE_NAME } from '../src/plugins/css.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, 'fixtures/vue-css');
const outDir = path.join(fixture, 'dist-test');

/** Evaluate a bundle in a context shaped like the one Hippy's engines provide. */
function evaluate(files: string[]): Record<string, any> {
  const context = vm.createContext({});
  vm.runInContext('globalThis.global = globalThis;', context);
  context.console = { log() {}, warn() {}, error() {}, info() {} };
  for (const file of files) {
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: path.basename(file) });
  }
  return context as Record<string, any>;
}

test.before(() => fs.rmSync(outDir, { recursive: true, force: true }));

test('a stylesheet import becomes a rule AST on the runtime global', async () => {
  await buildHippy({
    root: fixture,
    entry: 'src/main.js',
    platforms: ['android'],
    outDir: 'dist-test',
    vendor: [],
    css: true,
    minify: false,
  });

  const bundleDir = path.join(outDir, 'android');
  // With no `vendor` packages there is no vendor bundle to emit, so the entry stands alone.
  const context = evaluate([path.join(bundleDir, 'index.android.js')]);

  assert.equal(context.__TEST_STARTED__, true, 'entry module did not run');

  const styles = context[HIPPY_GLOBAL_STYLE_NAME];
  assert.ok(Array.isArray(styles), `${HIPPY_GLOBAL_STYLE_NAME} was not populated`);

  // Copy out of the vm realm: its Array is a different intrinsic, which deepEqual rejects.
  const selectors = Array.from(styles.flatMap((rule: { selectors: string[] }) => rule.selectors)).sort();
  assert.deepEqual(selectors, ['.box', '.title']);

  const title = styles.find((rule: { selectors: string[] }) => rule.selectors.includes('.title'));
  const color = title.declarations.find((d: { property: string }) => d.property === 'color')!;
  assert.equal(typeof color.value, 'number', 'colour was not translated for native');
});

test('no CSS survives into the output, since native cannot apply it', async () => {
  const bundleDir = path.join(outDir, 'android');
  const emitted = fs.readdirSync(bundleDir);

  assert.equal(emitted.filter(f => f.endsWith('.css')).length, 0, `emitted CSS: ${emitted}`);
});

test('the output is a classic script with no ESM syntax', async () => {
  const code = fs.readFileSync(path.join(outDir, 'android/index.android.js'), 'utf8');

  assert.doesNotMatch(code, /^\s*(?:import|export)\s/m);
});

test.after(() => fs.rmSync(outDir, { recursive: true, force: true }));
