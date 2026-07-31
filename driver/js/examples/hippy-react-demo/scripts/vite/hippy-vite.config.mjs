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
import { fileURLToPath } from 'node:url';
import {
  hippyAssertClassicScript,
  hippyAssets,
  hippyDynamicImport,
  hippyUnicodeEscape,
  hippyVendorReference,
  writeChunkEntry,
  writeVendorEntry,
} from './hippy-vite-plugin.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const demoDir = path.resolve(scriptDir, '../..');
const cacheDir = path.join(demoDir, 'node_modules/.hippy-vite');
const pkg = JSON.parse(fs.readFileSync(path.join(demoDir, 'package.json'), 'utf8'));

/**
 * Packages shared between the vendor bundle and the business bundle.
 *
 * The webpack setup derives this set implicitly from whatever `scripts/vendor.js` pulls in; here
 * it is stated explicitly, because the split is by bare specifier rather than by module id.
 */
export const VENDOR_MODULES = ['@hippy/react', 'react'];

export const VENDOR_GLOBAL = 'hippyReactBase';

/**
 * iOS ships JavaScriptCore builds that lag behind, and Hermes has no ES6 class support, so each
 * platform/engine pair gets its own downlevel target.
 */
const TARGETS = {
  android: 'chrome57',
  ios: 'safari8',
  ohos: 'chrome57',
  android_hermes: 'chrome41',
  ios_hermes: 'chrome41',
};

function resolveAliases() {
  const aliases = {};
  // Prefer the locally built @hippy/react over the published one, matching the webpack configs.
  const hippyReactPath = path.resolve(demoDir, '../../packages/hippy-react');
  if (fs.existsSync(path.resolve(hippyReactPath, 'dist/index.js'))) {
    aliases['@hippy/react'] = path.resolve(hippyReactPath, 'dist/index.js');
  }
  return aliases;
}

/**
 * @param {object} options
 * @param {'android'|'ios'|'ohos'|'android_hermes'|'ios_hermes'} options.platform output directory / file suffix
 * @param {'vendor'|'index'|'chunk'} options.kind which artifact to build
 * @param {Map<string, {name: string, target: string}>} [options.chunks]
 *   for `index`, collects the child bundles discovered while transforming; for `chunk`, ignored
 * @param {{name: string, target: string}} [options.chunk] the child bundle to build
 */
export function createHippyConfig({ platform, kind, chunks, chunk }) {
  // Hermes variants keep the platform suffix of their base platform in the file name.
  const suffix = platform.split('_')[0];
  const vendorReference = hippyVendorReference({
    modules: VENDOR_MODULES,
    globalName: VENDOR_GLOBAL,
  });

  let entry;
  let fileName;
  if (kind === 'vendor') {
    entry = writeVendorEntry({ modules: VENDOR_MODULES, globalName: VENDOR_GLOBAL, cacheDir });
    fileName = `vendor.${suffix}.js`;
  } else if (kind === 'chunk') {
    entry = writeChunkEntry({ name: chunk.name, target: chunk.target, cacheDir });
    fileName = `${chunk.name}.${suffix}.js`;
  } else {
    entry = path.resolve(demoDir, pkg.main);
    fileName = `index.${suffix}.js`;
  }

  // Only the business bundle discovers child bundles; a child bundle that imports further
  // children is out of scope here.
  const isVendor = kind === 'vendor';

  return {
    mode: 'production',
    logLevel: 'warn',
    // There is no HTML document on the native side; `public/` only exists for the web target.
    publicDir: false,
    resolve: {
      extensions: ['.js', '.jsx', '.json'],
      alias: resolveAliases(),
    },
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
      __PLATFORM__: JSON.stringify(suffix),
    },
    oxc: {
      // Every .jsx file imports React explicitly, so keep the classic runtime.
      jsx: { runtime: 'classic' },
    },
    plugins: [
      chunks ? hippyDynamicImport({ platform: suffix, chunks }) : null,
      hippyAssets({ inlineLimit: 8192 }),
      hippyUnicodeEscape(),
      hippyAssertClassicScript(),
    ].filter(Boolean),
    build: {
      outDir: path.join(demoDir, 'dist-vite', platform),
      emptyOutDir: false,
      target: TARGETS[platform],
      minify: process.env.HIPPY_VITE_MINIFY !== 'false',
      reportCompressedSize: false,
      lib: {
        entry,
        formats: ['iife'],
        name: '__hippyEntry',
        fileName: () => fileName,
      },
      rollupOptions: {
        external: isVendor ? [] : vendorReference.external,
        output: {
          globals: isVendor ? {} : vendorReference.globals,
          assetFileNames: 'assets/[name][extname]',
        },
      },
    },
  };
}
