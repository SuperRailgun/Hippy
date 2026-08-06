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
import type { Plugin, ResolvedConfig } from 'vite';
import { hippyAssertCompiledCss, hippyCss } from '../plugins/css.ts';
import { hippyPrelude } from '../plugins/prelude.ts';
import { createTailwindTransforms } from '../plugins/tailwind.ts';
import type { HippyTailwindOptions } from '../plugins/tailwind.ts';
import { bundledEntryFileName, hippyBundledDev } from './bundled.ts';
import { HIPPY_CLIENT_ID, HIPPY_CLIENT_RUNTIME } from './client.ts';
import { renderIndexBundle } from './entry.ts';
import { hippyModuleTransform } from './transform.ts';
import type { ModuleTransformOptions } from './transform.ts';

export interface HippyServeOptions extends ModuleTransformOptions {
  /** Business entry, relative to the Vite root. */
  entry: string;
  /** App name native registers; the app's own `appName` is replayed onto it. */
  bundleName?: string;
  /** Path the device fetches the bootstrap from. */
  bundlePath?: string;
  /**
   * Origin the device should use for module URLs.
   *
   * Defaults to the `Host` header of the request that asked for the bootstrap, so a device on the
   * LAN gets URLs it can actually reach without any configuration.
   */
  baseUrl?: string;
  /** Platform published as `__PLATFORM__`; overridden by `?platform=` on the bootstrap URL. */
  platform?: string;
  /**
   * Use Vite's experimental bundled-dev mode (`experimental.bundledDev` /
   * `--experimental-bundle`). Defaults to on: the device fetches one pre-bundled entry chunk
   * instead of one request per source module.
   */
  bundledDev?: boolean;
  /**
   * Rename Tailwind's utility classes into a spelling the engine accepts, on both sides of the
   * bundle. Needs `weapp-tailwindcss`; see `plugins/tailwind.ts`.
   */
  tailwind?: boolean | HippyTailwindOptions;
  /**
   * Specifiers imported before the entry, for the pieces of the standard library the engines are
   * missing. Applies to the dev server and, unless `build.prelude` overrides it, to the build.
   */
  prelude?: string[];
}

/**
 * Serve a Hippy app from a stock Vite dev server.
 *
 * By default this enables Vite's experimental bundled-dev mode so cold start is a handful of chunk
 * requests rather than one per module. HMR still goes through Vite's own client (adapted for the
 * engine in `bundled.ts` / `client.ts`).
 */
