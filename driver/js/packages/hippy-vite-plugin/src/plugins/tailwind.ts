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
 * Tailwind support, by way of `weapp-tailwindcss`.
 *
 * Tailwind names its utilities with characters no engine outside a browser accepts in a class:
 * `w-[100px]`, `hover:bg-red-500`, `text-black/50`. Hippy's runtime matches the selector strings
 * from the compiled rule AST against a node's `class` attribute, so both sides have to agree on a
 * spelling — which is exactly what `weapp-tailwindcss` was written to do for the mini-program
 * engines, and what this reuses rather than reimplements.
 *
 * Two halves, and their order is the whole difficulty:
 *
 *  - **CSS.** `transformWxss` rewrites the selectors and records the mapping. This runs as
 *    `hippyCss`'s `transformCss` hook, immediately before the stylesheet is parsed into the AST.
 *  - **JS.** `transformJs` rewrites the class strings in the code to match. It cannot run as a
 *    `transform`, because a bundler resolves modules in parallel and a component would be rewritten
 *    before the stylesheet that names its classes had been seen. It runs over the finished chunk
 *    instead, by which point every stylesheet in it has been through the CSS half.
 */

import type { Plugin } from 'vite';

export interface HippyTailwindOptions {
  /**
   * Passed straight to `weapp-tailwindcss`'s `createContext`.
   *
   * Tailwind 4 needs `cssEntries` here — the absolute paths of the stylesheets that pull Tailwind
   * in — or it cannot know which utilities exist and nothing is renamed.
   */
  context?: Record<string, unknown>;
  /** Parser `weapp-tailwindcss` uses to find class strings in JS. Defaults to `ast-grep`. */
  jsAstTool?: 'ast-grep' | 'babel';
}

interface WeappContext {
  transformWxss: (css: string) => Promise<{ css: string }> | { css: string };
  transformJs: (
    code: string,
    options?: { jsAstTool?: string },
  ) => Promise<{ code: string; map?: unknown }> | { code: string; map?: unknown };
}

export interface TailwindTransforms {
  /** Hand to `hippyCss` as its `transformCss`; renames the selectors before they are parsed. */
  transformCss: (css: string, id: string) => Promise<string>;
  /** Renames the class strings in the emitted code to match. */
  plugin: Plugin;
}

/**
 * Build both halves over one shared `weapp-tailwindcss` context.
 *
 * The context is what carries the rename map from the stylesheets to the code, so the two halves
 * must come from a single call. One bundle, one context.
 */
export function createTailwindTransforms(
  options: HippyTailwindOptions = {},
): TailwindTransforms {
  const jsAstTool = options.jsAstTool ?? 'ast-grep';
  let context: Promise<WeappContext> | null = null;
  // Nothing to rename until a stylesheet has been through `transformWxss`.
  let sawStylesheet = false;

  const load = (): Promise<WeappContext> => {
    context ??= import('weapp-tailwindcss/core')
      .then((module) => {
        const create = (module as { createContext?: (options?: unknown) => WeappContext })
          .createContext;
        if (typeof create !== 'function') {
          throw new Error('`weapp-tailwindcss/core` exports no `createContext`');
        }
        return create(options.context);
      })
      .catch((err: Error) => {
        throw new Error('@hippy/vite-plugin: Tailwind support needs `weapp-tailwindcss`; '
          + `install it with \`npm i -D weapp-tailwindcss\` (${err.message})`);
      });
    return context;
  };

  const transformCss = async (css: string): Promise<string> => {
    const result = await (await load()).transformWxss(css);
    sawStylesheet = true;
    return result.css;
  };

  const plugin: Plugin = {
    name: 'hippy:tailwind-classes',
    enforce: 'post',

    async renderChunk(code) {
      if (!sawStylesheet) return null;
      const result = await (await load()).transformJs(code, { jsAstTool });
      if (!result?.code || result.code === code) return null;
      // The rename shifts columns, and `weapp-tailwindcss` maps against its own input rather than
      // the chunk's original sources, so the map it returns cannot be composed onto this one.
      return { code: result.code, map: null };
    },
  };

  return { transformCss, plugin };
}
