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

import type { Plugin } from 'vite';
import path from 'node:path';

/**
 * Rewrite leftover `require("…")` calls for registry externals into the matching global expression.
 *
 * Vite / Rolldown already rewrites ESM imports of `external` modules through `output.globals`, but
 * a CommonJS dependency that does `require("@hippy/vue-next")` keeps that call when the module is
 * wrapped by the CJS interop helper. Native has no `require`, so those calls must become the same
 * registry lookup the ESM path already uses.
 *
 * Mutates in `generateBundle` rather than returning from `renderChunk`: Rolldown's lib-mode IIFE
 * path ignores `renderChunk` return values the same way the unicode-escape plugin discovered.
 */
export function hippyRewriteCjsRequires(globals: Record<string, string>): Plugin {
  // Absolute project paths used by `split` never appear as bare `require("…")` strings; only
  // package specifiers do. Keep those so we do not build useless regexes for `/abs/path` keys.
  const entries = Object.entries(globals).filter(([id]) => !path.isAbsolute(id));

  return {
    name: 'hippy:rewrite-cjs-requires',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      if (!entries.length) return;

      for (const file of Object.values(bundle)) {
        if (file.type !== 'chunk' || typeof file.code !== 'string') continue;
        let code = file.code;
        let changed = false;

        for (const [id, expr] of entries) {
          const pattern = new RegExp(
            `require\\(\\s*(['"])${escapeRegExp(id)}\\1\\s*\\)`,
            'g',
          );
          const next = code.replace(pattern, `(${expr})`);
          if (next !== code) {
            code = next;
            changed = true;
          }
        }

        if (changed) file.code = code;
      }
    },
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
