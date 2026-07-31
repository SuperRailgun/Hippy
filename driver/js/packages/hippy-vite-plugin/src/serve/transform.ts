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

import babel from '@babel/core';
import babelDynamicImport from '@babel/plugin-transform-dynamic-import';
import babelSystemJs from '@babel/plugin-transform-modules-systemjs';
import type { Plugin, ResolvedConfig } from 'vite';
import { HIPPY_CLIENT_URL } from './client.ts';

export interface ModuleTransformOptions {
  /** Compile stylesheets into the Hippy rule AST. Defaults to on. */
  css?: boolean;
  /** Applied to the CSS before it is parsed, e.g. a Tailwind class rewriter. */
  transformCss?: (css: string, id: string) => string | Promise<string>;
}

const VITE_CLIENT_SPECIFIER = /(["'])\/@vite\/client\1/g;

/**
 * Turn each module Vite serves into something a Hippy engine can execute.
 *
 * Used only when `experimental.bundledDev` is off. With bundledDev, Rolldown emits ESM chunks into
 * memory and `serve/bundled.ts` converts those on the way out instead — wrapping
 * `vite:import-analysis` during the Rolldown pass would SystemJS-encode every module *before*
 * bundling and break the graph.
 *
 * Stylesheets are not handled here; `hippyCss` covers both dev modes and the production build.
 *
 * This has to happen *after* `vite:import-analysis`, which is the hook that rewrites bare
 * specifiers to their served URLs and injects `import.meta.hot`. Vite appends that plugin after
 * every user plugin, so `enforce: 'post'` is not late enough and there is no hook that is — the
 * plugin's `transform` is wrapped in place instead.
 */
export function hippyModuleTransform(options: ModuleTransformOptions = {}): Plugin {
  let base = '/';

  return {
    name: 'hippy:module-transform',
    apply: 'serve',

    configResolved(config: ResolvedConfig) {
      base = config.base ?? '/';

      // Bundled mode converts finished chunks at serve time; leave the Rolldown graph as ESM.
      if (config.experimental?.bundledDev) return;

      const importAnalysis = config.plugins.find(plugin => plugin.name === 'vite:import-analysis');
      if (!importAnalysis) {
        throw new Error('@hippy/vite-plugin: could not find Vite\'s `vite:import-analysis` plugin, '
          + 'which this dev pipeline wraps to emit classic scripts. This usually means an '
          + 'incompatible Vite version.');
      }

      const hook = importAnalysis.transform as unknown;
      const original = typeof hook === 'function'
        ? hook
        : (hook as { handler?: unknown } | undefined)?.handler;
      if (typeof original !== 'function') {
        throw new Error('@hippy/vite-plugin: `vite:import-analysis` has no transform hook to wrap.');
      }

      const wrapped = async function (
        this: unknown,
        code: string,
        id: string,
        hookOptions?: { ssr?: boolean },
      ): Promise<unknown> {
        const result = await (original as (...args: unknown[]) => unknown)
          .call(this, code, id, hookOptions) as { code?: string; map?: unknown } | string | null;

        // Only the environment the device loads gets rewritten; an SSR or worker graph keeps ESM.
        const environment = (this as { environment?: { name?: string } })?.environment;
        if (hookOptions?.ssr || (environment && environment.name !== 'client')) return result;

        const transformed = typeof result === 'string' ? result : result?.code;
        if (transformed == null) return result;

        const output = transformed.replace(VITE_CLIENT_SPECIFIER, JSON.stringify(HIPPY_CLIENT_URL));

        const map = typeof result === 'string' ? undefined : result?.map;
        return toSystemJs(output, id, map);
      };

      if (typeof hook === 'function') {
        (importAnalysis as { transform: unknown }).transform = wrapped;
      } else {
        (importAnalysis as { transform: unknown }).transform = {
          ...(hook as object),
          handler: wrapped,
        };
      }
    },

    /** Exposed so the dev entry can point the loader at the same base the client uses. */
    api: {
      get base() {
        return base;
      },
    },
  };
}

/** Rewrite a module into the `System.register` format the device's loader understands. */
function toSystemJs(
  code: string,
  id: string,
  inputSourceMap?: unknown,
): { code: string; map: unknown } {
  const result = babel.transformSync(code, {
    babelrc: false,
    configFile: false,
    compact: false,
    filename: id,
    sourceMaps: true,
    sourceType: 'module',
    inputSourceMap: (inputSourceMap ?? undefined) as never,
    parserOpts: {
      plugins: ['importMeta', 'dynamicImport', 'topLevelAwait'],
      errorRecovery: true,
    },
    plugins: [babelDynamicImport, babelSystemJs] as never,
  });

  if (!result?.code) {
    throw new Error(`@hippy/vite-plugin: could not convert ${id} to System.register`);
  }
  return { code: result.code, map: result.map };
}
