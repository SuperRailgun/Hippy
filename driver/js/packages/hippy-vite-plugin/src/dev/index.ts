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

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { WebSocket, WebSocketServer as WebSocketServerType } from 'ws';
import { resolveHippyOptions } from '../config.ts';
import { platformSuffix } from '../targets.ts';
import type { HippyOptions, HippyPlatform } from '../types.ts';
import { createUpdateStrategy } from './strategies.ts';
import type { ClientUpdate, RebuildResult } from './strategies.ts';

const MIME_TYPES: Record<string, string> = {
  '.js': 'application/javascript; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
};

export interface HippyDevServerOptions extends HippyOptions {
  host?: string;
  port?: number;
  platform?: HippyPlatform;
  /** `live-reload` restarts the app on change; `rolldown-hmr` patches modules in place. */
  strategy?: 'live-reload' | 'rolldown-hmr';
  clientStartDelay?: number;
}

export interface HippyDevServer {
  bundleDir: string;
  url: string;
  platform: HippyPlatform;
  bundleName: string;
  strategy: string;
  clientCount: () => number;
  rebuild: (options?: { initial?: boolean }) => Promise<RebuildResult>;
  watch: () => () => void;
  close: () => Promise<void>;
}

/**
 * Serve a built Hippy bundle to a device and tell it when to update.
 *
 * Static serving covers the bundles, their `.map` files and emitted assets, so a debugger can fetch
 * source maps over the same origin the bundle came from.
 *
 * The socket speaks the `{type, data}` message shape `@hippy/debug-server-next` already uses with
 * webpack-dev-server, so the injected client is the only new piece; an existing debug server can be
 * pointed at this output instead.
 */
export async function createHippyDevServer(
  options: HippyDevServerOptions,
): Promise<HippyDevServer> {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 38989;
  const platform = options.platform ?? 'android';
  const strategyName = options.strategy ?? 'live-reload';

  const resolved = resolveHippyOptions({
    ...options,
    mode: 'development',
    platforms: [platform],
  });
  resolved.devClient = {
    url: `ws://${host}:${port}/ws`,
    startDelay: options.clientStartDelay ?? 1000,
    mode: strategyName === 'rolldown-hmr' ? 'hmr' : 'live-reload',
  };

  const bundleDir = path.join(resolved.outDir, platform);
  const bundleName = resolved.bundleName ?? `index.${platformSuffix(platform)}.js`;
  const strategy = createUpdateStrategy(strategyName, { resolved, platform });

  interface Client {
    socket: WebSocket;
    id: string | null;
  }
  const clients = new Set<Client>();

  const send = (client: Client, type: string, data?: unknown): void => {
    try {
      client.socket.send(JSON.stringify({ type, data }));
    } catch {
      clients.delete(client);
    }
  };
  const broadcast = (type: string, data?: unknown): void => {
    for (const client of clients) send(client, type, data);
  };

  // A pushing strategy addresses one client at a time, because the engine tracks separately what
  // each of them already has.
  strategy.onUpdate?.((update: ClientUpdate) => {
    for (const client of clients) {
      if ('clientId' in update && client.id !== update.clientId) continue;
      if (update.type === 'patch') send(client, 'hmr:patch', update.code);
      else if (update.type === 'full-reload') send(client, 'hmr:reload', update.reason);
      else send(client, 'ok', strategy.currentHash);
    }
  });

  const server = http.createServer((req, res) => {
    const requested = decodeURIComponent(new URL(req.url ?? '/', `http://${req.headers.host}`).pathname);
    const filePath = path.join(bundleDir, requested);
    // Refuse anything that escapes the bundle directory.
    if (!filePath.startsWith(bundleDir) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[path.extname(filePath)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    const stream = fs.createReadStream(filePath);
    // The engine needs to know which modules a client now has before it can compute a patch.
    stream.on('end', () => {
      void strategy.notifyDelivered?.(path.basename(filePath));
    });
    stream.pipe(res);
  });

  const { WebSocketServer } = await importWebSocketServer();
  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (socket: WebSocket, req: http.IncomingMessage) => {
    const clientId = new URL(req.url ?? '/', 'http://localhost').searchParams.get('clientId');
    const client: Client = { socket, id: clientId };
    clients.add(client);

    void (async () => {
      if (clientId) {
        await strategy.registerClient?.(clientId);
        // Registration comes after the device fetched the bundle, so replay the delivery now that
        // the engine knows who asked for it.
        await strategy.notifyDelivered?.(bundleName);
      }
      // Tell a late joiner what it should already be running, so it can catch up if it is stale.
      if (strategy.currentHash) send(client, 'hash', strategy.currentHash);
    })();

    socket.on('close', () => {
      clients.delete(client);
      if (clientId) void strategy.removeClient?.(clientId);
    });
  });

  const rebuild = async ({ initial = false } = {}): Promise<RebuildResult> => {
    if (!initial) broadcast('invalid');
    try {
      const update = await strategy.rebuild();
      broadcast('hash', update.hash);
      if (initial) return update;
      // A pushing strategy has already sent whatever the change implied; announcing `ok` on top
      // would reload the app and undo the patch it just applied.
      if (strategy.pushes) return update;
      if (update.unchanged) broadcast('still-ok');
      else broadcast('ok', update.hash);
      return update;
    } catch (error) {
      broadcast('errors', [(error as Error).stack ?? String(error)]);
      throw error;
    }
  };

  await strategy.start?.();
  await new Promise<void>((resolve, reject) => {
    server.listen(port, host, resolve).on('error', reject);
  });

  return {
    bundleDir,
    url: `http://${host}:${port}`,
    platform,
    bundleName,
    strategy: strategy.name,
    clientCount: () => clients.size,
    rebuild,
    watch() {
      // A pushing strategy runs its own watcher inside the dev engine.
      if (strategy.pushes) return () => {};
      let timer: NodeJS.Timeout | null = null;
      const trigger = (): void => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => void rebuild().catch(() => {}), 50);
      };
      const watcher = fs.watch(path.join(resolved.root, 'src'), { recursive: true }, trigger);
      return () => watcher.close();
    },
    async close() {
      for (const client of clients) client.socket.terminate();
      wss.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await strategy.close?.();
    },
  };
}

/**
 * `ws` is only needed by the dev server, so it is resolved lazily and its absence is reported as an
 * actionable message rather than a module-resolution stack.
 */
async function importWebSocketServer(): Promise<{ WebSocketServer: typeof WebSocketServerType }> {
  try {
    return await import('ws');
  } catch {
    throw new Error('@hippy/vite-plugin: the dev server needs the `ws` package; install it with '
      + '`npm i -D ws`');
  }
}

export { createUpdateStrategy, hashFiles } from './strategies.ts';
export type { ClientUpdate, RebuildResult, UpdateStrategy } from './strategies.ts';
export { createHippyDevRuntime } from './hippy-runtime.ts';
