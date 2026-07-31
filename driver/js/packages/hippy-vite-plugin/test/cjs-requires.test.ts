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
import { describe, it } from 'node:test';
import { hippyRewriteCjsRequires } from '../src/plugins/cjs-requires.ts';

describe('hippyRewriteCjsRequires', () => {
  it('rewrites bare require() of a registry external into the global lookup', () => {
    const plugin = hippyRewriteCjsRequires({
      '@hippy/vue-next': '(0,eval)("this")["hippyVueBase"]["@hippy/vue-next"]',
    });
    const bundle = {
      'index.js': {
        type: 'chunk',
        fileName: 'index.js',
        code: 'var n=require("@hippy/vue-next");n.Native;',
      },
    };

    const hook = plugin.generateBundle;
    assert.equal(typeof hook, 'function');
    (hook as Function).call({} as never, {}, bundle);

    assert.equal(
      bundle['index.js'].code,
      'var n=((0,eval)("this")["hippyVueBase"]["@hippy/vue-next"]);n.Native;',
    );
  });

  it('ignores absolute-path shared-module keys', () => {
    const plugin = hippyRewriteCjsRequires({
      '/abs/src/util.ts': '(0,eval)("this")["hippyShared"]["src/util.ts"]',
    });
    const bundle = {
      'index.js': {
        type: 'chunk',
        fileName: 'index.js',
        code: 'require("/abs/src/util.ts")',
      },
    };

    (plugin.generateBundle as Function).call({} as never, {}, bundle);
    assert.equal(bundle['index.js'].code, 'require("/abs/src/util.ts")');
  });
});
