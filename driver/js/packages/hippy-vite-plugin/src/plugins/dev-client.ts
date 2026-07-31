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

import MagicString from 'magic-string';
import type { Plugin } from 'vite';
import { DEV_CLIENT_GLOBAL, GLOBAL_THIS_EXPR } from '../runtime.ts';
import type { DevClientOptions } from '../types.ts';

/**
 * Client that connects the running app back to the dev server.
 *
 * Speaks the message shape `@hippy/debug-server-next` already uses with webpack-dev-server
 * (`{type, data}` over a WebSocket, with `hash` / `ok` / `errors` / `still-ok`), so an existing
 * debug server, and the device-side expectations built around it, keep working. Two extra message
 * types carry HMR: `hmr:patch` with the patch source, and `hmr:reload` when a patch cannot be
 * applied.
 *
 * Reloading is `Hippy.bridge.callNative('DevMenu', 'reload')` -- the same call
 * `webpack-dev-server/client-src/utils/apply-reload.js` makes, and the only reload primitive the
 * native side offers.
 *
 * The socket is opened on a delay because `global.WebSocket` is installed by the Hippy core JS,
 * which may still be initialising when the business bundle's top level runs.
 */
function clientSource({ url, startDelay = 1000, mode = 'live-reload' }: DevClientOptions): string {
  return `(function () {
  var g = ${GLOBAL_THIS_EXPR};
  if (g.${DEV_CLIENT_GLOBAL}) return;

  var currentHash = null;
  var socket = null;
  var retry = 0;
  var clientId = g.__rolldown_runtime__ && g.__rolldown_runtime__.clientId;

  function reload() {
    try {
      g.Hippy.bridge.callNative('DevMenu', 'reload');
    } catch (err) {
      console.error('[hippy-vite] reload failed', err);
    }
  }

  function applyPatch(code) {
    try {
      // Indirect eval, so the patch runs in global scope where __rolldown_runtime__ lives.
      (0, eval)(code);
      console.info('[hippy-vite] patch applied');
    } catch (err) {
      console.error('[hippy-vite] patch failed, falling back to reload', err);
      reload();
    }
  }

  function onMessage(raw) {
    var message;
    try {
      message = JSON.parse(raw);
    } catch (err) {
      return;
    }
    switch (message.type) {
      case 'hash':
        // A build finished; remember its identity but wait for 'ok' before acting, so a build
        // that ends in errors never triggers a reload.
        currentHash = message.data;
        break;
      case 'ok':
        if (message.data && message.data === currentHash) return;
        currentHash = message.data || currentHash;
        console.info('[hippy-vite] update available, reloading');
        reload();
        break;
      case 'hmr:patch':
        applyPatch(message.data);
        break;
      case 'hmr:reload':
        console.info('[hippy-vite] full reload required' + (message.data ? ': ' + message.data : ''));
        reload();
        break;
      case 'still-ok':
        break;
      case 'errors':
        console.error('[hippy-vite] build failed, update skipped\\n' + (message.data || []).join('\\n'));
        break;
      case 'warnings':
        console.warn('[hippy-vite] ' + (message.data || []).join('\\n'));
        break;
      default:
        break;
    }
  }

  function connect() {
    if (typeof g.WebSocket !== 'function') {
      setTimeout(connect, 1000);
      return;
    }
    // The server keys its per-client module bookkeeping on this id, so it travels in the URL.
    var target = ${JSON.stringify(url)} + (clientId ? '?clientId=' + clientId : '');
    try {
      socket = new g.WebSocket(target);
    } catch (err) {
      console.error('[hippy-vite] cannot open dev socket', err);
      return;
    }
    socket.onopen = function () {
      retry = 0;
      console.info('[hippy-vite] dev server connected (${mode})');
    };
    socket.onmessage = function (event) {
      onMessage(event.data);
    };
    socket.onclose = function () {
      // Back off up to 10s: the server is usually just restarting.
      retry = Math.min(retry + 1, 10);
      setTimeout(connect, retry * 1000);
    };
  }

  g.${DEV_CLIENT_GLOBAL} = { connect: connect, reload: reload, applyPatch: applyPatch, mode: ${JSON.stringify(mode)} };
  setTimeout(connect, ${startDelay});
})();
`;
}

/** Inject the dev client at the top of the business bundle's entry module. */
export function hippyDevClient(options: DevClientOptions & { entry: string }): Plugin {
  const { entry, ...clientOptions } = options;
  return {
    name: 'hippy:dev-client',
    enforce: 'pre',
    transform(code: string, id: string) {
      if (id.split('?')[0] !== entry) return null;
      const magic = new MagicString(code);
      magic.prepend(clientSource(clientOptions));
      return { code: magic.toString(), map: magic.generateMap({ hires: true, source: id }) };
    },
  };
}

export { clientSource as devClientSource };
