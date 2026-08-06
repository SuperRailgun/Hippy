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

import MagicString from 'magic-string';
import type { Plugin } from 'vite';

const VIRTUAL_ID = 'virtual:hippy-prelude';
const RESOLVED_VIRTUAL_ID = `\0${VIRTUAL_ID}`;

/**
 * Import a set of polyfills before anything else in the entry.
 *
 * The Hippy engines are missing pieces of the standard library that a browser of the same
 * ECMAScript level would have -- there is no `window`, `URL`/`URLSearchParams` and
 * `AbortController` are absent on some engines, and `Promise` rejection tracking differs -- so a
 * project usually needs to prepend its own polyfills.
 *
 * Unlike `@vitejs/plugin-legacy`, which builds polyfills as a separate chunk and concatenates it,
 * these are imported from a virtual module at the top of the entry. That keeps them inside the
 * same module graph, so anything a polyfill imports is deduplicated against application code
 * instead of being bundled twice.
 */
export function hippyPrelude({
  imports,
  entry,
}: {
  imports: Iterable<string>;
  /**
   * Absolute path of the entry module.
   *
   * A function is accepted for the dev server, where the root is only known once Vite has resolved
   * its config — after the plugin has been constructed.
   */
  entry: string | (() => string);
}): Plugin {
  const list = [...imports];
  const entryPath = typeof entry === 'function' ? entry : () => entry;

  return {
    name: 'hippy:prelude',
    enforce: 'pre',

    resolveId(id: string) {
      if (id === VIRTUAL_ID) return RESOLVED_VIRTUAL_ID;
      return null;
    },

    load(id: string) {
      if (id !== RESOLVED_VIRTUAL_ID) return null;
      return list.map(spec => `import ${JSON.stringify(spec)};`).join('\n');
    },

    transform(code: string, id: string) {
      if (!list.length || id.split('?')[0] !== entryPath()) return null;
      const magic = new MagicString(code);
      magic.prepend(`import ${JSON.stringify(VIRTUAL_ID)};\n`);
      return { code: magic.toString(), map: magic.generateMap({ hires: true, source: id }) };
    },
  };
}
