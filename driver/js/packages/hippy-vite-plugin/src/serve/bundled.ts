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
 * Vite `experimental.bundledDev` adaptation for Hippy.
 *
 * Stock Vite serves pre-bundled ESM chunks from memory. Native engines have no ESM, so each served
 * `.js` chunk is rewritten to `System.register` on the way out, stylesheets are compiled to the
 * Hippy rule AST during the Rolldown pass, and a few browser globals the inlined HMR client
 * touches are shimmed in the bootstrap.
 */

import path from 'node:path';
import babel from '@babel/core';
import babelDynamicImport from '@babel/plugin-transform-dynamic-import';
import babelSystemJs from '@babel/plugin-transform-modules-systemjs';
import type { Plugin, ResolvedConfig, ViteDevServer } from 'vite';
import {
  compileHippyStyle,
  hippyStyleHash,
  loadStyleParser,
} from '../plugins/css.ts';
import type { StyleParser } from '../plugins/css.ts';
import type { ModuleTransformOptions } from './transform.ts';

const STYLE_ID_RE = /(?:const|var|let) (__vite__id(?:\$\d+)?) = (.+)/;
const STYLE_CSS_RE = /(?:const|var|let) (__vite__css(?:\$\d+)?) = (.+)/;
const HOT_INTERNAL_RE = /(?:const|var|let) \{([^}]+)\} = ([\w$.]+)\._internal;?/;
const UPDATE_STYLE_RE = /__vite__updateStyle(?:\$\d+)?\(/;

export interface BundledDevOptions extends ModuleTransformOptions {
  /** Business entry, relative to the Vite root (or absolute). */
  entry: string;
}

/** Resolve the memory-file path Vite uses for the app entry under bundledDev. */
export function bundledEntryFileName(entry: string): string {
  const base = path.basename(entry).replace(/\.(m?[jt]sx?|vue)$/, '');
  return `assets/${base}.js`;
}

/**
 * Plugins that turn Vite's experimental bundled dev mode into something a Hippy device can run.
 */
export function hippyBundledDev(options: BundledDevOptions): Plugin[] {
  const compileCss = options.css !== false;
  const styleHashes = new Map<string, string>();
  let parser: StyleParser | null = null;
  let config: ResolvedConfig;
  let entryFile = bundledEntryFileName(options.entry);

  const configure: Plugin = {
    name: 'hippy:bundled-config',
    apply: 'serve',
    enforce: 'pre',

    config(userConfig) {
      const root = userConfig.root ? path.resolve(userConfig.root) : process.cwd();
      const entry = path.isAbsolute(options.entry)
        ? options.entry
        : path.resolve(root, options.entry);
      entryFile = bundledEntryFileName(options.entry);

      return {
        // One Rolldown graph instead of one request per module — the reason this mode exists.
        experimental: { bundledDev: true },
        // No index.html; the device loads `/index.bundle` and then the entry chunk.
        appType: 'custom',
        build: {
          rolldownOptions: {
            input: entry,
          },
        },
      };
    },

    configResolved(resolved) {
      config = resolved;
    },

    api: {
      get entryFile() {
        return entryFile;
      },
      get entryUrl() {
        const base = config?.base === '/' ? '' : (config?.base ?? '').replace(/\/$/, '');
        return `${base}/${entryFile}`;
      },
    },
  };

  const css: Plugin = {
    name: 'hippy:bundled-css',
    apply: 'serve',
    // After Vite's CSS plugin has emitted the updateStyle wrapper.
    enforce: 'post',
    applyToEnvironment(environment) {
      return environment.name === 'client';
    },

    async transform(code, id) {
      if (!compileCss) return null;
      // Vite's bundled CSS module: hot._internal updateStyle + a string stylesheet.
      if (!UPDATE_STYLE_RE.test(code) || !STYLE_CSS_RE.test(code)) return null;
      // Skip Rolldown's lazy placeholders; they are not real stylesheets.
      if (id.includes('?rolldown-lazy=')) return null;

      parser ??= await loadStyleParser();
      return compileBundledStyle(code, id, parser, styleHashes, options.transformCss);
    },
  };

  const serve: Plugin = {
    name: 'hippy:bundled-serve',
    apply: 'serve',

    configureServer(server) {
      // Convert memory ESM chunks (and lazy HMR payloads) to System.register before the device
      // evaluates them. Runs as a post hook so it sits in front of Vite's memory-files middleware
      // in the final stack… actually post hooks run *after* memoryFiles, which ends the response.
      // Intercept by wrapping memoryFiles.get instead.
      return () => {
        const bundledDev = server.environments.client.bundledDev;
        if (!bundledDev) return;

        wrapMemoryFiles(bundledDev.memoryFiles, toSystemJsCached());
        wrapLazyMiddleware(server, toSystemJsCached());
      };
    },
  };

  const chunkPatch: Plugin = {
    name: 'hippy:bundled-client-patch',
    apply: 'serve',
    applyToEnvironment(environment) {
      return environment.name === 'client';
    },

    renderChunk(code) {
      if (!code.includes('transport.connect(') && !code.includes('location.reload')) {
        return null;
      }
      let next = code;
      // The inlined Vite client connects immediately; on Hippy `WebSocket` appears only once the
      // framework module in this same bundle has run, so wait for it.
      next = next.replace(
        /transport\.connect\(createHMRHandler\(handleMessage\)\);/g,
        `;(function __hippyConnectWhenReady(attempt){`
          + `var g=(0,eval)("this");`
          + `if(typeof g.WebSocket==="function"){transport.connect(createHMRHandler(handleMessage));}`
          + `else if(attempt<40){setTimeout(function(){__hippyConnectWhenReady(attempt+1);},250);}`
          + `})(0);`,
      );
      // Native has no location; DevMenu.reload is the only full-refresh path.
      // Only rewrite bare `location.reload()` — not `window.location.reload()`.
      next = next.replace(
        /(?<![\w$.])location\.reload\(\)/g,
        `((0,eval)("this").Hippy&&(0,eval)("this").Hippy.bridge`
          + `&&(0,eval)("this").Hippy.bridge.callNative("DevMenu","reload"))`,
      );
      if (next === code) return null;
      return { code: next, map: null };
    },
  };

  return [configure, css, serve, chunkPatch];
}

/**
 * Rewrite a bundled CSS module so it pushes Hippy rule ASTs instead of browser `<style>` tags.
 */
async function compileBundledStyle(
  code: string,
  id: string,
  parser: StyleParser,
  styleHashes: Map<string, string>,
  transformCss?: (css: string, id: string) => string | Promise<string>,
): Promise<{ code: string; map: null } | null> {
  const idMatch = code.match(STYLE_ID_RE);
  const cssMatch = code.match(STYLE_CSS_RE);
  if (!idMatch || !cssMatch) return null;

  let css: string;
  try {
    css = JSON.parse(cssMatch[2]!) as string;
  } catch {
    return null;
  }

  const source = transformCss ? await transformCss(css, id) : css;
  const hash = hippyStyleHash(source);
  const rules = compileHippyStyle(source, { ...parser, hash });
  const previous = styleHashes.get(id);
  styleHashes.set(id, hash);

  const idName = idMatch[1]!;
  const cssName = cssMatch[1]!;

  let updateName = '__vite__updateStyle';
  let removeName = '__vite__removeStyle';
  const hotMatch = code.match(HOT_INTERNAL_RE);
  if (hotMatch) {
    const updateAlias = hotMatch[1]!.match(/updateStyle\s*:\s*(\w+)/);
    const removeAlias = hotMatch[1]!.match(/removeStyle\s*:\s*(\w+)/);
    if (updateAlias) updateName = updateAlias[1]!;
    if (removeAlias) removeName = removeAlias[1]!;
  }

  let output = code
    .replace(STYLE_ID_RE, (_m, name: string) => `var ${name} = ${JSON.stringify(hash)}`)
    .replace(STYLE_CSS_RE, (_m, name: string) => `var ${name} = ${JSON.stringify(rules)}`);

  // Prefer the Hippy globals over `import.meta.hot._internal`'s DOM updateStyle.
  output = output.replace(HOT_INTERNAL_RE, () => (
    `var ${updateName} = function(id, content){`
    + `var g=(0,eval)("this");`
    + `g.__insertHippyStyle(content, id);`
    + `};`
    + `var ${removeName} = function(id){`
    + `var g=(0,eval)("this");`
    + `g.__removeHippyStyle(id);`
    + `};`
  ));

  if (previous && previous !== hash) {
    const callRe = new RegExp(`${updateName}\\(`);
    output = output.replace(
      callRe,
      `${removeName}(${JSON.stringify(previous)});\n${updateName}(`,
    );
  }

  void idName;
  void cssName;
  return { code: output, map: null };
}

/** Cache SystemJS conversions so cold-start does not re-babel a megabyte entry on every hit. */
function toSystemJsCached(): (code: string, filename: string) => string {
  const cache = new Map<string, string>();
  return (code, filename) => {
    const hit = cache.get(code);
    if (hit) return hit;
    const converted = toSystemJs(code, filename);
    cache.set(code, converted);
    // Bound the cache: keep the latest entry and a handful of chunks/patches.
    if (cache.size > 64) {
      const first = cache.keys().next().value;
      if (first !== undefined) cache.delete(first);
    }
    return converted;
  };
}

function toSystemJs(code: string, filename: string): string {
  // Already converted (e.g. double-wrapped middleware) — leave alone.
  if (/^\s*System\.register\s*\(/.test(code)) return code;

  const result = babel.transformSync(code, {
    babelrc: false,
    configFile: false,
    compact: false,
    filename,
    sourceMaps: false,
    sourceType: 'module',
    parserOpts: {
      plugins: ['importMeta', 'dynamicImport', 'topLevelAwait'],
      errorRecovery: true,
    },
    plugins: [babelDynamicImport, babelSystemJs] as never,
  });

  if (!result?.code) {
    throw new Error(`@hippy/vite-plugin: could not convert ${filename} to System.register`);
  }
  return result.code;
}

/**
 * Wrap `memoryFiles.get` so every JS payload the device fetches is a classic System.register
 * script. Assets (images, sourcemaps) pass through unchanged.
 */
function wrapMemoryFiles(
  memoryFiles: { get: (file: string) => { source: string | Uint8Array; etag?: string } | undefined },
  convert: (code: string, filename: string) => string,
): void {
  const originalGet = memoryFiles.get.bind(memoryFiles);
  memoryFiles.get = (file: string) => {
    const result = originalGet(file);
    if (!result) return result;
    if (!file.endsWith('.js')) return result;
    const source = typeof result.source === 'string'
      ? result.source
      : Buffer.from(result.source).toString('utf8');
    try {
      const converted = convert(source, file);
      return { ...result, source: converted };
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error(`@hippy/vite-plugin: SystemJS convert failed for ${file}`, error);
      return result;
    }
  };
}

/**
 * `/@vite/lazy` returns ESM directly from the lazy-bundling middleware. Convert that body too.
 */
function wrapLazyMiddleware(
  server: ViteDevServer,
  convert: (code: string, filename: string) => string,
): void {
  const stack = (server.middlewares as unknown as {
    stack: Array<{ route: string; handle: {
      (req: unknown, res: unknown, next: unknown): unknown;
      name?: string;
    } }>;
  }).stack;

  for (const layer of stack) {
    const name = layer.handle.name;
    if (name !== 'viteTriggerLazyBundlingMiddleware') continue;
    const original = layer.handle;
    layer.handle = async function hippyLazySystemJs(req: any, res: any, next: any) {
      if (!req.url?.startsWith('/@vite/lazy?')) {
        return original(req, res, next);
      }

      const chunks: Buffer[] = [];
      const origEnd = res.end.bind(res);

      res.write = (chunk: unknown, ...args: unknown[]) => {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        const cb = args.find(arg => typeof arg === 'function') as (() => void) | undefined;
        cb?.();
        return true;
      };

      res.end = (chunk?: unknown) => {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        const source = Buffer.concat(chunks).toString('utf8');
        let body = source;
        try {
          if (source && String(res.getHeader('Content-Type') ?? '').includes('javascript')) {
            body = convert(source, req.url ?? 'lazy.js');
          }
        } catch (error) {
          // eslint-disable-next-line no-console
          console.error('@hippy/vite-plugin: lazy payload SystemJS convert failed', error);
        }
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        return origEnd(body);
      };

      return original(req, res, next);
    };
  }
}

/** Browser globals the inlined Vite bundled-dev client expects. */
export function renderBundledShims(): string {
  return `(function () {
  var global = (0,eval)("this");

  if (!global.location) {
    global.location = {
      protocol: 'http:',
      hostname: 'localhost',
      host: 'localhost',
      port: '',
      pathname: '/',
      href: 'http://localhost/',
      reload: function () {
        try { global.Hippy.bridge.callNative('DevMenu', 'reload'); } catch (err) {}
      },
    };
  } else if (typeof global.location.reload !== 'function') {
    global.location.reload = function () {
      try { global.Hippy.bridge.callNative('DevMenu', 'reload'); } catch (err) {}
    };
  }

  if (!global.document) {
    var noop = function () {};
    var empty = function () { return null; };
    var none = function () { return []; };
    global.document = {
      createElement: function () {
        return {
          setAttribute: noop,
          style: {},
          textContent: '',
          addEventListener: noop,
          removeEventListener: noop,
          remove: noop,
          appendChild: noop,
          insertAdjacentElement: function (_pos, el) { return el; },
        };
      },
      createTextNode: function (text) { return { textContent: text }; },
      head: { appendChild: noop },
      body: { appendChild: noop },
      documentElement: {},
      querySelector: empty,
      querySelectorAll: none,
      addEventListener: noop,
      removeEventListener: noop,
      visibilityState: 'visible',
    };
  }

  if (typeof global.URL !== 'function' && typeof URL === 'function') {
    global.URL = URL;
    if (typeof URLSearchParams === 'function') global.URLSearchParams = URLSearchParams;
  }

  if (!global.history) {
    global.history = {
      state: null,
      pushState: function () {},
      replaceState: function () {},
      go: function () {},
      back: function () {},
      forward: function () {},
    };
  }

  if (typeof global.addEventListener !== 'function') {
    global.addEventListener = function () {};
    global.removeEventListener = function () {};
  }

  if (!global.window) global.window = global;
  else {
    if (typeof global.window.addEventListener !== 'function') {
      global.window.addEventListener = global.addEventListener;
      global.window.removeEventListener = global.removeEventListener;
    }
  }

  // Hippy's WebSocket calls message listeners with the raw payload; Vite's client destructures
  // \`{ data }\` like a browser MessageEvent. Wrap whatever installs \`global.WebSocket\`.
  var actualWs = global.WebSocket;
  function wrapWs(WS) {
    if (!WS || WS.__hippyViteWrapped) return WS;
    function WrappedWebSocket(url, protocols) {
      var socket = new WS(url, protocols);
      var add = socket.addEventListener && socket.addEventListener.bind(socket);
      if (add) {
        socket.addEventListener = function (type, listener, opts) {
          if (type !== 'message') return add(type, listener, opts);
          return add(type, function (payload) {
            if (payload && typeof payload === 'object' && 'data' in payload) listener(payload);
            else listener({ data: payload });
          }, opts);
        };
      }
      return socket;
    }
    WrappedWebSocket.__hippyViteWrapped = true;
    WrappedWebSocket.CONNECTING = WS.CONNECTING;
    WrappedWebSocket.OPEN = WS.OPEN;
    WrappedWebSocket.CLOSING = WS.CLOSING;
    WrappedWebSocket.CLOSED = WS.CLOSED;
    return WrappedWebSocket;
  }
  if (actualWs) actualWs = wrapWs(actualWs);
  try {
    Object.defineProperty(global, 'WebSocket', {
      configurable: true,
      enumerable: true,
      get: function () { return actualWs; },
      set: function (WS) { actualWs = wrapWs(WS); },
    });
  } catch (err) {
    if (actualWs) global.WebSocket = actualWs;
  }
})();
`;
}
