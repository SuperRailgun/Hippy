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
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { buildPlatform } from '../build.js';
import { resolveHippyOptions } from '../config.js';
import { createUpdateStrategy } from './strategies.js';

const MIME_TYPES = {
  '.js': 'application/javascript; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
};

/**
 * Serve a built Hippy bundle to a device and tell it when to update.
 *
 * Static serving covers the bundles, their `.map` files and emitted assets, so a debugger can
 * fetch source maps over the same origin the bundle came from.
 *
 * The socket speaks the `{type, data}` message shape `@hippy/debug-server-next` already uses with
 * webpack-dev-server, so the injected client is the only new piece; an existing debug server can
 * be pointed at this output instead.
 *
 * @param {import('../config.js').HippyOptions & {
 *   host?: string, port?: number, platform?: string, strategy?: string
 * }} options
 */
export async function createHippyDevServer(options) {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 38989;
  const platform = options.platform ?? 'android';

  const resolved = resolveHippyOptions({
    ...options,
    mode: 'development',
    platforms: [platform],
    devClient: { url: `ws://${host}:${port}/ws`, startDelay: options.clientStartDelay ?? 1000 },
  });

  const bundleDir = path.join(resolved.outDir, platform);
  const clients = new Set();
  const strategy = createUpdateStrategy(options.strategy ?? 'live-reload', { resolved, platform });

  const broadcast = (type, data) => {
    const message = JSON.stringify({ type, data });
    for (const client of clients) {
      try {
        client.send(message);
      } catch {
        clients.delete(client);
      }
    }
  };

  const server = http.createServer((req, res) => {
    const requested = decodeURIComponent(new URL(req.url, `http://${req.headers.host}`).pathname);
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
    fs.createReadStream(filePath).pipe(res);
  });

  const { WebSocketServer } = await importWebSocketServer();
  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (socket) => {
    clients.add(socket);
    socket.on('close', () => clients.delete(socket));
    // Tell a late joiner what it should already be running, so it can catch up if it is stale.
    if (strategy.currentHash) socket.send(JSON.stringify({ type: 'hash', data: strategy.currentHash }));
  });

  const rebuild = async ({ initial = false } = {}) => {
    broadcast('invalid');
    try {
      const update = await strategy.rebuild();
      broadcast('hash', update.hash);
      if (initial) return update;
      if (update.unchanged) broadcast('still-ok');
      else broadcast('ok', update.hash);
      return update;
    } catch (error) {
      broadcast('errors', [error.stack ?? String(error)]);
      throw error;
    }
  };

  await new Promise((resolve, reject) => {
    server.listen(port, host, resolve).on('error', reject);
  });

  return {
    bundleDir,
    url: `http://${host}:${port}`,
    platform,
    strategy: strategy.name,
    clientCount: () => clients.size,
    rebuild,
    watch() {
      let timer = null;
      const trigger = () => {
        clearTimeout(timer);
        timer = setTimeout(() => rebuild().catch(() => {}), 50);
      };
      const watcher = fs.watch(path.join(resolved.root, 'src'), { recursive: true }, trigger);
      return () => watcher.close();
    },
    async close() {
      for (const client of clients) client.terminate();
      wss.close();
      await new Promise(resolve => server.close(resolve));
      await strategy.close?.();
    },
  };
}

/**
 * `ws` is only needed by the dev server, so it is resolved lazily and its absence is reported as
 * an actionable message rather than a module-resolution stack.
 */
async function importWebSocketServer() {
  try {
    return await import('ws');
  } catch {
    throw new Error('@hippy/vite-plugin: the dev server needs the `ws` package; install it with '
      + '`npm i -D ws`');
  }
}

export { createUpdateStrategy };
export { hashFiles } from './strategies.js';

export function contentHash(input) {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, 16);
}
