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

import type { InlineConfig, PluginOption } from 'vite';
import type { HippyTailwindOptions } from './plugins/tailwind.ts';

/** A platform, optionally carrying a JS engine suffix, e.g. `android_hermes`. */
export type HippyPlatform = 'android' | 'ios' | 'ohos' | 'android_hermes' | 'ios_hermes' | (string & {});

export type HippyFramework = 'react' | 'vue' | 'vue-next';

/** Which artifact a generated Vite config produces. */
export type ArtifactKind = 'vendor' | 'index' | 'chunk' | 'shared';

export interface ChildBundle {
  /** Name from the `webpackChunkName` magic comment; also the output file name. */
  name: string;
  /** Absolute path of the dynamically imported module. */
  target: string;
}

export interface HippyCssOptions {
  /** Which modules to scan for stylesheet imports. */
  filter?: (id: string) => boolean;
  /** Applied to the CSS before it is parsed, e.g. a Tailwind class rewriter. */
  transformCss?: (css: string, id: string) => string | Promise<string>;
  /**
   * Ship `width: 220px` as the string `"220px"` rather than the number `220`. Defaults to on.
   *
   * The runtime hands a declaration to `styleOptions.beforeLoadStyle` before it drops the unit
   * itself, which is where a project scales `px` against the window width — and that hook tests
   * for a string. Resolving the unit at build time skips the adaptation silently.
   */
  preservePx?: boolean;
}

export interface HippySplitOptions {
  /**
   * Modules to extract into a shared bundle, as paths relative to `root` or bare specifiers.
   *
   * Anything listed here is built once into `shared.<platform>.js` and referenced from the
   * business bundle and every child bundle, instead of being duplicated into each.
   */
  modules: string[];
  /** Registry name on the global object. Defaults to `hippyShared`. */
  globalName?: string;
}

export interface HippyOptions {
  /** Project root; entry and output paths resolve against it. */
  root: string;
  /** Business bundle entry, relative to `root`. */
  entry: string;
  /** Preset supplying framework defaults. */
  framework?: HippyFramework;
  platforms?: HippyPlatform[];
  /** Defaults to `dist-vite`, relative to `root`. */
  outDir?: string;
  /** Defaults to `node_modules/.hippy-vite`, relative to `root`. */
  cacheDir?: string;
  mode?: 'production' | 'development';

  /** Bare specifiers to share through the vendor bundle. Defaults to the preset's. */
  vendor?: string[];
  /** Registry name for the vendor bundle. Defaults to the preset's. */
  vendorGlobal?: string;
  /** Extract modules shared between the business bundle and its child bundles. */
  split?: HippySplitOptions;

  extensions?: string[];
  /** Per-platform `build.target` overrides. */
  targets?: Record<string, string>;
  /** Per-platform caps on `assetsInlineLimit`. */
  assetInlineLimitByPlatform?: Record<string, number>;
  /** Either shape Vite's `resolve.alias` accepts. */
  alias?: Record<string, string> | { find: string | RegExp; replacement: string }[];
  define?: Record<string, unknown>;

  sourcemap?: boolean | 'inline' | 'hidden';
  minify?: boolean;
  assetsInlineLimit?: number;
  /** Output file name of the business bundle. Defaults to `index.bundle` in dev. */
  bundleName?: string;
  /** URL prefix for hosted child bundles. */
  base?: string;
  /** Specifiers imported before the entry, for engine polyfills. */
  prelude?: string[];
  /** Compile stylesheets into the rule AST the Hippy runtime reads. */
  css?: boolean | HippyCssOptions;
  /**
   * Rename Tailwind's utility classes into a spelling the engine accepts, on both sides of the
   * bundle. Needs `weapp-tailwindcss`; see `plugins/tailwind.ts`.
   */
  tailwind?: boolean | HippyTailwindOptions;
  /** Passed through to Vite's `css.postcss`. */
  postcss?: unknown;
  plugins?: PluginOption[];
  oxc?: Record<string, unknown>;
  logLevel?: InlineConfig['logLevel'];

  /** Last-chance hook over each generated Vite config. */
  configure?: (config: InlineConfig, context: ArtifactContext) => InlineConfig;
}

export interface ArtifactContext {
  kind: ArtifactKind;
  platform: HippyPlatform;
  chunk?: ChildBundle;
}

/** Injected into dev builds so the running app can talk back to the dev server. */
export interface DevClientOptions {
  url: string;
  startDelay?: number;
  /** `live-reload` restarts the app; `hmr` applies patches in place. */
  mode?: 'live-reload' | 'hmr';
}

/** User options normalised once, so every artifact config derives from the same shape. */
export interface ResolvedHippyOptions {
  root: string;
  mode: 'production' | 'development';
  isDev: boolean;
  entry: string;
  platforms: HippyPlatform[];
  outDir: string;
  cacheDir: string;
  vendor: string[];
  vendorGlobal: string;
  split: Required<HippySplitOptions> | null;
  extensions: string[];
  targets: Record<string, string>;
  assetInlineLimitByPlatform: Record<string, number>;
  alias: Record<string, string> | { find: string | RegExp; replacement: string }[];
  define: Record<string, unknown>;
  sourcemap: boolean | 'inline' | 'hidden';
  minify: boolean;
  assetsInlineLimit: number;
  bundleName: string | null;
  base: string;
  prelude: string[];
  css: boolean | HippyCssOptions;
  tailwind: boolean | HippyTailwindOptions;
  postcss: unknown;
  plugins: PluginOption[];
  oxc: Record<string, unknown> | undefined;
  presetPlugins: HippyPreset['plugins'];
  logLevel: InlineConfig['logLevel'];
  devClient: DevClientOptions | null;
  configure: HippyOptions['configure'];
}

export interface HippyPreset {
  vendor?: string[];
  vendorGlobal?: string;
  extensions?: string[];
  oxc?: Record<string, unknown>;
  css?: boolean | HippyCssOptions;
  prelude?: string[];
  plugins?: (resolved: ResolvedHippyOptions) => Promise<PluginOption[]>;
}

/** Result of building one platform. */
export interface PlatformBuildResult {
  platform: HippyPlatform;
  artifacts: string[];
}