export function hippyServe(options: HippyServeOptions): Plugin[] {
  const bundlePath = options.bundlePath ?? '/index.bundle';
  const bundleName = options.bundleName ?? 'Demo';
  const useBundledDev = options.bundledDev !== false;

  let config: ResolvedConfig;

  const serve: Plugin = {
    name: 'hippy:serve',
    apply: 'serve',
    enforce: 'pre',

    configResolved(resolved) {
      config = resolved;
    },

    resolveId(source) {
      if (source === HIPPY_CLIENT_ID) return HIPPY_CLIENT_ID;
      return null;
    },

    load(id) {
      if (id !== HIPPY_CLIENT_ID) return null;
      return renderClient(config);
    },

    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://localhost');
        if (req.method !== 'GET' || url.pathname !== bundlePath) {
          next();
          return;
        }

        const origin = options.baseUrl
          ?? config.server.origin
          ?? `http://${req.headers.host ?? 'localhost'}`;
        const base = config.base === '/' ? '' : config.base.replace(/\/$/, '');

        const entryPath = useBundledDev || config.experimental?.bundledDev
          ? bundledEntryFileName(options.entry)
          : options.entry.replace(/^\.?\//, '');

        const body = renderIndexBundle({
          bundleName,
          entryUrl: `${origin}${base}/${entryPath}`,
          baseUrl: `${origin}${base}`,
          // Hippy's debug URLs already carry the platform; honour it so one server serves both.
          platform: url.searchParams.get('platform') ?? options.platform ?? 'android',
          bundled: useBundledDev || Boolean(config.experimental?.bundledDev),
          env: {
            MODE: config.mode,
            DEV: true,
            PROD: false,
            BASE_URL: config.base,
          },
        });

        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(body);
      });

      const { printUrls } = server;
      server.printUrls = () => {
        printUrls();
        const port = server.config.server.port;
        const host = typeof server.config.server.host === 'string'
          ? server.config.server.host
          : 'localhost';
        // eslint-disable-next-line no-console
        console.log(`  ➜  Hippy:   http://${host}:${port}${bundlePath}`);
      };
    },

    api: {
      hippy: { ...options, bundleName, bundlePath },
    },
  };

  const plugins: Plugin[] = [serve];
  if (useBundledDev) {
    plugins.push(...hippyBundledDev(options));
  }

  // A device is missing the same pieces of the standard library in development as in a release,
  // so the polyfills have to be in front of the entry here too.
  if (options.prelude?.length) {
    plugins.push(hippyPrelude({
      imports: options.prelude,
      // The root is only known once Vite has resolved its config, which is after this call.
      entry: () => path.resolve(config?.root ?? process.cwd(), options.entry),
    }));
  }

  // The same two CSS passes the production build runs, whichever dev mode is in use.
  if (options.css !== false) {
    // One context per server, as in a build: it carries the class rename map from the stylesheets
    // to the code, so both halves have to come from the same call.
    const tailwind = options.tailwind
      ? createTailwindTransforms(options.tailwind === true ? {} : options.tailwind)
      : null;

    const own = options.transformCss;
    const transformCss = tailwind
      ? async (css: string, id: string) => {
        const renamed = await tailwind.transformCss(css, id);
        return own ? own(renamed, id) : renamed;
      }
      : own;

    plugins.push(
      ...hippyCss(transformCss ? { transformCss } : {}),
      hippyAssertCompiledCss(),
    );
    if (tailwind) plugins.push(tailwind.plugin);
  }

  // Under bundledDev this no-ops; unbundled, it wraps `vite:import-analysis`.
  plugins.push(hippyModuleTransform(options));
  return plugins;
}

/**
 * Fill in the dev server's address so the client can reach the HMR socket.
 *
 * `server.hmr.host` matters on a device: the default would be the loopback address the server
 * printed, which resolves to the phone itself.
 */
function renderClient(config: ResolvedConfig): string {
  // `server.ws` in Vite 8; `server.hmr` is the deprecated spelling of the same fields.
  const ws = typeof config.server.ws === 'object' ? config.server.ws : {};
  const hmr = typeof config.server.hmr === 'object' ? config.server.hmr : {};
  const socket = { ...hmr, ...ws };
  const serverHost = typeof config.server.host === 'string' ? config.server.host : 'localhost';

  const host = socket.host ?? serverHost;
  const port = socket.clientPort ?? socket.port ?? config.server.port ?? 5173;
  const protocol = socket.protocol ?? 'ws';
  const hmrPath = socket.path ? `/${String(socket.path).replace(/^\//, '')}` : '/';

  return HIPPY_CLIENT_RUNTIME
    .replace('__HMR_PROTOCOL__', JSON.stringify(protocol))
    .replace('__HMR_HOSTNAME__', JSON.stringify(host))
    .replace('__HMR_PORT__', JSON.stringify(String(port)))
    .replace('__HMR_PATH__', JSON.stringify(hmrPath))
    .replace('__BASE__', JSON.stringify(config.base));
}

export { HIPPY_CLIENT_ID, HIPPY_CLIENT_RUNTIME } from './client.ts';
export { renderBanner, renderIndexBundle } from './entry.ts';
export { hippyModuleTransform } from './transform.ts';
export type { ModuleTransformOptions } from './transform.ts';
export { SYSTEMJS_RUNTIME } from './systemjs.ts';
export {
  bundledEntryFileName,
  hippyBundledDev,
  renderBundledShims,
} from './bundled.ts';

/** Resolve an entry that was given as an absolute path back to a root-relative one. */
export function toRootRelativeEntry(root: string, entry: string): string {
  if (!path.isAbsolute(entry)) return entry;
  return path.relative(root, entry).split(path.sep).join('/');
}
