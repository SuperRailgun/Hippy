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
import { hippy, hippyPostcssPlugins, HIPPY_VUE_COMPILER_OPTIONS } from '@hippy/vite-plugin';
import vue from '@vitejs/plugin-vue';
import tailwindcss from 'tailwindcss';
import { defineConfig } from 'vite';

const demoDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Prefer the packages built in this repo, as the webpack configs do.
 *
 * Each alias names the ESM build rather than the package directory: in development Vite serves an
 * aliased path straight from disk instead of pre-bundling it, so pointing at a CommonJS entry
 * would hand the engine an `exports` reference it cannot resolve.
 */
function localPackageAliases() {
  const aliases = {};
  const candidates = {
    '@hippy/vue-next': '../../packages/hippy-vue-next/dist/index.esm.js',
    '@vue/runtime-core':
      '../../packages/hippy-vue-next/node_modules/@vue/runtime-core/dist/runtime-core.esm-bundler.js',
  };

  for (const [specifier, relative] of Object.entries(candidates)) {
    const target = path.resolve(demoDir, relative);
    if (fs.existsSync(target)) aliases[specifier] = target;
  }
  return aliases;
}

/**
 * Packages that must exist exactly once.
 *
 * Vue and Vue Router hand components to each other through `provide`/`inject`, so a second copy
 * of either makes `useRoute()` come back empty. Left alone, the dependency pre-bundler inlines
 * them into whichever dependency pulled them in -- `@hippy/vue-router-next-history` is CommonJS
 * and ends up with private copies of both Vue Router and `@hippy/vue-next`. Naming them here
 * makes each one its own pre-bundled entry that everything else shares.
 */
const singletons = ['vue', 'vue-router', '@vue/runtime-core', '@hippy/vue-next'];

// A device cannot reach the server on 127.0.0.1, so point both the module URLs and the HMR socket
// at an address it can resolve.
const host = process.env.DEV_HOST ?? '127.0.0.1';
const port = Number(process.env.DEV_PORT ?? 38989);

export default defineConfig({
  root: demoDir,
  server: {
    host,
    port,
    // The device connects back here for HMR, so this must be an address it can resolve.
    ws: { host },
  },
  resolve: {
    alias: {
      // Hippy only needs Vue's runtime. Vue Router is pinned to its ESM build so the CommonJS
      // copy a dependency would otherwise `require()` cannot become a second instance.
      vue: path.resolve(demoDir, 'node_modules/vue/dist/vue.runtime.esm-bundler.js'),
      'vue-router': path.resolve(demoDir, 'node_modules/vue-router/dist/vue-router.mjs'),
      src: path.resolve(demoDir, 'src'),
      ...localPackageAliases(),
    },
    dedupe: singletons,
  },
  optimizeDeps: {
    include: singletons,
  },
  define: {
    __VUE_PROD_DEVTOOLS__: false,
  },
  css: {
    postcss: {
      // Tailwind first, then the chain that makes its output legible to the runtime: a placeholder
      // for its empty variables, then flattening, colour rewriting, `!important` removal and
      // shorthand expansion. See `hippyPostcssPlugins` for why the order is what it is.
      plugins: [tailwindcss({ config: path.resolve(demoDir, 'tailwind.config.cjs') }),
        ...(await hippyPostcssPlugins())],
    },
  },
  plugins: [
    vue({
      // Hippy nodes have no `innerHTML`, and bare text cannot be rendered outside a text element.
      template: { compilerOptions: HIPPY_VUE_COMPILER_OPTIONS },
    }),
    hippy({
      framework: 'vue-next',
      entry: 'src/main-native.ts',
      // Development registers this name so native can start the app before the entry has loaded.
      bundleName: 'Demo',
      // Tailwind's class names are not classes any engine outside a browser accepts; this renames
      // them on both sides of the bundle through `weapp-tailwindcss`.
      tailwind: true,
      build: {
        platforms: ['android', 'ios', 'ohos'],
      },
    }),
  ],
});
