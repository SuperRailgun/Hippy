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

import path from 'node:path';
import { hippyAssets } from './plugins/assets.js';
import { hippyAssertClassicScript } from './plugins/classic-script.js';
import { hippyCss } from './plugins/css.js';
import { hippyDevClient } from './plugins/dev-client.js';
import { hippyDynamicImport, writeChunkEntry } from './plugins/dynamic-import.js';
import { hippyPrelude } from './plugins/prelude.js';
import { hippyUnicodeEscape } from './plugins/unicode-escape.js';
import { hippyVendorReference, writeVendorEntry } from './plugins/vendor.js';
import { resolvePreset } from './presets/index.js';
import { platformSuffix, resolveAssetInlineLimit, resolveTarget } from './targets.js';

/**
 * @typedef {object} HippyOptions
 * @property {string} root project root; entry and output paths resolve against it
 * @property {string} entry business bundle entry, relative to `root`
 * @property {'react'|'vue'|'vue-next'} [framework] preset supplying framework defaults
 * @property {string[]} [platforms] defaults to `['android', 'ios', 'ohos']`
 * @property {string} [outDir] defaults to `dist-vite`, relative to `root`
 * @property {string[]} [vendor] bare specifiers to share; defaults to the preset's
 * @property {string} [vendorGlobal] registry name; defaults to the preset's
 * @property {Record<string, string>} [targets] per-platform build target overrides
 * @property {Record<string, string>} [alias] extra resolver aliases
 * @property {Record<string, unknown>} [define] extra compile-time constants
 * @property {boolean|'inline'|'hidden'} [sourcemap] defaults to true in dev, false in production
 * @property {boolean} [minify] defaults to true in production, false in dev
 * @property {number} [assetsInlineLimit] defaults to 8192, matching the webpack url-loader limit
 * @property {import('vite').PluginOption[]} [plugins] extra Vite plugins
 * @property {(config: import('vite').InlineConfig, ctx: object) => import('vite').InlineConfig} [configure]
 *   last-chance hook to adjust the generated Vite config
 */

const DEFAULT_PLATFORMS = ['android', 'ios', 'ohos'];

/**
 * Normalise user options once, so every per-artifact config derives from the same resolved shape.
 *
 * @param {HippyOptions} options
 */
export function resolveHippyOptions(options) {
  if (!options?.root) throw new Error('@hippy/vite-plugin: `root` is required');
  if (!options?.entry) throw new Error('@hippy/vite-plugin: `entry` is required');

  const preset = resolvePreset(options.framework);
  const root = path.resolve(options.root);
  const mode = options.mode ?? 'production';
  const isDev = mode === 'development';

  return {
    root,
    mode,
    isDev,
    entry: path.resolve(root, options.entry),
    platforms: options.platforms ?? DEFAULT_PLATFORMS,
    outDir: path.resolve(root, options.outDir ?? 'dist-vite'),
    cacheDir: path.resolve(root, options.cacheDir ?? 'node_modules/.hippy-vite'),
    vendor: options.vendor ?? preset.vendor ?? [],
    vendorGlobal: options.vendorGlobal ?? preset.vendorGlobal ?? 'hippyVendor',
    extensions: options.extensions ?? preset.extensions ?? ['.js', '.json'],
    targets: options.targets ?? {},
    alias: options.alias ?? {},
    define: options.define ?? {},
    sourcemap: options.sourcemap ?? isDev,
    minify: options.minify ?? !isDev,
    assetsInlineLimit: options.assetsInlineLimit ?? 8192,
    assetInlineLimitByPlatform: options.assetInlineLimitByPlatform ?? {},
    // The debug server serves the business bundle under a fixed name; production keeps the
    // platform-suffixed names native looks for.
    bundleName: options.bundleName ?? (isDev ? 'index.bundle' : null),
    // Prefix for child bundle URLs, when they are hosted rather than shipped with the app.
    base: options.base ?? '',
    prelude: options.prelude ?? preset.prelude ?? [],
    css: options.css ?? preset.css ?? false,
    oxc: options.oxc ?? preset.oxc,
    presetPlugins: preset.plugins,
    plugins: options.plugins ?? [],
    postcss: options.postcss,
    devClient: options.devClient ?? null,
    configure: options.configure,
    logLevel: options.logLevel ?? 'warn',
  };
}

