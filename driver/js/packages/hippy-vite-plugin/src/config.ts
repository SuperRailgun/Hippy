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
import type { InlineConfig, PluginOption } from 'vite';
import { hippyAssets } from './plugins/assets.ts';
import { hippyAssertClassicScript } from './plugins/classic-script.ts';
import { hippyRewriteCjsRequires } from './plugins/cjs-requires.ts';
import { hippyAssertCompiledCss, hippyCss } from './plugins/css.ts';
import { createTailwindTransforms } from './plugins/tailwind.ts';
import type { TailwindTransforms } from './plugins/tailwind.ts';
import { hippyDevClient } from './plugins/dev-client.ts';
import { hippyDynamicImport, writeChunkEntry } from './plugins/dynamic-import.ts';
import { hippyPrelude } from './plugins/prelude.ts';
import { hippyUnicodeEscape } from './plugins/unicode-escape.ts';
import { writeVendorEntry } from './plugins/vendor.ts';
import { resolvePreset } from './presets/index.ts';
import { DEFAULT_SHARED_GLOBAL } from './runtime.ts';
import { collectRegistryReferences, writeSharedEntry } from './split.ts';
import { platformSuffix, resolveAssetInlineLimit, resolveTarget } from './targets.ts';
import type {
  ArtifactKind,
  ChildBundle,
  HippyCssOptions,
  HippyOptions,
  HippyPlatform,
  ResolvedHippyOptions,
} from './types.ts';

const DEFAULT_PLATFORMS: HippyPlatform[] = ['android', 'ios', 'ohos'];

/** Normalise user options once, so every per-artifact config derives from the same shape. */
export function resolveHippyOptions(options: HippyOptions): ResolvedHippyOptions {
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
    split: options.split
      ? { modules: options.split.modules, globalName: options.split.globalName ?? DEFAULT_SHARED_GLOBAL }
      : null,
    extensions: options.extensions ?? preset.extensions ?? ['.js', '.json'],
    targets: options.targets ?? {},
    assetInlineLimitByPlatform: options.assetInlineLimitByPlatform ?? {},
    alias: options.alias ?? {},
    define: options.define ?? {},
    sourcemap: options.sourcemap ?? isDev,
    minify: options.minify ?? !isDev,
    assetsInlineLimit: options.assetsInlineLimit ?? 8192,
    // The debug server serves the business bundle under a fixed name; production keeps the
    // platform-suffixed names native looks for.
    bundleName: options.bundleName ?? (isDev ? 'index.bundle' : null),
    // Prefix for child bundle URLs, when they are hosted rather than shipped with the app.
    base: options.base ?? '',
    prelude: options.prelude ?? preset.prelude ?? [],
    css: options.css ?? preset.css ?? false,
    tailwind: options.tailwind ?? false,
    postcss: options.postcss,
    plugins: options.plugins ?? [],
    oxc: options.oxc ?? preset.oxc,
    presetPlugins: preset.plugins,
    logLevel: options.logLevel ?? 'warn',
    devClient: null,
    configure: options.configure,
  };
}

export interface ArtifactRequest {
  kind: ArtifactKind;
  platform: HippyPlatform;
  /** For `index`: collects the child bundles discovered while transforming. */
  chunks?: Map<string, ChildBundle>;
  /** For `chunk`: the child bundle to build. */
  chunk?: ChildBundle;
}

