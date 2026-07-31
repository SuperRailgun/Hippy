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
 *
 * @param {object} options
 * @param {string[]|Set<string>} options.imports specifiers to import, in order
 * @param {string} options.entry absolute path of the entry module
 */
export function hippyPrelude({ imports, entry }) {
  const list = [...imports];

  return {
    name: 'hippy:prelude',
    enforce: 'pre',

    resolveId(id) {
      if (id === VIRTUAL_ID) return RESOLVED_VIRTUAL_ID;
      return null;
    },

    load(id) {
      if (id !== RESOLVED_VIRTUAL_ID) return null;
      return list.map(spec => `import ${JSON.stringify(spec)};`).join('\n');
    },

    transform(code, id) {
      if (!list.length || id.split('?')[0] !== entry) return null;
      const magic = new MagicString(code);
      magic.prepend(`import ${JSON.stringify(VIRTUAL_ID)};\n`);
      return { code: magic.toString(), map: magic.generateMap({ hires: true, source: id }) };
    },
  };
}
