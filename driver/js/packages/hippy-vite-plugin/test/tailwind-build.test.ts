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
 * Tailwind through a real build, evaluated the way native would.
 *
 * The two halves of the rename run in different phases and over different inputs -- the stylesheet
 * during `transform`, the class strings over the finished chunk -- so the only assertion that
 * means anything is that a class in the emitted code still matches a selector in the emitted rule
 * AST.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { buildHippy } from '../src/build.ts';
import { HIPPY_GLOBAL_STYLE_NAME } from '../src/plugins/css.ts';
import { hippyPostcssPlugins } from '../src/postcss/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, 'fixtures/tailwind');
const outDir = path.join(fixture, 'dist-test');

interface Rule {
  selectors: string[];
  declarations: { property: string; value: unknown }[];
}

function evaluate(file: string): Record<string, any> {
  const context = vm.createContext({});
  vm.runInContext('globalThis.global = globalThis;', context);
  context.console = { log() {}, warn() {}, error() {}, info() {} };
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: path.basename(file) });
  return context as Record<string, any>;
}

test.before(() => fs.rmSync(outDir, { recursive: true, force: true }));

test('a Tailwind class is spelled the same way in the rules and in the code', async () => {
  await buildHippy({
    root: fixture,
    entry: 'src/main.js',
    platforms: ['android'],
    outDir: 'dist-test',
    vendor: [],
    css: true,
    tailwind: true,
    // Tailwind is not run here -- the fixture is already the CSS it would emit -- but the
    // compatibility chain that follows it is what expands the shorthands below.
    postcss: { plugins: await hippyPostcssPlugins({ cssVariables: false, colorRgb: false }) },
    minify: false,
  });

  const context = evaluate(path.join(outDir, 'android/index.android.js'));
  const styles = context[HIPPY_GLOBAL_STYLE_NAME] as Rule[];
  assert.ok(Array.isArray(styles), `${HIPPY_GLOBAL_STYLE_NAME} was not populated`);

  const selectors = Array.from(styles.flatMap(rule => rule.selectors));
  // Every escape is gone, on both sides, and the two sides agree.
  assert.ok(selectors.every(selector => !selector.includes('\\')), selectors.join(', '));

  const classes: string[] = String(context.__TEST_CLASS__).split(' ');
  assert.equal(classes.length, 3);
  for (const selector of selectors) {
    assert.ok(
      classes.includes(selector.slice(1)),
      `selector ${selector} matches no class in [${classes.join(', ')}]`,
    );
  }
});

test('the shorthands native cannot read are expanded on the way through', () => {
  const context = evaluate(path.join(outDir, 'android/index.android.js'));
  const styles = context[HIPPY_GLOBAL_STYLE_NAME] as Rule[];

  const card = styles.find(rule => rule.selectors.some(selector => selector.endsWith('card')));
  assert.ok(card, 'the shorthand rule is missing');

  const properties = Array.from(card.declarations.map(declaration => declaration.property));
  for (const property of ['borderWidth', 'borderStyle', 'borderColor', 'marginTop', 'flexGrow']) {
    assert.ok(properties.includes(property), `${property} missing from [${properties.join(', ')}]`);
  }
  // The shorthand itself is gone: native would have taken it as one string.
  assert.ok(!properties.includes('border'), 'the border shorthand survived');
});

test.after(() => fs.rmSync(outDir, { recursive: true, force: true }));