/** Build the Vite config for one artifact. */
export async function createHippyViteConfig(
  resolved: ResolvedHippyOptions,
  { kind, platform, chunks, chunk }: ArtifactRequest,
): Promise<InlineConfig> {
  const suffix = platformSuffix(platform);
  const isBusiness = kind === 'index';
  const registry = collectRegistryReferences(
    resolved,
    kind === 'vendor' ? 'vendor' : kind === 'shared' ? 'shared' : 'consumer',
  );

  let entry: string;
  let fileName: string;
  if (kind === 'vendor') {
    entry = writeVendorEntry({
      modules: resolved.vendor,
      globalName: resolved.vendorGlobal,
      cacheDir: resolved.cacheDir,
    });
    fileName = `vendor.${suffix}.js`;
  } else if (kind === 'shared') {
    entry = writeSharedEntry(resolved);
    fileName = `shared.${suffix}.js`;
  } else if (kind === 'chunk') {
    entry = writeChunkEntry({ ...(chunk as ChildBundle), cacheDir: resolved.cacheDir });
    fileName = `${(chunk as ChildBundle).name}.${suffix}.js`;
  } else {
    entry = resolved.entry;
    fileName = resolved.bundleName ?? `index.${suffix}.js`;
  }

  // A project whose Vite config already declares the framework plugin (say `vue()`) would
  // otherwise get the preset's copy as well, and every SFC would be compiled twice.
  const declared = new Set(
    (resolved.plugins as { name?: string }[]).map(plugin => plugin?.name).filter(Boolean),
  );
  const framework = (resolved.presetPlugins ? await resolved.presetPlugins(resolved) : [])
    .filter(plugin => !declared.has((plugin as { name?: string })?.name));

  // One context per bundle: it is what carries the class rename map from the stylesheets to the
  // code, so the CSS and JS halves have to come from the same call.
  const tailwind = resolved.tailwind
    ? createTailwindTransforms(resolved.tailwind === true ? {} : resolved.tailwind)
    : null;
  const cssOptions = withTailwind(resolved.css, tailwind);

  const plugins: PluginOption[] = [
    ...framework,
    // Prelude and dev client only make sense in the bundle that owns the entry module.
    isBusiness && resolved.prelude.length
      ? hippyPrelude({ imports: resolved.prelude, entry: resolved.entry })
      : null,
    resolved.css ? hippyCss(cssOptions) : null,
    // Renames the class strings in the emitted code to match the selectors the CSS half rewrote.
    tailwind?.plugin ?? null,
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
    // After assets / user plugins, before unicode escape and the classic-script assert: rewrite
    // leftover CJS `require()` of registry externals into the same global lookup ESM already uses.
    Object.keys(registry.globals).length ? hippyRewriteCjsRequires(registry.globals) : null,
    hippyUnicodeEscape(),
    // A stylesheet that escaped `hippyCss` would be emitted as a CSS asset nothing on the device
    // ever loads, which is silent: the app renders unstyled rather than failing.
    resolved.css ? hippyAssertCompiledCss() : null,
    hippyAssertClassicScript(),
  ].filter(Boolean) as PluginOption[];

  const config: InlineConfig = {
    root: resolved.root,
    mode: resolved.mode,
    logLevel: resolved.logLevel,
    // There is no HTML document on the native side; `public/` only exists for the web target.
    publicDir: false,
    configFile: false,
    envDir: false as unknown as string,
    resolve: {
      extensions: resolved.extensions,
      alias: resolved.alias,
    },
    define: {
      'process.env.NODE_ENV': JSON.stringify(resolved.mode),
      __PLATFORM__: JSON.stringify(suffix),
      ...resolved.define,
    } as Record<string, string>,
    ...(resolved.oxc ? { oxc: resolved.oxc } : {}),
    ...(resolved.postcss ? { css: { postcss: resolved.postcss } } : {}),
    plugins,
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
        external: registry.external,
        output: {
          globals: registry.globals,
          assetFileNames: 'assets/[name][extname]',
        },
      },
    },
  } as InlineConfig;

  return resolved.configure ? resolved.configure(config, { kind, platform, chunk }) : config;
}

/**
 * Fold the Tailwind class rename into the CSS options.
 *
 * It goes through `transformCss` because that is the last point at which the stylesheet is still
 * text: `hippyCss` calls it immediately before parsing, so the selectors the AST carries are the
 * renamed ones. Anything the app supplied runs after, over the already-renamed CSS.
 */
function withTailwind(
  css: boolean | HippyCssOptions,
  tailwind: TailwindTransforms | null,
): HippyCssOptions {
  const options = css === true || css === false ? {} : css;
  if (!tailwind) return options;

  const own = options.transformCss;
  return {
    ...options,
    transformCss: async (source: string, id: string) => {
      const renamed = await tailwind.transformCss(source, id);
      return own ? own(renamed, id) : renamed;
    },
  };
}
