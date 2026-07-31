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
import { DEV_CLIENT_GLOBAL, GLOBAL_THIS_EXPR } from '../runtime.js';

/**
 * Client that connects the running app back to the dev server.
 *
 * Speaks the message shape `@hippy/debug-server-next` already uses with webpack-dev-server
 * (`{type, data}` over a WebSocket, with `hash` / `ok` / `errors` / `still-ok`), so an existing
 * debug server, and the device-side expectations built around it, keep working.
 *
 * Reloading is `Hippy.bridge.callNative('DevMenu', 'reload')` -- the same call
 * `webpack-dev-server/client-src/utils/apply-reload.js` makes, and the only reload primitive the
 * native side offers.
 *
 * The socket is opened on a delay because `global.WebSocket` is installed by the Hippy core JS,
 * which may still be initialising when the business bundle's top level runs.
 */
function clientSource({ url, startDelay }) {
  return `(function () {
  var g = ${GLOBAL_THIS_EXPR};
  if (g.${DEV_CLIENT_GLOBAL}) return;

  var currentHash = null;
  var socket = null;
  var retry = 0;

  function reload() {
    try {
      g.Hippy.bridge.callNative('DevMenu', 'reload');
    } catch (err) {
      console.error('[hippy-vite] reload failed', err);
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
      case 'still-ok':
        break;
      case 'errors':
        console.error('[hippy-vite] build failed, reload skipped\\n' + (message.data || []).join('\\n'));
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
    try {
      socket = new g.WebSocket(${JSON.stringify(url)});
    } catch (err) {
      console.error('[hippy-vite] cannot open dev socket', err);
      return;
    }
    socket.onopen = function () {
      retry = 0;
      console.info('[hippy-vite] dev server connected');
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

  g.${DEV_CLIENT_GLOBAL} = { connect: connect, reload: reload };
  setTimeout(connect, ${startDelay});
})();
`;
}

/**
 * Inject the dev client at the top of the business bundle's entry module.
 *
 * @param {object} options
 * @param {string} options.url WebSocket URL the client dials
 * @param {string} options.entry absolute path of the entry module
 * @param {number} [options.startDelay] ms to wait before the first connection attempt
 */
export function hippyDevClient({ url, entry, startDelay = 1000 }) {
  return {
    name: 'hippy:dev-client',
    enforce: 'pre',
    transform(code, id) {
      if (id.split('?')[0] !== entry) return null;
      const magic = new MagicString(code);
      magic.prepend(clientSource({ url, startDelay }));
      return { code: magic.toString(), map: magic.generateMap({ hires: true, source: id }) };
    },
  };
}
