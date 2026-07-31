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

import fs from 'node:fs';
import path from 'node:path';
import { GLOBAL_THIS_EXPR } from '../runtime.js';

/**
 * Generate the entry module for the shared "vendor" bundle and return its path.
 *
 * This replaces webpack's `DllPlugin`. Rather than a manifest mapping every module path in the
 * vendor bundle to a numeric id, each shared package is published on one global registry keyed by
 * its bare specifier. The split is therefore per package instead of per module, and the two
 * builds share nothing but the registry name -- there is no generated file to keep in sync.
 *
 * The entry is written to disk rather than served from a virtual module because Vite resolves
 * `build.lib.entry` to a real path before plugin `resolveId` hooks run.
 *
 * @param {object} options
 * @param {string[]} options.modules bare specifiers to share
 * @param {string} options.globalName registry name on the global object
 * @param {string} options.cacheDir where to write the generated entry
 * @returns {string} absolute path of the generated entry
 */
export function writeVendorEntry({ modules, globalName, cacheDir }) {
  const imports = modules
    .map((mod, i) => `import * as __m${i} from ${JSON.stringify(mod)};`)
    .join('\n');
  const entries = modules
    .map((mod, i) => `  [${JSON.stringify(mod)}]: __m${i},`)
    .join('\n');
  const code = `${imports}\n${GLOBAL_THIS_EXPR}[${JSON.stringify(globalName)}] = {\n${entries}\n};\n`;

  return writeGeneratedEntry(cacheDir, 'vendor-entry.js', code);
}

/**
 * Build the `external` predicate and `output.globals` map that redirect each shared package to
 * the registry the vendor bundle installed.
 *
 * @param {object} options
 * @param {string[]} options.modules
 * @param {string} options.globalName
 */
export function hippyVendorReference({ modules, globalName }) {
  const shared = new Set(modules);
  const globals = {};
  for (const mod of modules) {
    globals[mod] = `${GLOBAL_THIS_EXPR}[${JSON.stringify(globalName)}][${JSON.stringify(mod)}]`;
  }
  return {
    external: id => shared.has(id),
    globals,
  };
}

/**
 * Write a generated entry module, skipping the write when it is unchanged.
 *
 * Watch mode reruns the whole build on every change; rewriting an identical entry would make the
 * file watcher see it as modified and loop.
 */
export function writeGeneratedEntry(cacheDir, fileName, code) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const entryPath = path.join(cacheDir, fileName);
  if (!fs.existsSync(entryPath) || fs.readFileSync(entryPath, 'utf8') !== code) {
    fs.writeFileSync(entryPath, code);
  }
  return entryPath;
}
