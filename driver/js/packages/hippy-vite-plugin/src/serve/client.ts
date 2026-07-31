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

/** Virtual module standing in for Vite's own `/@vite/client`. */
export const HIPPY_CLIENT_ID = 'virtual:hippy-vite-client';

/** URL form of {@link HIPPY_CLIENT_ID}, as it appears in a transformed module's import. */
export const HIPPY_CLIENT_URL = `/@id/${HIPPY_CLIENT_ID}`;

/**
 * Vite's HMR client, rewritten for a Hippy device.
 *
 * Every module Vite transforms imports `createHotContext` from `/@vite/client`, and CSS modules
 * import `updateStyle` / `removeStyle` as well. Vite's own client is browser code -- it touches
 * `document`, `location` and `window` -- so the import is redirected here instead, and this module
 * provides the same exports on top of what the engine does have.
 *
 * The wire protocol is Vite's, unchanged: the same `vite-hmr` WebSocket subprotocol and the same
 * `connected` / `update` / `prune` / `full-reload` / `error` / `custom` payloads. That is the point
 * of this file -- the server stays stock Vite, so the module graph, `import.meta.hot` and framework
 * plugins such as `@vitejs/plugin-vue` behave exactly as they do on the web.
 *
 * Three things differ from the browser:
 *
 *  - Re-fetching an updated module is `System.import`, not a dynamic `import()`.
 *  - A full reload is `Hippy.bridge.callNative('DevMenu', 'reload')`, the only reload native offers.
 *  - `global.WebSocket` is installed by the Hippy framework JS, which may still be initialising when
 *    this module first runs, so connecting is retried until it appears.
 */
