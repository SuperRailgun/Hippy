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

import crypto from 'node:crypto';
import MagicString from 'magic-string';
import type { Plugin } from 'vite';
import { GLOBAL_THIS_EXPR } from '../runtime.ts';
import type { HippyCssOptions } from '../types.ts';

/**
 * There is no stylesheet on the native side. `@hippy/vue` and `@hippy/vue-next` read a parsed
 * style AST from this global at startup and match it against the node tree themselves, so the job
 * of the bundler is to turn every stylesheet into that AST and push it here.
 */
export const HIPPY_GLOBAL_STYLE_NAME = '__HIPPY_VUE_STYLES__';

/** Style chunks the runtime should drop, keyed by the hash below. */
export const HIPPY_GLOBAL_DISPOSE_STYLE_NAME = '__HIPPY_VUE_DISPOSE_STYLES__';

const VIRTUAL_ID = 'virtual:hippy-style-inject';
const RESOLVED_VIRTUAL_ID = `\0${VIRTUAL_ID}`;

/** Query marker that routes a stylesheet through Vite's `?inline` path and then through us. */
const INLINE_QUERY = 'inline&hippy';

const STYLE_IMPORT_RE = /import\s+["'](.*\.(?:css|less|scss|sass|styl|stylus))["']/gm;
const STYLE_FILE_RE = /\.(css|less|scss|sass|styl|stylus)(\?|$)/;

export interface StyleParser {
  parseCSS: (css: string, options: { source: string }) => {
    stylesheet: { rules: StyleRule[] };
  };
  translateColor: (value: string) => number | string;
}

interface StyleRule {
  type: string;
  selectors: string[];
  declarations: { type: string; property?: string; value?: unknown }[];
}

/**
 * Identify a style chunk so the runtime can dispose exactly the rules that came from it.
 *
 * The hash has to be over the source text: `@hippy/vue-next` removes stale rules by looking up
 * this value in `__HIPPY_VUE_DISPOSE_STYLES__`, so anything derived from a build-time counter
 * would not survive a rebuild.
 */
export function hippyStyleHash(source: string): string {
  return crypto.createHash('md5').update(source).digest('hex');
}

/** Strip the `export default` wrapper Vite's `?inline` transform adds, recovering the raw CSS. */
function unwrapInlineCss(code: string): string {
  const prefix = 'export default ';
  const trimmed = code.trim();
  if (!trimmed.startsWith(prefix)) return code;
  const literal = trimmed.slice(prefix.length).replace(/;\s*$/, '');
  try {
    return JSON.parse(literal) as string;
  } catch {
    return code;
  }
}

/**
 * Stand-in for the `px` unit while the stylesheet goes through the parser.
 *
 * `@hippy/vue-next-style-parser` strips the unit off a length it recognises — `width: 220px`
 * arrives at native as the number `220`. That is a lossy step this side of the device, and it
 * takes the screen-scaling hook with it: `styleOptions.beforeLoadStyle` is handed the declaration
 * before the runtime drops the unit itself, so a project that scales `px` against the window width
 * tests for a *string* ending in `px`. Once the build has turned it into a number that test never
 * fires and the whole adaptation is silently skipped.
 *
 * So the unit is hidden from the parser and put back afterwards. Nothing is lost by shipping the
 * string: with no hook installed the runtime does the same `parseFloat` the parser would have.
 */
const PX_MARKER = '__hippypx__';
/** Only a unit directly after a digit: `220px`, not the `px` inside `220rpx` or `a-2px.png`. */
const PX_UNIT_RE = /(?<=\d)px(?![\w-])/g;
const URL_RE = /url\([^)]*\)/g;

/** Hide every `px` unit outside a `url(...)`, which can hold one as part of a filename. */
function hidePxUnits(css: string): string {
  const urls: string[] = [];
  const withoutUrls = css.replace(URL_RE, (match) => {
    urls.push(match);
    return `__hippyurl${urls.length - 1}__`;
  });

  return withoutUrls
    .replace(PX_UNIT_RE, PX_MARKER)
    .replace(/__hippyurl(\d+)__/g, (_match, index: string) => urls[Number(index)]!);
}

/** Put the units back, wherever the parser left them: a string, a transform list, an offset pair. */
function restorePxUnits(value: unknown): unknown {
  if (typeof value === 'string') return value.split(PX_MARKER).join('px');
  if (Array.isArray(value)) return value.map(restorePxUnits);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, restorePxUnits(item)]),
    );
  }
  return value;
}

/**
 * Compile CSS into the rule array `@hippy/vue`'s style matcher expects.
 *
 * The parser is `@hippy/vue-next-style-parser`, the same one the runtime uses, so selector and
 * declaration handling cannot drift between build and runtime.
 */
