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
 * Vite plugins that make Vite emit bundles runnable by the Hippy native JS engines.
 *
 * The native side (`Scope::RunScript`) evaluates every bundle as a classic script inside one
 * shared global scope. It never reads a bundler manifest, so the only things a bundle must
 * satisfy are: no ESM syntax in the output, reachable `global`, and `Hippy.register()` called
 * before native triggers `__loadInstance__`.
 */

import fs from 'node:fs';
import path from 'node:path';

/**
 * `(0, eval)('this')` is an indirect eval, which is evaluated in global scope and therefore
 * returns the real global object even when the surrounding bundle runs in strict mode. Hippy
 * guarantees a `global` binding, but the engines expose neither `window` nor `globalThis`.
 */
const GLOBAL_THIS_EXPR = '(0,eval)("this")';

/**
 * Escape every non-ASCII code unit as `\uXXXX`.
 *
 * Mirrors `unicode-loader` in the webpack setup: the bundle travels to the device over channels
 * that do not reliably preserve the charset, so anything outside ASCII is escaped at the source
 * level rather than trusted to survive transport.
 */
export function hippyUnicodeEscape() {
  return {
    name: 'hippy:unicode-escape',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        chunk.code = chunk.code.replace(
          /[\u0080-\uffff]/g,
          ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`,
        );
      }
    },
  };
}

/**
 * Generate the entry module for the shared "vendor" bundle and return its path.
 *
 * Instead of webpack's DllPlugin, every shared package is published on a single global registry
 * object keyed by its bare specifier. That keeps the split at package granularity, so there is no
 * manifest of internal module ids to keep in sync between the two builds.
 *
 * The entry is written to disk rather than served from a virtual module because Vite resolves
 * `build.lib.entry` to a real path before plugin `resolveId` hooks run.
 */
export function writeVendorEntry({ modules, globalName, cacheDir }) {
  const imports = modules
    .map((mod, i) => `import * as __m${i} from ${JSON.stringify(mod)};`)
    .join('\n');
  const entries = modules
    .map((mod, i) => `  [${JSON.stringify(mod)}]: __m${i},`)
    .join('\n');
  const code = `${imports}\n${GLOBAL_THIS_EXPR}[${JSON.stringify(globalName)}] = {\n${entries}\n};\n`;

  fs.mkdirSync(cacheDir, { recursive: true });
  const entryPath = path.join(cacheDir, 'vendor-entry.js');
  fs.writeFileSync(entryPath, code);
  return entryPath;
}

/**
 * Consume a vendor bundle from the business bundle.
 *
 * Returns the `external` predicate and `output.globals` map that redirect each shared package to
 * the registry the vendor bundle installed on the global object.
 */
export function hippyVendorReference({ modules, globalName }) {
  const globals = {};
  for (const mod of modules) {
    globals[mod] = `${GLOBAL_THIS_EXPR}[${JSON.stringify(globalName)}][${JSON.stringify(mod)}]`;
  }
  return {
    external: id => modules.includes(id),
    globals,
  };
}

const CHUNK_REGISTRY = '__hippyChunkRegistry__';
const CHUNK_PENDING = '__hippyChunkPending__';

/**
 * Matches `import(/* webpackChunkName: "x", customChunkPath: "y" *\/ './mod')`.
 *
 * The magic comments are webpack's, but they are what existing Hippy projects are written
 * against, so they stay the source of truth for the chunk name and its remote location.
 */
const DYNAMIC_IMPORT_RE = /import\(\s*(\/\*[\s\S]*?\*\/)?\s*['"]([^'"]+)['"]\s*\)/g;

function readMagicComment(comment, key) {
  if (!comment) return null;
  const match = new RegExp(`${key}\\s*:\\s*["']([^"']+)["']`).exec(comment);
  return match ? match[1] : null;
}

/**
 * Runtime helper injected into any bundle that performs a dynamic import.
 *
 * Rolldown only emits `es`, `cjs`, `iife` and `umd`, and of those only `es`/`cjs` support code
 * splitting -- neither is loadable by the Hippy engines. So chunks are built as standalone IIFE
 * bundles that publish their namespace on a global registry, and this helper fetches them through
 * `global.dynamicLoad`, the same native entry point webpack's plugin targets.
 */
function dynamicImportRuntime(platform) {
  return `
var __hippyGlobal = ${GLOBAL_THIS_EXPR};
function __hippyLoadChunk(name, customPath) {
  var registry = __hippyGlobal.${CHUNK_REGISTRY} || (__hippyGlobal.${CHUNK_REGISTRY} = {});
  if (registry[name]) return Promise.resolve(registry[name]);
  var pending = __hippyGlobal.${CHUNK_PENDING} || (__hippyGlobal.${CHUNK_PENDING} = {});
  if (pending[name]) return pending[name];
  var url = (customPath || '') + name + '.${platform}.js';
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
 * Collects the chunks it rewrote into `chunks`, so the caller can build each one afterwards.
 */
export function hippyDynamicImport({ platform, chunks }) {
  return {
    name: 'hippy:dynamic-import',
    enforce: 'pre',
    async transform(code, id) {
      if (id.includes('/node_modules/') || !code.includes('import(')) return null;

      const matches = [...code.matchAll(DYNAMIC_IMPORT_RE)]
        .map(match => ({ match, name: readMagicComment(match[1], 'webpackChunkName') }))
        .filter(({ name }) => name);
      if (!matches.length) return null;

      // Resolve up front: the chunk build needs an absolute entry, and String.replace cannot
      // await the resolver.
      const replacements = new Map();
      for (const { match, name } of matches) {
        const resolved = await this.resolve(match[2], id);
        if (!resolved) {
          this.error(`cannot resolve dynamic import ${JSON.stringify(match[2])} from ${id}`);
        }
        chunks.set(name, { name, target: resolved.id });
        const customPath = readMagicComment(match[1], 'customChunkPath') || '';
        replacements.set(match[0], `__hippyLoadChunk(${JSON.stringify(name)}, ${JSON.stringify(customPath)})`);
      }

      let rewritten = code;
      for (const [from, to] of replacements) {
        rewritten = rewritten.split(from).join(to);
      }
      return { code: `${dynamicImportRuntime(platform)}\n${rewritten}`, map: null };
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

  fs.mkdirSync(cacheDir, { recursive: true });
  const entryPath = path.join(cacheDir, `chunk-${name}.js`);
  fs.writeFileSync(entryPath, code);
  return entryPath;
}

const MIME_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
};

/**
 * Reproduce `url-loader`'s behaviour: inline small images as data URLs, emit larger ones next to
 * the bundle and reference them by relative path.
 *
 * Vite's library mode inlines every asset unconditionally, because a library has no reliable
 * public path. Hippy does have one -- native sets `__HIPPYCURDIR__` to the bundle directory and
 * resolves relative asset paths against it -- so intercept assets before Vite's own handling.
 */
export function hippyAssets({ inlineLimit = 8192, assetsDir = 'assets' } = {}) {
  const pattern = /\.(png|jpe?g|gif)$/i;
  return {
    name: 'hippy:assets',
    enforce: 'pre',
    async load(id) {
      const [filePath] = id.split('?');
      if (!pattern.test(filePath)) return null;

      const source = await fs.promises.readFile(filePath);
      const base = path.basename(filePath);
      if (source.length <= inlineLimit) {
        const mime = MIME_TYPES[path.extname(filePath).toLowerCase()];
        const dataUrl = `data:${mime};base64,${source.toString('base64')}`;
        return `export default ${JSON.stringify(dataUrl)};`;
      }

      const fileName = `${assetsDir}/${base}`;
      this.emitFile({ type: 'asset', fileName, source });
      return `export default ${JSON.stringify(fileName)};`;
    },
  };
}

/**
 * Fail the build if any ESM syntax survives into the output.
 *
 * The engines evaluate bundles as classic scripts, so a stray `import`/`export` is a runtime
 * SyntaxError on device rather than a build error. Catching it here keeps that failure at build
 * time.
 */
export function hippyAssertClassicScript() {
  return {
    name: 'hippy:assert-classic-script',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const [fileName, chunk] of Object.entries(bundle)) {
        if (chunk.type !== 'chunk') continue;
        const offending = /^\s*(?:import\s|export\s|export\{|import\{)/m.exec(chunk.code);
        if (offending) {
          this.error(`${fileName} still contains ESM syntax (${JSON.stringify(offending[0].trim())}); `
            + 'Hippy engines can only evaluate classic scripts.');
        }
      }
    },
  };
}

export { GLOBAL_THIS_EXPR };