/**
 * Build the Vite config for one artifact.
 *
 * @param {ReturnType<typeof resolveHippyOptions>} resolved
 * @param {object} artifact
 * @param {'vendor'|'index'|'chunk'} artifact.kind
 * @param {string} artifact.platform
 * @param {Map<string, {name: string, target: string}>} [artifact.chunks]
 *   passed for `index`; collects the child bundles discovered while transforming
 * @param {{name: string, target: string}} [artifact.chunk] the child bundle to build
 */
export async function createHippyViteConfig(resolved, { kind, platform, chunks, chunk }) {
  const suffix = platformSuffix(platform);
  const isVendor = kind === 'vendor';
  const vendorReference = hippyVendorReference({
    modules: resolved.vendor,
    globalName: resolved.vendorGlobal,
  });

  let entry;
  let fileName;
  if (isVendor) {
    entry = writeVendorEntry({
      modules: resolved.vendor,
      globalName: resolved.vendorGlobal,
      cacheDir: resolved.cacheDir,
    });
    fileName = `vendor.${suffix}.js`;
  } else if (kind === 'chunk') {
    entry = writeChunkEntry({ name: chunk.name, target: chunk.target, cacheDir: resolved.cacheDir });
    fileName = `${chunk.name}.${suffix}.js`;
  } else {
    entry = resolved.entry;
    fileName = resolved.bundleName ?? `index.${suffix}.js`;
  }

  const framework = resolved.presetPlugins ? await resolved.presetPlugins(resolved) : [];
  const isBusiness = kind === 'index';

  const config = {
    root: resolved.root,
    mode: resolved.mode,
    logLevel: resolved.logLevel,
    // There is no HTML document on the native side; `public/` only exists for the web target.
    publicDir: false,
    configFile: false,
    envDir: false,
    resolve: {
      extensions: resolved.extensions,
      alias: resolved.alias,
    },
    define: {
      'process.env.NODE_ENV': JSON.stringify(resolved.mode),
      __PLATFORM__: JSON.stringify(suffix),
      ...resolved.define,
    },
    ...(resolved.oxc ? { oxc: resolved.oxc } : {}),
    ...(resolved.postcss ? { css: { postcss: resolved.postcss } } : {}),
    plugins: [
      ...framework,
      // Prelude and dev client only make sense in the bundle that owns the entry module.
      isBusiness && resolved.prelude.length
        ? hippyPrelude({ imports: resolved.prelude, entry: resolved.entry })
        : null,
      resolved.css ? hippyCss(resolved.css === true ? {} : resolved.css) : null,
      // Only the business bundle discovers child bundles.
      chunks ? hippyDynamicImport({ platform: suffix, chunks, base: resolved.base }) : null,
      resolved.devClient && isBusiness
        ? hippyDevClient({ ...resolved.devClient, entry: resolved.entry })
        : null,
      hippyAssets({
        inlineLimit: resolveAssetInlineLimit(
          platform,
          resolved.assetsInlineLimit,
          resolved.assetInlineLimitByPlatform,
        ),
      }),
      ...resolved.plugins,
      hippyUnicodeEscape(),
      hippyAssertClassicScript(),
    ].filter(Boolean),
    build: {
      outDir: path.join(resolved.outDir, platform),
      emptyOutDir: false,
      target: resolveTarget(platform, resolved.targets),
      minify: resolved.minify,
      sourcemap: resolved.sourcemap,
      // Hippy has no stylesheet, so any CSS that survives to output is dead weight; the style
      // pipeline turns it into JS instead.
      cssCodeSplit: false,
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

  return resolved.configure ? resolved.configure(config, { kind, platform, chunk }) : config;
}
