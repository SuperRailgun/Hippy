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
import { CHUNK_PENDING, CHUNK_REGISTRY, GLOBAL_THIS_EXPR } from '../runtime.js';
import { writeGeneratedEntry } from './vendor.js';

/**
 * Matches `import(/* webpackChunkName: "x", customChunkPath: "y" *\/ './mod')`.
 *
 * The magic comments are webpack's, but they are what existing Hippy projects are written
 * against, so they remain the source of truth for a chunk's name and remote location.
 */
const DYNAMIC_IMPORT_RE = /import\(\s*(\/\*[\s\S]*?\*\/)?\s*['"]([^'"]+)['"]\s*\)/g;

function readMagicComment(comment, key) {
  if (!comment) return null;
  const match = new RegExp(`${key}\\s*:\\s*["']([^"']+)["']`).exec(comment);
  return match ? match[1] : null;
}

/**
 * Runtime helper injected into any module that performs a dynamic import.
 *
 * Rolldown emits only `es`, `cjs`, `iife` and `umd`, and of those only `es` and `cjs` support
 * code splitting -- neither is loadable by the Hippy engines, and there is no `system` or `amd`
 * output to fall back on. So each child bundle is standalone and publishes its namespace on a
 * global registry, and this helper fetches it through `global.dynamicLoad`, the same native entry
 * point `@hippy/hippy-dynamic-import-plugin` targets.
 */
function runtime(platform, base) {
  return `var __hippyGlobal = ${GLOBAL_THIS_EXPR};
function __hippyLoadChunk(name, customPath) {
  var registry = __hippyGlobal.${CHUNK_REGISTRY} || (__hippyGlobal.${CHUNK_REGISTRY} = {});
  if (registry[name]) return Promise.resolve(registry[name]);
  var pending = __hippyGlobal.${CHUNK_PENDING} || (__hippyGlobal.${CHUNK_PENDING} = {});
  if (pending[name]) return pending[name];
  // A per-import customChunkPath wins over the project-wide base, matching how the webpack
  // plugin lets one chunk be hosted elsewhere while the rest ship with the app.
  var url = (customPath || ${JSON.stringify(base ?? '')}) + name + '.${platform}.js';
  pending[name] = new Promise(function (resolve, reject) {
    if (typeof __hippyGlobal.dynamicLoad !== 'function') {
      reject(new Error('dynamicLoad is unavailable; this Hippy SDK cannot load child bundles'));
      return;
    }
    __hippyGlobal.dynamicLoad(url, function (error) {
      if (error) {
        delete pending[name];
        reject(error);
        return;
      }
      resolve(registry[name]);
    });
  });
  return pending[name];
}
`;
}

/**
 * Turn `import()` calls into `global.dynamicLoad` fetches of standalone child bundles.
 *
 * Child bundles discovered here are recorded into `chunks` so the caller can build each one
 * afterwards; they are only known once the importing module has been transformed.
 *
 * @param {object} options
 * @param {string} options.platform file-name suffix of the child bundles
 * @param {Map<string, {name: string, target: string}>} options.chunks collects what was found
 * @param {string} [options.base] default URL prefix for child bundles
 */
export function hippyDynamicImport({ platform, chunks, base = '' }) {
  return {
    name: 'hippy:dynamic-import',
    enforce: 'pre',
    async transform(code, id) {
      if (id.includes('/node_modules/') || !code.includes('import(')) return null;

      const matches = [...code.matchAll(DYNAMIC_IMPORT_RE)]
        .map(match => ({ match, name: readMagicComment(match[1], 'webpackChunkName') }))
        .filter(({ name }) => name);
      if (!matches.length) return null;

      const magic = new MagicString(code);
      for (const { match, name } of matches) {
        // Resolve up front: the chunk build needs an absolute entry path.
        const resolved = await this.resolve(match[2], id);
        if (!resolved) {
          this.error(`cannot resolve dynamic import ${JSON.stringify(match[2])} from ${id}`);
        }
        chunks.set(name, { name, target: resolved.id });

        const customPath = readMagicComment(match[1], 'customChunkPath') || '';
        magic.overwrite(
          match.index,
          match.index + match[0].length,
          `__hippyLoadChunk(${JSON.stringify(name)}, ${JSON.stringify(customPath)})`,
        );
      }
      magic.prepend(runtime(platform, base));

      return { code: magic.toString(), map: magic.generateMap({ hires: true, source: id }) };
    },
  };
}

/**
 * Generate the entry module for a child bundle and return its path.
 *
 * The child publishes its own namespace on the registry `__hippyLoadChunk` reads, which is how
 * the two halves meet after native has evaluated the chunk in the shared global scope.
 */
export function writeChunkEntry({ name, target, cacheDir }) {
  const code = `import * as __chunk from ${JSON.stringify(target)};\n`
    + `var __hippyGlobal = ${GLOBAL_THIS_EXPR};\n`
    + `(__hippyGlobal.${CHUNK_REGISTRY} || (__hippyGlobal.${CHUNK_REGISTRY} = {}))[${JSON.stringify(name)}] = __chunk;\n`;

  return writeGeneratedEntry(cacheDir, `chunk-${name}.js`, code);
}
