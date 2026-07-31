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
 * Compile CSS into the rule array `@hippy/vue`'s style matcher expects.
 *
 * The parser is `@hippy/vue-next-style-parser`, the same one the runtime uses, so selector and
 * declaration handling cannot drift between build and runtime.
 */
export function compileHippyStyle(
  css: string,
  { parseCSS, translateColor, hash }: StyleParser & { hash: string },
): string {
  const parsed = parseCSS(css, { source: hash });

  const rules = parsed.stylesheet.rules
    .filter(rule => rule.type === 'rule')
    .map(rule => ({
      hash,
      selectors: rule.selectors,
      declarations: rule.declarations
        // Comments and at-rules carry nothing the matcher can use.
        .filter(declaration => declaration.type === 'declaration')
        .map((declaration) => {
          let value = declaration.value;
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
 * Turn every stylesheet import into a Hippy style AST pushed onto the runtime's global.
 *
 * Runs in two passes over the module graph, mirroring how Vite itself handles CSS in dev:
 *
 *  1. In a JS module, rewrite `import "./a.css"` into `import __style_0 from "./a.css?inline&hippy"`
 *     and append a call that hands the compiled AST to the runtime. Vue SFC style blocks are
 *     rewritten in place by adding the marker to their existing query.
 *  2. When the marked stylesheet itself is transformed, replace its contents with the compiled AST.
 *     By then Vite has already run PostCSS and the preprocessors, so the input is plain CSS.
 */
export function hippyCss(options: HippyCssOptions = {}): Plugin[] {
  const filter = options.filter
    ?? ((id: string) => !id.includes('/node_modules/')
      && /\.(vue|jsx?|tsx?|css|less|scss|sass|styl|stylus)/.test(id));

  let parser: StyleParser | null = null;
  let sourcemap = false;

  /**
   * Pass 1 runs before Vite resolves imports, so the marker is on the specifier by the time the
   * stylesheet is loaded.
   */
  const rewriteImports: Plugin = {
    name: 'hippy:css-imports',
    enforce: 'pre',

    configResolved(config) {
      sourcemap = Boolean(config.build?.sourcemap);
    },

    resolveId(id: string) {
      if (id === VIRTUAL_ID) return RESOLVED_VIRTUAL_ID;
      return null;
    },

    load(id: string) {
      if (id !== RESOLVED_VIRTUAL_ID) return null;
      return `export default function __insertHippyStyle(css) {
  if (!global['${HIPPY_GLOBAL_STYLE_NAME}']) global['${HIPPY_GLOBAL_STYLE_NAME}'] = [];
  global['${HIPPY_GLOBAL_STYLE_NAME}'] = global['${HIPPY_GLOBAL_STYLE_NAME}'].concat(JSON.parse(css));
}
`;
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
      let injected = '';

      magic.replace(STYLE_IMPORT_RE, (_match: string, specifier: string) => {
        const local = `__hippy_style_${count}_`;
        count += 1;
        injected += `__insertHippyStyle(${local});\n`;

        if (specifier.includes('?')) {
          if (!specifier.includes('type=style')) {
            this.error(`unsupported style import with a query: ${specifier}`);
          }
          // Vue SFC block: keep its query and add the marker.
          return `import ${local} from "${specifier.replace('&type=style&', `&type=style&${INLINE_QUERY}&`)}"`;
        }
        return `import ${local} from "${specifier}?${INLINE_QUERY}"`;
      });

      if (count === 0) return null;

      magic.prepend(`import __insertHippyStyle from "${VIRTUAL_ID}";\n`);
      magic.append(`\n;${injected}`);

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
      const ast = compileHippyStyle(source, { ...parser, hash: hippyStyleHash(source) });
      return { code: `export default ${JSON.stringify(ast)};`, map: null };
    },
  };

  return [rewriteImports, compileStyles];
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
