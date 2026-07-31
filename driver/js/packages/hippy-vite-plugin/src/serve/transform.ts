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
import {
  compileHippyStyle,
  hippyStyleHash,
  loadStyleParser,
} from '../plugins/css.ts';
import type { StyleParser } from '../plugins/css.ts';
import { HIPPY_CLIENT_URL } from './client.ts';

export interface ModuleTransformOptions {
  /** Compile stylesheets into the Hippy rule AST. Defaults to on. */
  css?: boolean;
  /** Applied to the CSS before it is parsed, e.g. a Tailwind class rewriter. */
  transformCss?: (css: string, id: string) => string | Promise<string>;
}

const VITE_CLIENT_SPECIFIER = /(["'])\/@vite\/client\1/g;
const STYLE_ID_RE = /^const __vite__id = (.+)$/m;
const STYLE_CSS_RE = /^const __vite__css = (.+)$/m;

/**
 * Turn each module Vite serves into something a Hippy engine can execute.
 *
 * Vite hands the browser ES modules; the engines have no ESM at all. So every module gets one last
 * pass on its way out: its `/@vite/client` import is pointed at the Hippy client, any stylesheet is
 * compiled into the rule AST the runtime matches against, and the whole thing is rewritten into
 * `System.register(...)` for the loader in `systemjs.ts`.
 *
 * This has to happen *after* `vite:import-analysis`, which is the hook that rewrites bare
 * specifiers to their served URLs and injects `import.meta.hot`. Vite appends that plugin after
 * every user plugin, so `enforce: 'post'` is not late enough and there is no hook that is — the
 * plugin's `transform` is wrapped in place instead. It is the one piece of Vite internals this
 * depends on, and it is checked at startup so a Vite upgrade that moves it fails loudly here
 * rather than shipping ESM to a device that cannot parse it.
 */
export function hippyModuleTransform(options: ModuleTransformOptions = {}): Plugin {
  const compileCss = options.css !== false;
  // Previous hash per stylesheet, so an edited style chunk can dispose the rules it replaces.
  const styleHashes = new Map<string, string>();
  let parser: StyleParser | null = null;
  let base = '/';

  return {
    name: 'hippy:module-transform',
    apply: 'serve',

    configResolved(config: ResolvedConfig) {
      base = config.base ?? '/';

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

        let output = transformed.replace(VITE_CLIENT_SPECIFIER, JSON.stringify(HIPPY_CLIENT_URL));

        if (compileCss && output.includes('__vite__updateStyle(')) {
          parser ??= await loadStyleParser();
          output = await compileServedStyle(output, id, parser, styleHashes, options.transformCss);
        }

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

/**
 * Replace a served stylesheet's contents with the compiled rule AST.
 *
 * Vite's dev CSS module is a small script holding the stylesheet as a string and handing it to
 * `updateStyle`. Rewriting the two constants in place keeps Vite's HMR wiring — the self-accept and
 * the prune callback — and only changes what is being inserted.
 *
 * The id becomes the chunk hash, because that is what `@hippy/vue-next` matches against when it
 * disposes rules. When the hash changes, a removal of the previous one is injected: the module
 * re-executes on update but nothing else would ever retire the rules it inserted last time.
 */
async function compileServedStyle(
  code: string,
  id: string,
  parser: StyleParser,
  styleHashes: Map<string, string>,
  transformCss?: (css: string, id: string) => string | Promise<string>,
): Promise<string> {
  const idMatch = code.match(STYLE_ID_RE);
  const cssMatch = code.match(STYLE_CSS_RE);
  if (!idMatch || !cssMatch) return code;

  let css: string;
  try {
    css = JSON.parse(cssMatch[1]!) as string;
  } catch {
    return code;
  }

  const source = transformCss ? await transformCss(css, id) : css;
  const hash = hippyStyleHash(source);
  const rules = compileHippyStyle(source, { ...parser, hash });

  const previous = styleHashes.get(id);
  styleHashes.set(id, hash);

  let output = code
    .replace(STYLE_ID_RE, `const __vite__id = ${JSON.stringify(hash)}`)
    .replace(STYLE_CSS_RE, `const __vite__css = ${JSON.stringify(rules)}`);

  if (previous && previous !== hash) {
    output = output.replace(
      '__vite__updateStyle(',
      `__vite__removeStyle(${JSON.stringify(previous)});\n__vite__updateStyle(`,
    );
  }

  return output;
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
