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

import assert from 'node:assert/strict';
import test from 'node:test';
import styleParser from '@hippy/vue-next-style-parser';

const { parseCSS, translateColor } = styleParser as unknown as {
  parseCSS: (css: string, options: { source: string }) => never;
  translateColor: (value: string) => number | string;
};
import { compileHippyStyle, hippyStyleHash } from '../src/plugins/css.ts';

interface CompiledDeclaration { type: string; property: string; value: unknown }
interface CompiledRule { hash: string; selectors: string[]; declarations: CompiledDeclaration[] }

const compile = (css: string): CompiledRule[] => JSON.parse(compileHippyStyle(css, {
  parseCSS,
  translateColor,
  hash: hippyStyleHash(css),
})) as CompiledRule[];

test('compiles selectors and declarations into the runtime rule shape', () => {
  const [rule] = compile('.box { width: 100px; flex-direction: row; }');

  assert.deepEqual(rule.selectors, ['.box']);
  assert.deepEqual(
    rule.declarations.map(d => [d.property, d.value]),
    // Properties are camelised, and `@hippy/vue-next-style-parser` resolves px at build time
    // rather than shipping the unit to the runtime.
    [['width', 100], ['flexDirection', 'row']],
  );
});

test('translates colours to the integer form native expects', () => {
  const [rule] = compile('.a { color: #ff0000; background-color: rgba(0, 0, 0, 0.5); }');
  const values = Object.fromEntries(rule.declarations.map(d => [d.property, d.value]));

  // translateColor returns an unsigned 32-bit ARGB integer, not a string.
  assert.equal(typeof values.color, 'number');
  assert.equal(values.color, translateColor('#ff0000'));
  assert.equal(values.backgroundColor, translateColor('rgba(0, 0, 0, 0.5)'));
});

test('unwraps url() in background images so native gets a bare path', () => {
  const [rule] = compile('.a { background-image: url("https://example.com/a.png"); }');
  const value = rule.declarations.find(d => d.property === 'backgroundImage')!.value;

  assert.equal(value, 'https://example.com/a.png');
});

test('drops comments and keeps only declarations', () => {
  const [rule] = compile('.a { /* a note */ width: 1px; }');

  assert.equal(rule.declarations.length, 1);
  assert.equal(rule.declarations[0].type, 'declaration');
});

test('tags every rule with the chunk hash the runtime disposes by', () => {
  const css = '.a { width: 1px; } .b { height: 2px; }';
  const rules = compile(css);

  assert.equal(rules.length, 2);
  assert.ok(rules.every(r => r.hash === hippyStyleHash(css)));
});

test('style hash depends only on the source, so it is stable across builds', () => {
  assert.equal(hippyStyleHash('.a { width: 1px; }'), hippyStyleHash('.a { width: 1px; }'));
  assert.notEqual(hippyStyleHash('.a { width: 1px; }'), hippyStyleHash('.a { width: 2px; }'));
});
