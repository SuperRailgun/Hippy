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
 * PostCSS plugins that make a browser stylesheet legible to Hippy.
 *
 * These run before `hippyCss` compiles the result into the rule AST, and they exist because the
 * runtime's parser reads one value per property and hands it straight to native: it has no notion
 * of a cascade, of `!important`, or of a shorthand.
 */

import { expandShorthand } from './shorthand.ts';
import type { PostcssPlugin } from './types.ts';

/**
 * Give every empty custom property a placeholder value.
 *
 * Tailwind declares its variables empty (`--tw-shadow: ;`) and fills them in from a utility class.
 * `postcss-css-variables`, which is what flattens those variables away for a runtime that has
 * none, drops a declaration whose value is empty instead of substituting it.
 */
export function hippyEmptyCssVars(): PostcssPlugin {
  return {
    postcssPlugin: 'hippy-postcss-empty-css-vars',
    Root(root) {
      root.walkDecls((declaration) => {
        if (declaration.variable && declaration.value.trim() === '') {
          declaration.value = 'var(--tw-empty,/*!*/ /*!*/)';
        }
      });
    },
  };
}

/**
 * Drop `!important`.
 *
 * There is no cascade on the native side to override: the runtime matches selectors itself and
 * writes the winning value onto the node, so the flag only ever reaches the parser as noise.
 */
export function hippyRemoveImportant(): PostcssPlugin {
  return {
    postcssPlugin: 'hippy-postcss-remove-important',
    Root(root) {
      root.walkDecls((declaration) => {
        declaration.important = false;
      });
    },
  };
}

/**
 * Split every shorthand into the longhands native reads.
 *
 * `border: 1px solid red` would otherwise reach native as one string and be ignored; see
 * `shorthand.ts` for the individual expansions.
 */
export function hippyExpandShorthand(): PostcssPlugin {
  return {
    postcssPlugin: 'hippy-postcss-expand-shorthand',
    Root(root, helpers) {
      root.walkRules((rule) => {
        rule.walkDecls((declaration) => {
          const expanded = expandShorthand(declaration.prop, declaration.value);
          if (!expanded) return;

          for (const [prop, value] of Object.entries(expanded)) {
            declaration.parent?.insertBefore(declaration, helpers.postcss.decl({ prop, value }));
          }
          declaration.remove();
        });
      });
    },
  };
}

export interface HippyPostcssOptions {
  /**
   * Flatten custom properties with `postcss-css-variables`. On by default: the runtime resolves
   * no `var()`, and Tailwind's output is built almost entirely out of them.
   */
  cssVariables?: boolean | Record<string, unknown>;
  /**
   * Rewrite the space-separated `rgb(0 0 0 / 50%)` form with `postcss-color-rgb`. On by default,
   * because the runtime's colour parser only reads the comma-separated one.
   */
  colorRgb?: boolean;
}

/**
 * The chain a Tailwind stylesheet has to go through before it can be compiled for Hippy.
 *
 * Ordering matters and is the reason this is a helper rather than a list in a README: the
 * placeholder has to be in place before variables are flattened, and shorthands can only be split
 * once `var()` has been substituted into them.
 *
 * ```ts
 * css: { postcss: { plugins: [tailwindcss(), ...(await hippyPostcssPlugins())] } }
 * ```
 *
 * `tailwindcss` itself is left to the app: it needs the app's own config, and which major version
 * is in use changes the import.
 */
export async function hippyPostcssPlugins(
  options: HippyPostcssOptions = {},
): Promise<unknown[]> {
  const plugins: unknown[] = [hippyEmptyCssVars()];

  if (options.cssVariables !== false) {
    const cssVariables = await load<(options?: unknown) => unknown>(
      'postcss-css-variables',
      'flattening the custom properties Tailwind emits',
    );
    plugins.push(cssVariables(
      typeof options.cssVariables === 'object' ? options.cssVariables : undefined,
    ));
  }

  if (options.colorRgb !== false) {
    const colorRgb = await load<() => unknown>(
      'postcss-color-rgb',
      'rewriting `rgb(0 0 0 / 50%)` into the form the runtime parses',
    );
    plugins.push(colorRgb());
  }

  plugins.push(hippyRemoveImportant(), hippyExpandShorthand());
  return plugins;
}

async function load<T>(specifier: string, why: string): Promise<T> {
  try {
    const module = await import(specifier) as { default?: unknown };
    return (module.default ?? module) as T;
  } catch (err) {
    throw new Error(`@hippy/vite-plugin: \`${specifier}\` is needed for ${why}; `
      + `install it with \`npm i -D ${specifier}\` (${(err as Error).message})`);
  }
}

export {
  expandBackground,
  expandBackgroundPosition,
  expandBorder,
  expandDirectional,
  expandFlex,
  expandShorthand,
  expandTransform,
} from './shorthand.ts';
export type {
  PostcssDeclaration,
  PostcssHelpers,
  PostcssPlugin,
  PostcssRoot,
  PostcssRule,
} from './types.ts';