export const HIPPY_CLIENT_RUNTIME = `
const __global = (0,eval)("this");

const socketProtocol = __HMR_PROTOCOL__ || 'ws';
const socketHost = __HMR_HOSTNAME__;
const socketPort = __HMR_PORT__;
const socketPath = __HMR_PATH__;
const base = __BASE__ || '/';

/**
 * Client state, kept on the global rather than in module scope.
 *
 * This module can be evaluated more than once -- an updated module re-imports it under a
 * cache-busting URL, which the loader treats as a new module. The registrations of every module
 * that accepted updates have to outlive that, and only one socket may ever be open.
 */
const state = __global.__HIPPY_VITE_CLIENT__ || (__global.__HIPPY_VITE_CLIENT__ = {
  connected: false,
  url: null,
  started: false,
  hotModules: new Map(),
  dispose: new Map(),
  prune: new Map(),
  data: new Map(),
  listeners: new Map(),
  contextListeners: new Map(),
});

const hotModulesMap = state.hotModules;
const disposeMap = state.dispose;
const pruneMap = state.prune;
const dataMap = state.data;
const customListenersMap = state.listeners;
const contextListenersMap = state.contextListeners;

function log() {
  if (!__global.console) return;
  __global.console.log.apply(__global.console, ['[hippy-vite]'].concat(Array.prototype.slice.call(arguments)));
}

function logError() {
  if (!__global.console) return;
  __global.console.error.apply(__global.console, ['[hippy-vite]'].concat(Array.prototype.slice.call(arguments)));
}

function reload() {
  try {
    __global.Hippy.bridge.callNative('DevMenu', 'reload');
  } catch (err) {
    logError('reload failed', err);
  }
}

/* ---------------------------------------------------------------- hot context */

export function createHotContext(ownerPath) {
  if (!dataMap.has(ownerPath)) dataMap.set(ownerPath, {});

  // A module that is being replaced gets a fresh context; drop the callbacks the previous
  // instance registered so they are not invoked twice.
  const existing = hotModulesMap.get(ownerPath);
  if (existing) existing.callbacks = [];

  const staleListeners = contextListenersMap.get(ownerPath);
  if (staleListeners) {
    for (const [event, callbacks] of staleListeners) {
      const remaining = (customListenersMap.get(event) || []).filter(cb => !callbacks.includes(cb));
      customListenersMap.set(event, remaining);
    }
  }
  const ownListeners = new Map();
  contextListenersMap.set(ownerPath, ownListeners);

  function acceptDeps(deps, callback) {
    const mod = hotModulesMap.get(ownerPath) || { id: ownerPath, callbacks: [] };
    mod.callbacks.push({ deps: deps, fn: callback || function () {} });
    hotModulesMap.set(ownerPath, mod);
  }

  return {
    get data() {
      return dataMap.get(ownerPath);
    },
    accept(deps, callback) {
      if (typeof deps === 'function' || !deps) {
        // Self-accepting module.
        const fn = deps;
        acceptDeps([ownerPath], mods => fn && fn(mods[0]));
      } else if (typeof deps === 'string') {
        acceptDeps([deps], mods => callback && callback(mods[0]));
      } else if (Array.isArray(deps)) {
        acceptDeps(deps, callback);
      } else {
        throw new Error('invalid hot.accept() usage.');
      }
    },
    acceptExports(_exports, callback) {
      acceptDeps([ownerPath], mods => callback && callback(mods[0]));
    },
    dispose(callback) {
      disposeMap.set(ownerPath, callback);
    },
    prune(callback) {
      pruneMap.set(ownerPath, callback);
    },
    decline() {},
    invalidate(message) {
      log('invalidate', ownerPath, message || '');
      reload();
    },
    on(event, callback) {
      const add = (map) => {
        const callbacks = map.get(event) || [];
        callbacks.push(callback);
        map.set(event, callbacks);
      };
      add(customListenersMap);
      add(ownListeners);
    },
    off(event, callback) {
      const remove = (map) => {
        const callbacks = map.get(event);
        if (!callbacks) return;
        const index = callbacks.indexOf(callback);
        if (index >= 0) callbacks.splice(index, 1);
      };
      remove(customListenersMap);
      remove(ownListeners);
    },
    send(event, data) {
      sendMessage({ type: 'custom', event: event, data: data });
    },
  };
}

/* ------------------------------------------------------------------- styles */

/**
 * Insert a style chunk.
 *
 * The server has already turned the stylesheet into the rule array the Hippy runtime matches
 * against, and \`id\` is that chunk's hash, so this only has to hand both to the globals
 * \`@hippy/vue-next\` reads.
 */
export function updateStyle(id, content) {
  __global.__insertHippyStyle(content, id);
}

export function removeStyle(id) {
  __global.__removeHippyStyle(id);
}

/** Used by Vite to add a query to a dynamic import it could not analyse statically. */
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/#.*$/, '').replace(/\\?.*$/, '');
  const queryAt = url.indexOf('?');
  const search = queryAt === -1 ? '' : url.slice(queryAt + 1).replace(/#.*$/, '');
  return pathname + '?' + queryToInject + (search ? '&' + search : '');
}

/* -------------------------------------------------------------------- socket */

let socket = null;

function sendMessage(payload) {
  if (!socket || socket.readyState !== 1) return;
  try {
    socket.send(JSON.stringify(payload));
  } catch (err) {
    logError('send failed', err);
  }
}

function connect(attempt) {
  // The framework JS installs global.WebSocket; the first module can run before it does.
  if (typeof __global.WebSocket !== 'function') {
    if (attempt > 40) {
      logError('global.WebSocket never appeared; HMR is disabled');
      return;
    }
    setTimeout(() => connect(attempt + 1), 250);
    return;
  }

  const url = socketProtocol + '://' + socketHost + ':' + socketPort + socketPath;
  state.url = url;
  try {
    socket = new __global.WebSocket(url, 'vite-hmr');
  } catch (err) {
    logError('could not open ' + url, err);
    return;
  }
  log('connecting to ' + url);

  socket.onmessage = (event) => {
    let payload;
    try {
      payload = JSON.parse(payloadOf(event));
    } catch (err) {
      return;
    }
    handleMessage(payload);
  };
  socket.onclose = () => {
    state.connected = false;
    log('server connection lost, retrying');
    setTimeout(() => connect(0), 1000);
  };
  socket.onerror = err => logError('socket error', err);
}

/**
 * Read a message out of whatever the socket handed us.
 *
 * A browser passes a \`MessageEvent\`; Hippy's WebSocket passes the payload itself.
 */
function payloadOf(event) {
  if (event && typeof event === 'object' && 'data' in event) return event.data;
  return event;
}

function handleMessage(payload) {
  switch (payload.type) {
    case 'connected':
      state.connected = true;
      log('connected');
      break;
    case 'update':
      notify('vite:beforeUpdate', payload);
      payload.updates.forEach((update) => {
        // A css-update in a browser swaps a <link>; here the stylesheet is a module like any
        // other, so both kinds go through the same re-import.
        queueUpdate(fetchUpdate(update));
      });
      break;
    case 'prune':
      notify('vite:beforePrune', payload);
      payload.paths.forEach((path) => {
        const callback = pruneMap.get(path);
        if (callback) callback(dataMap.get(path));
      });
      break;
    case 'full-reload':
      notify('vite:beforeFullReload', payload);
      log('full reload' + (payload.path ? ': ' + payload.path : ''));
      reload();
      break;
    case 'error':
      notify('vite:error', payload);
      logError('build error\\n' + (payload.err && payload.err.message));
      break;
    case 'custom':
      notify(payload.event, payload.data);
      break;
    default:
      break;
  }
}

function notify(event, data) {
  const callbacks = customListenersMap.get(event);
  if (callbacks) callbacks.forEach(cb => cb(data));
}

let pending = false;
let queued = [];

/**
 * Apply updates in the order the server sent them.
 *
 * Each update is a round trip, so without buffering two edits in quick succession could be
 * applied out of order.
 */
async function queueUpdate(promise) {
  queued.push(promise);
  if (pending) return;
  pending = true;
  await Promise.resolve();
  pending = false;
  const flushing = queued;
  queued = [];
  const results = await Promise.all(flushing);
  results.forEach(apply => apply && apply());
}

async function fetchUpdate({ path, acceptedPath, timestamp }) {
  const mod = hotModulesMap.get(path);
  if (!mod) return null;

  const isSelfUpdate = path === acceptedPath;
  const toUpdate = new Set();
  if (isSelfUpdate) {
    toUpdate.add(path);
  } else {
    for (const { deps } of mod.callbacks) {
      deps.forEach((dep) => {
        if (dep === acceptedPath) toUpdate.add(dep);
      });
    }
  }
  if (!toUpdate.size) return null;

  const qualified = mod.callbacks.filter(({ deps }) => deps.some(dep => toUpdate.has(dep)));
  const fetched = new Map();

  await Promise.all(Array.from(toUpdate).map(async (dep) => {
    const disposer = disposeMap.get(dep);
    if (disposer) await disposer(dataMap.get(dep));
    try {
      fetched.set(dep, await __global.System['import'](withTimestamp(dep, timestamp)));
    } catch (err) {
      logError('failed to reload ' + dep, err);
    }
  }));

  return () => {
    for (const { deps, fn } of qualified) {
      fn(deps.map(dep => fetched.get(dep)));
    }
    log('hot updated: ' + (isSelfUpdate ? path : acceptedPath + ' via ' + path));
  };
}

/** Bust the module cache the way Vite's browser client does, keeping any existing query. */
function withTimestamp(path, timestamp) {
  const [pathname, search] = path.split('?');
  const url = base.replace(/\\/$/, '') + pathname;
  return url + '?t=' + timestamp + (search ? '&' + search : '');
}

if (!state.started) {
  state.started = true;
  connect(0);
}
`;
