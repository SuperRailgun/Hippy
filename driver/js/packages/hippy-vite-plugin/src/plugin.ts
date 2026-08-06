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
import { build as viteBuild, loadConfigFromFile } from 'vite';
import type { InlineConfig, Plugin, PluginOption, UserConfig } from 'vite';
import { buildHippy } from './build.ts';
import type { BuildResult } from './build.ts';
import { hippyServe } from './serve/index.ts';
import type { HippyServeOptions } from './serve/index.ts';
import type { HippyFramework, HippyOptions } from './types.ts';

/** Marker plugin name the build orchestrator looks for in a Vite config. */
const CONFIG_PLUGIN = 'hippy:config';

export interface HippyPluginOptions extends HippyServeOptions {
  /** Preset supplying build defaults: vendor set, extensions, CSS pipeline. */
  framework?: HippyFramework;
  /** Extra options for the production build, which `hippyBuild` reads from this same config. */
  build?: Omit<HippyOptions, 'root' | 'entry' | 'framework' | 'alias' | 'define' | 'plugins'>;
}

/**
 * Run a Hippy app from an ordinary `vite.config.ts`.
 *
 * ```ts
 * export default defineConfig({
 *   plugins: [vue({ template: { compilerOptions: HIPPY_VUE_COMPILER_OPTIONS } }), hippy({ ... })],
 * });
 * ```
 *
 * In dev this makes the Vite server serve a Hippy device (see `serve/index.ts`). For production it
 * only carries the options; the native bundles are laid out by `hippyBuild`, because native needs
 * an ordered set of bundles rather than the single app build `vite build` produces.
 */
export function hippy(options: HippyPluginOptions): PluginOption[] {
  const marker: Plugin = {
    name: CONFIG_PLUGIN,
    api: { hippy: options },
  };

  return [marker, ...hippyServe(options)];
}

export interface HippyBuildFromConfigOptions {
  /** Path to the Vite config; defaults to Vite's own lookup from `root`. */
  configFile?: string;
  root?: string;
  mode?: 'production' | 'development';
  platforms?: string[];
  sourcemap?: boolean | 'inline' | 'hidden';
}

/**
 * Build the native bundles described by a Vite config.
 *
 * The config is the same one `vite` uses for development, so aliases, `define`, and framework
 * plugins are declared once. What cannot come from it is the shape of the output: native loads a
 * vendor bundle, then the business bundle, then child bundles on demand, which is several Rolldown
 * passes rather than the single one `vite build` runs.
 */
export async function hippyBuild(
  options: HippyBuildFromConfigOptions = {},
): Promise<BuildResult> {
  const root = path.resolve(options.root ?? process.cwd());
  const mode = options.mode ?? 'production';

  const loaded = await loadConfigFromFile(
    { command: 'build', mode },
    options.configFile,
    root,
  );
  if (!loaded) {
    throw new Error(`@hippy/vite-plugin: no Vite config found from ${root}`);
  }

  const config = loaded.config as UserConfig;
  const plugins = flattenPlugins(config.plugins);
  const hippyOptions = findHippyOptions(plugins);
  if (!hippyOptions) {
    throw new Error(`@hippy/vite-plugin: ${loaded.path} does not use the \`hippy()\` plugin`);
  }

  return buildHippy({
    root: config.root ? path.resolve(root, config.root) : root,
    entry: hippyOptions.entry,
    framework: hippyOptions.framework,
    mode,
    ...hippyOptions.build,
    ...(options.platforms?.length ? { platforms: options.platforms } : {}),
    ...(options.sourcemap === undefined ? {} : { sourcemap: options.sourcemap }),
    alias: config.resolve?.alias as HippyOptions['alias'],
    define: config.define,
    css: hippyOptions.css === false ? false : (hippyOptions.build?.css ?? true),
    ...(hippyOptions.transformCss
      ? { css: { transformCss: hippyOptions.transformCss } }
      : {}),
    // Declared once on `hippy()`, so a class is spelled the same way in development and in a
    // release even though the two go through different bundles.
    ...(hippyOptions.tailwind === undefined
      ? {}
      : { tailwind: hippyOptions.tailwind }),
    // Same reasoning for the polyfills: a device is missing the same things either side of a
    // release. `build.prelude` still wins, for a project that needs the two to differ.
    ...(hippyOptions.prelude && hippyOptions.build?.prelude === undefined
      ? { prelude: hippyOptions.prelude }
      : {}),
    // Dev-only plugins would fight the library build; everything else the app declared applies.
    plugins: plugins.filter(isBuildPlugin),
    ...(config.build?.sourcemap !== undefined && options.sourcemap === undefined
      ? { sourcemap: config.build.sourcemap }
      : {}),
    ...(config.build?.minify !== undefined ? { minify: Boolean(config.build.minify) } : {}),
    ...(config.build?.assetsInlineLimit !== undefined
      ? { assetsInlineLimit: config.build.assetsInlineLimit as number }
      : {}),
    ...(config.css?.postcss ? { postcss: config.css.postcss } : {}),
  });
}

function flattenPlugins(plugins: UserConfig['plugins']): Plugin[] {
  const out: Plugin[] = [];
  const walk = (value: unknown): void => {
    if (!value) return;
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (typeof value === 'object' && 'name' in (value as Plugin)) out.push(value as Plugin);
  };
  walk(plugins);
  return out;
}

function findHippyOptions(plugins: Plugin[]): HippyPluginOptions | null {
  const marker = plugins.find(plugin => plugin.name === CONFIG_PLUGIN);
  return ((marker?.api as { hippy?: HippyPluginOptions } | undefined)?.hippy) ?? null;
}

function isBuildPlugin(plugin: Plugin): boolean {
  if (plugin.name.startsWith('hippy:')) return false;
  return plugin.apply !== 'serve';
}

/** Re-exported so a project can run a one-off Vite build with the same config if it needs to. */
export { viteBuild };
export type { InlineConfig };
