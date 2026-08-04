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
import test, { describe, it } from 'node:test';
import styleParser from '@hippy/vue-next-style-parser';

const { parseCSS, translateColor } = styleParser as unknown as {
  parseCSS: (css: string, options: { source: string }) => never;
  translateColor: (value: string) => number | string;
};
import {
  compileHippyStyle,
  hippyAssertCompiledCss,
  hippyCss,
  hippyStyleHash,
} from '../src/plugins/css.ts';

interface CompiledDeclaration { type: string; property: string; value: unknown }
interface CompiledRule { hash: string; selectors: string[]; declarations: CompiledDeclaration[] }

const compile = (css: string, preservePx = true): CompiledRule[] => JSON.parse(
  compileHippyStyle(css, {
    parseCSS,
    translateColor,
    hash: hippyStyleHash(css),
    preservePx,
  }),
) as CompiledRule[];

/** Read one declaration out of a single-rule stylesheet. */
const valueOf = (css: string, property: string, preservePx = true): unknown => compile(css, preservePx)[0]!
  .declarations.find(declaration => declaration.property === property)?.value;

test('compiles selectors and declarations into the runtime rule shape', () => {
  const [rule] = compile('.box { width: 100px; flex-direction: row; }');

  assert.deepEqual(rule.selectors, ['.box']);
  assert.deepEqual(
    rule.declarations.map(d => [d.property, d.value]),
    // Properties are camelised. The unit survives: see the px tests below.
    [['width', '100px'], ['flexDirection', 'row']],
  );
});

/*
 * The runtime hands a declaration to `styleOptions.beforeLoadStyle` before it drops the unit
 * itself, which is where a project scales `px` against the window width — and that hook tests for
 * a string. Resolving the unit here would skip the adaptation with nothing to show for it.
 */
describe('the px unit', () => {
  it('reaches the runtime as a unit, not a number', () => {
    assert.equal(valueOf('.a { width: 220px; }', 'width'), '220px');
    assert.equal(valueOf('.a { margin-top: 0.5px; }', 'marginTop'), '0.5px');
  });

  it('leaves a unitless length alone, since there is nothing to scale', () => {
    assert.equal(valueOf('.a { width: 220; }', 'width'), 220);
  });

  it('leaves rpx alone, which the runtime resolves itself', () => {
    assert.equal(valueOf('.a { width: 220rpx; }', 'width'), '220rpx');
  });

  it('does not touch a px that is part of a filename', () => {
    assert.equal(
      valueOf('.a { background-image: url(https://e.com/a-2px.png); }', 'backgroundImage'),
      'https://e.com/a-2px.png',
    );
  });

  it('keeps the unit inside a transform and a multi-value shorthand', () => {
    assert.deepEqual(valueOf('.a { transform: translateX(10px); }', 'transform'), [{ translateX: '10px' }]);
    assert.equal(valueOf('.a { margin: 10px 20px; }', 'margin'), '10px 20px');
  });

  it('can be resolved at build time for a project that wants the old behaviour', () => {
    assert.equal(valueOf('.a { width: 220px; }', 'width', false), 220);
  });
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

type TransformHook = (
  this: { error: (message: string) => never },
  code: string,
  id: string,
) => Promise<{ code: string; moduleSideEffects?: unknown } | null>
  | { code: string; moduleSideEffects?: unknown } | null;

const context = {
  error(message: string): never {
    throw new Error(message);
  },
};

describe('the style pipeline the device sees', () => {
  const [rewriteImports, compileStyles] = hippyCss();
  const markImports = rewriteImports!.transform as unknown as TransformHook;
  const compile = compileStyles!.transform as unknown as TransformHook;

  /*
   * A `.vue` file has no import statements of its own; `@vitejs/plugin-vue` emits the style one.
   * Marking has to see that output, or every component's styling silently becomes a CSS asset the
   * native side throws away.
   */
  it('marks the style import a Vue SFC compiles down to', () => {
    const code = 'import { defineComponent } from "vue";\n'
      + 'import "/src/a.vue?vue&type=style&index=0&scoped=abc123&lang.css";\n'
      + 'export default defineComponent({});\n';

    const result = markImports.call(context, code, '/src/a.vue') as { code: string };

    assert.ok(result, 'the SFC output was left unmarked');
    assert.match(result.code, /\?vue&type=style&inline&hippy&/);
  });

  it('marks a plain stylesheet import', () => {
    const result = markImports.call(
      context,
      'import "./a.css";\n',
      '/src/main.ts',
    ) as { code: string };

    assert.match(result.code, /import "\.\/a\.css\?inline&hippy"/);
  });

  it('compiles a marked stylesheet into a module that pushes rules and can be disposed', async () => {
    const result = await compile.call(
      context,
      'export default ".a { width: 1px; }"',
      '/src/a.css?inline&hippy',
    ) as { code: string; moduleSideEffects?: unknown };

    assert.match(result.code, /insertHippyStyle/);
    assert.match(result.code, /removeHippyStyle/);
    // The module exists for the call it makes, so it must survive tree-shaking.
    assert.equal(result.moduleSideEffects, 'no-treeshake');
    // `import.meta.hot` is `undefined` in a build, so the same module serves both sides.
    assert.match(result.code, /import\.meta\.hot/);
    assert.match(result.code, /selectors/);
  });

  it('rejects a stylesheet that kept Vite\'s browser CSS module', () => {
    const assertCompiled = hippyAssertCompiledCss().transform as unknown as TransformHook;

    assert.throws(
      () => assertCompiled.call(context, '__vite__updateStyle(__vite__id, __vite__css)', '/src/a.css'),
      /browser CSS pipeline/,
    );
  });
});
