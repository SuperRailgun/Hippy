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
 * The PostCSS chain that makes a browser stylesheet legible to Hippy, run through real PostCSS.
 *
 * Every case here is a value the runtime's parser would otherwise hand to native as one opaque
 * string -- the failure mode is a node that silently renders unstyled, so the assertions are on
 * the emitted declarations rather than on the plugins' internals.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import postcss from 'postcss';
import {
  expandFlex,
  expandTransform,
  hippyEmptyCssVars,
  hippyExpandShorthand,
  hippyRemoveImportant,
} from '../src/postcss/index.ts';

/** Run a stylesheet through the plugins and return the result as text. */
async function run(css: string, plugins: unknown[] = [hippyExpandShorthand()]): Promise<string> {
  const result = await postcss(plugins as never).process(css, { from: undefined });
  return result.css.replace(/\s+/g, ' ').trim();
}

describe('expanding the shorthands native cannot read', () => {
  it('splits a border into width, style and colour', async () => {
    const css = await run('.a { border: 1px solid #fff; }');

    assert.match(css, /border-width: 1px/);
    assert.match(css, /border-style: solid/);
    assert.match(css, /border-color: #fff/);
    assert.doesNotMatch(css, /border: /);
  });

  it('keeps a one-sided border on its side', async () => {
    const css = await run('.a { border-top: 2px dashed red; }');

    assert.match(css, /border-top-width: 2px/);
    assert.match(css, /border-top-style: dashed/);
    assert.match(css, /border-top-color: red/);
  });

  it('splits multi-value margin and padding into four sides', async () => {
    const css = await run('.a { margin: 2px 4px; padding: 1px 2px 3px 4px; }');

    assert.match(css, /margin-top: 2px/);
    assert.match(css, /margin-right: 4px/);
    assert.match(css, /margin-bottom: 2px/);
    assert.match(css, /margin-left: 4px/);
    assert.match(css, /padding-bottom: 3px/);
    assert.match(css, /padding-left: 4px/);
  });

  it('leaves a single-value margin alone, since the runtime already reads it', async () => {
    const css = await run('.a { margin: 10px; }');

    assert.match(css, /margin: 10px/);
    assert.doesNotMatch(css, /margin-top/);
  });

  it('splits the flex shorthand Tailwind emits', async () => {
    const css = await run('.a { flex: 1 1 0%; }');

    assert.match(css, /flex-grow: 1/);
    assert.match(css, /flex-shrink: 1/);
    // `0%` is a percentage of nothing on a node with no layout box.
    assert.match(css, /flex-basis: 0/);
    assert.doesNotMatch(css, /flex-basis: 0%/);
  });

  it('reads the flex keywords', () => {
    assert.deepEqual(expandFlex('none'), {
      'flex-grow': '0', 'flex-shrink': '0', 'flex-basis': 'auto',
    });
    assert.deepEqual(expandFlex('auto'), {
      'flex-grow': '1', 'flex-shrink': '1', 'flex-basis': 'auto',
    });
    // A bare number is what the runtime's parser already turns into a number.
    assert.equal(expandFlex('1'), null);
  });

  it('splits a background into the pieces native looks up', async () => {
    const css = await run('.a { background: #fff url(a.png) no-repeat; }');

    assert.match(css, /background-color: #fff/);
    assert.match(css, /background-image: url\(a\.png\)/);
    assert.match(css, /background-repeat: no-repeat/);
  });

  it('drops a keyword background position, which crashes the iOS image adapter', async () => {
    const css = await run('.a { background-position: 24% 70%; } .b { background-position: top left; }');

    assert.match(css, /background-position-x: 24%/);
    assert.match(css, /background-position-y: 70%/);
    // Both keywords resolve to nothing, so the declaration disappears rather than reaching native.
    assert.doesNotMatch(css, /background-position-x: top/);
    assert.doesNotMatch(css, /background-position-y: left/);
  });

  it('rewrites a multi-argument transform into single-argument functions', () => {
    assert.deepEqual(expandTransform('translate(1px, 2px)'), {
      transform: 'translateX(1px) translateY(2px)',
    });
    // Already single-argument, so it is passed through unchanged.
    assert.deepEqual(expandTransform('rotate(30deg)'), { transform: 'rotate(30deg)' });
    assert.equal(expandTransform('none'), null);
  });

  it('ignores a shorthand it cannot make sense of', async () => {
    const css = await run('.a { border: inherit; }');
    assert.match(css, /border: inherit/);
  });

  /*
   * Tailwind builds its spacing out of `calc()`. Splitting a value on every space tears the call
   * apart -- `padding: calc(0.25rem * 2)` became `padding-top: calc(0.25rem;` -- so the split has
   * to track parenthesis depth.
   */
  it('does not tear a calc() apart', async () => {
    const css = await run('.a { padding: calc(0.25rem * 2) 1px; }');

    assert.match(css, /padding-top: calc\(0\.25rem \* 2\)/);
    assert.match(css, /padding-right: 1px/);
    assert.doesNotMatch(css, /calc\(0\.25rem;/);
  });

  it('keeps a space-separated colour function in one piece', async () => {
    const css = await run('.a { border: 1px solid rgb(0 0 0 / 50%); }');

    assert.match(css, /border-width: 1px/);
    assert.match(css, /border-color: rgb\(0 0 0 \/ 50%\)/);
  });

  it('reads a transform whose argument is itself a call', () => {
    assert.deepEqual(expandTransform('translate(calc(1px + 2px), 3px)'), {
      transform: 'translateX(calc(1px + 2px)) translateY(3px)',
    });
  });
});

describe('the rest of the Hippy PostCSS chain', () => {
  it('gives Tailwind\'s empty custom properties a placeholder', async () => {
    // Left empty, `postcss-css-variables` drops the declaration rather than substituting it.
    const css = await run('.a { --tw-shadow: ; }', [hippyEmptyCssVars()]);
    assert.match(css, /--tw-shadow:\s*var\(--tw-empty/);
  });

  it('drops !important, which has no cascade to override on a device', async () => {
    const css = await run('.a { width: 1px !important; }', [hippyRemoveImportant()]);

    assert.match(css, /width: 1px/);
    assert.doesNotMatch(css, /!important/);
  });
});