export function compileHippyStyle(
  css: string,
  { parseCSS, translateColor, hash, preservePx = true }: StyleParser & {
    hash: string;
    /** Keep `px` a unit rather than letting the parser resolve it. See {@link PX_MARKER}. */
    preservePx?: boolean;
  },
): string {
  const parsed = parseCSS(preservePx ? hidePxUnits(css) : css, { source: hash });

  const rules = parsed.stylesheet.rules
    .filter(rule => rule.type === 'rule')
    .map(rule => ({
      hash,
      selectors: rule.selectors,
      declarations: rule.declarations
        // Comments and at-rules carry nothing the matcher can use.
        .filter(declaration => declaration.type === 'declaration')
        .map((declaration) => {
          let value = preservePx ? restorePxUnits(declaration.value) : declaration.value;
          const property = declaration.property?.toLowerCase() ?? '';

          if (property.includes('color') && typeof value === 'string') {
            value = translateColor(value);
          }
          if (property.includes('backgroundimage') && typeof value === 'string') {
            // Native wants the bare URL, not the `url(...)` wrapper.
            value = value.replace(/url\((['"])?([^'")]*)['"]?\)/, '$2');
          }

          return { type: declaration.type, property: declaration.property, value };
        }),
    }));

  return JSON.stringify(rules);
}

/**
 * The module every compiled stylesheet imports to reach the runtime's globals.
 *
 * `@hippy/vue-next` drains `__HIPPY_VUE_STYLES__` when it rebuilds its selector map and retires
 * rules whose chunk hash appears in `__HIPPY_VUE_DISPOSE_STYLES__`; this is the only place either
 * global is written, so development and production insert styles through identical code.
 */
const STYLE_RUNTIME = `const __hippyGlobal = ${GLOBAL_THIS_EXPR};

export function insertHippyStyle(rules, hash) {
  const parsed = typeof rules === 'string' ? JSON.parse(rules) : rules;
  const current = __hippyGlobal['${HIPPY_GLOBAL_STYLE_NAME}'] || [];
  __hippyGlobal['${HIPPY_GLOBAL_STYLE_NAME}'] = current.concat(parsed);
}

export function removeHippyStyle(hash) {
  if (!hash) return;
  const current = __hippyGlobal['${HIPPY_GLOBAL_DISPOSE_STYLE_NAME}'] || [];
  __hippyGlobal['${HIPPY_GLOBAL_DISPOSE_STYLE_NAME}'] = current.concat(hash);
}
`;

/**
 * Render the module a compiled stylesheet becomes.
 *
 * Shaped after Vite's own dev CSS module: insert on execution, self-accept, and dispose on prune.
 * `import.meta.hot` is `undefined` in a build, so the HMR half is dead code there and the same
 * module serves both. `previous` is the hash this stylesheet inserted before it was edited, which
 * only exists while a dev server is running.
 */
function renderStyleModule(rules: string, hash: string, previous?: string): string {
  const dispose = previous && previous !== hash
    ? `__hippyRemoveStyle(${JSON.stringify(previous)});\n`
    : '';

  return `import { insertHippyStyle as __hippyInsertStyle, removeHippyStyle as __hippyRemoveStyle } from ${JSON.stringify(VIRTUAL_ID)};
const __hippyStyleHash = ${JSON.stringify(hash)};
const __hippyStyleRules = ${JSON.stringify(rules)};
${dispose}__hippyInsertStyle(__hippyStyleRules, __hippyStyleHash);
if (import.meta.hot) {
  import.meta.hot.accept();
  import.meta.hot.prune(() => __hippyRemoveStyle(__hippyStyleHash));
}
export default __hippyStyleRules;
`;
}

/**
 * Turn every stylesheet import into a Hippy style AST pushed onto the runtime's global.
 *
 * Runs in two passes over the module graph, mirroring how Vite itself handles CSS:
 *
 *  1. In a JS module, rewrite `import "./a.css"` into `import "./a.css?inline&hippy"`. Vue SFC
 *     style blocks are rewritten in place by adding the marker to their existing query.
 *  2. When the marked stylesheet itself is transformed, replace its contents with a module that
 *     hands the compiled AST to the runtime. By then Vite has already run PostCSS and the
 *     preprocessors, so the input is plain CSS.
 *
 * Both the dev server and the production build use these two passes, so a stylesheet reaches the
 * device the same way either side of a release.
 */
export function hippyCss(options: HippyCssOptions = {}): Plugin[] {
  const filter = options.filter
    ?? ((id: string) => !id.includes('/node_modules/')
      && /\.(vue|jsx?|tsx?|css|less|scss|sass|styl|stylus)/.test(id));

  let parser: StyleParser | null = null;
  let sourcemap = false;
  // Previous hash per stylesheet, so an edited one can retire the rules it replaces.
  const hashes = new Map<string, string>();

  /**
   * Pass 1 marks every stylesheet specifier, which is enough for the marker to be on it by the
   * time the module is resolved: a module's imports are resolved once its transforms have run.
   *
   * It has to run *after* the framework plugins, not before them. A `.vue` file has no import
   * statements of its own -- `@vitejs/plugin-vue` is what emits
   * `import "./a.vue?vue&type=style&…"` -- so a `pre` pass would only ever see the raw SFC and
   * every component's styles would fall through to Vite's browser CSS pipeline.
   */
  const rewriteImports: Plugin = {
    name: 'hippy:css-imports',
    enforce: 'post',

    configResolved(config) {
      sourcemap = Boolean(config.build?.sourcemap);
    },

    resolveId(id: string) {
      if (id === VIRTUAL_ID) return RESOLVED_VIRTUAL_ID;
      return null;
    },

    load(id: string) {
      if (id !== RESOLVED_VIRTUAL_ID) return null;
      return STYLE_RUNTIME;
    },

    transform(code: string, id: string) {
      if (id.includes(INLINE_QUERY) || !filter(id)) return null;

      // A stylesheet that reached us without the marker would be handed to the engine as CSS text,
      // which it has no way to apply. Fail loudly instead.
      if (STYLE_FILE_RE.test(id) && !id.includes('?')) {
        this.error(`${id} was not routed through the Hippy style pipeline; `
          + 'it would be emitted as CSS text, which the native side cannot use.');
      }

      if (!code.includes('import ')) return null;

      const magic = new MagicString(code);
      let count = 0;

      magic.replace(STYLE_IMPORT_RE, (_match: string, specifier: string) => {
        count += 1;

        if (specifier.includes('?')) {
          if (!specifier.includes('type=style')) {
            this.error(`unsupported style import with a query: ${specifier}`);
          }
          // Vue SFC block: keep its query and add the marker.
          return `import "${specifier.replace('&type=style&', `&type=style&${INLINE_QUERY}&`)}"`;
        }
        return `import "${specifier}?${INLINE_QUERY}"`;
      });

      if (count === 0) return null;

      return {
        code: magic.toString(),
        map: sourcemap ? magic.generateMap({ hires: true, source: id }) : null,
      };
    },
  };

  /**
   * Pass 2 has to run after Vite's own CSS plugin, which is what applies PostCSS and the
   * preprocessors and then hands back `export default "<css>"`. Transforming before it would leave
   * Vite to wrap our JSON as though it were a stylesheet.
   */
  const compileStyles: Plugin = {
    name: 'hippy:css-compile',
    enforce: 'post',

    async transform(code: string, id: string) {
      if (!id.includes(INLINE_QUERY)) return null;

      parser ??= await loadStyleParser();
      const css = unwrapInlineCss(code);
      const source = options.transformCss ? await options.transformCss(css, id) : css;
      const hash = hippyStyleHash(source);
      const ast = compileHippyStyle(source, {
        ...parser,
        hash,
        preservePx: options.preservePx !== false,
      });

      const previous = hashes.get(id);
      hashes.set(id, hash);

      return {
        code: renderStyleModule(ast, hash, previous),
        map: null,
        // The module exists for the call it makes, not for what it exports.
        moduleSideEffects: 'no-treeshake',
      };
    },
  };

  return [rewriteImports, compileStyles];
}

/**
 * Fail on a stylesheet that reached the engine as Vite's browser CSS module.
 *
 * `vite:css-post` emits a module that hands the stylesheet to `updateStyle`, which builds a
 * `<style>` element. Anything that escapes the two passes above still carries that call, so it
 * would take the app down on a device rather than merely losing its styling.
 */
export function hippyAssertCompiledCss(): Plugin {
  const updateStyleCall = /__vite__updateStyle(?:\$\d+)?\(/;

  return {
    name: 'hippy:css-assert',
    enforce: 'post',

    transform(code: string, id: string) {
      if (!updateStyleCall.test(code)) return null;
      this.error(`${id} was styled through Vite's browser CSS pipeline rather than Hippy's; `
        + 'it would call `document.createElement("style")`, which the native side has no way to '
        + 'apply. This usually means the stylesheet import was not one `hippy:css-imports` '
        + 'recognises.');
    },
  };
}

/** Load the runtime's own parser, so build-time and runtime agree on how CSS is interpreted. */
export async function loadStyleParser(): Promise<StyleParser> {
  try {
    const mod = await import('@hippy/vue-next-style-parser');
    const resolved = ((mod as { default?: unknown }).default ?? mod) as StyleParser;
    if (typeof resolved.parseCSS !== 'function') throw new Error('parseCSS missing');
    return resolved;
  } catch (err) {
    throw new Error('@hippy/vite-plugin: the CSS pipeline needs `@hippy/vue-next-style-parser`; '
      + `install it with \`npm i @hippy/vue-next-style-parser\` (${(err as Error).message})`);
  }
}
