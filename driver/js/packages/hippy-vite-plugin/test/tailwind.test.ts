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
 * The Tailwind rename, end to end.
 *
 * The point of the pair is that both sides agree: a selector in the compiled rule AST and the
 * `class` string a component renders have to come out spelled the same way, or the runtime matches
 * nothing and the node renders unstyled.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createTailwindTransforms } from '../src/plugins/tailwind.ts';
import { compileHippyStyle, hippyStyleHash, loadStyleParser } from '../src/plugins/css.ts';

type RenderChunk = (this: unknown, code: string) => Promise<{ code: string } | null>;

const TAILWIND_CSS = '.w-\\[100px\\]{width:100px}.hover\\:bg-red-500{background-color:red}';

describe('the Tailwind class rename', () => {
  it('spells a class the same way in the stylesheet and in the code', async () => {
    const tailwind = createTailwindTransforms();

    const css = await tailwind.transformCss(TAILWIND_CSS, '/src/app.css');
    // Tailwind's own spelling is not a class any engine outside a browser accepts.
    assert.doesNotMatch(css, /\\\[|\\:/);

    const renderChunk = tailwind.plugin.renderChunk as unknown as RenderChunk;
    const chunk = await renderChunk.call({}, 'const cls = "w-[100px] hover:bg-red-500";');

    assert.ok(chunk, 'the chunk was left unrewritten');
    for (const renamed of css.matchAll(/\.([\w-]+)\s*\{/g)) {
      assert.ok(
        chunk.code.includes(renamed[1]!),
        `selector ${renamed[1]} has no matching class in the code`,
      );
    }
  });

  it('leaves the code alone until a stylesheet has been renamed', async () => {
    // The rename map is built from the CSS. Rewriting a chunk before any stylesheet has been seen
    // would rename nothing and cost a parse of every chunk.
    const tailwind = createTailwindTransforms();
    const renderChunk = tailwind.plugin.renderChunk as unknown as RenderChunk;

    assert.equal(await renderChunk.call({}, 'const cls = "w-[100px]";'), null);
  });

  it('renames the selectors before they become the rule AST the runtime matches', async () => {
    const tailwind = createTailwindTransforms();
    const css = await tailwind.transformCss(TAILWIND_CSS, '/src/app.css');

    const parser = await loadStyleParser();
    const rules = JSON.parse(compileHippyStyle(css, {
      ...parser,
      hash: hippyStyleHash(css),
    })) as { selectors: string[] }[];

    const selectors = rules.flatMap(rule => rule.selectors);
    assert.equal(selectors.length, 2);
    assert.ok(selectors.every(selector => !selector.includes('\\')), selectors.join(', '));
  });
});
