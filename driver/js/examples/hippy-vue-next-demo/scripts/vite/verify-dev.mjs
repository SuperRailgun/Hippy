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
 * Drive the Vite dev server the way a Hippy device would, and report what the app did.
 *
 * The device contract is small and entirely emulated here: evaluate `/index.bundle` as a classic
 * script in one global scope, let it fetch modules through `global.dynamicLoad`, then have native
 * call `global.__loadInstance__`. The Hippy core JS from `driver/js/lib` is reused verbatim, so the
 * globals the app sees are the production ones; only the C++ bindings are recorders.
 *
 * Once it is running, a source file is edited to check that Vite's own HMR reaches the app —
 * a module patch rather than a restart.
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const demoDir = path.resolve(scriptDir, '../..');
const libDir = path.resolve(demoDir, '../../lib');

const PORT = Number(process.env.VERIFY_PORT ?? 39890);
const results = [];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Fetch with a retry.
 *
 * The first request for a module makes Vite pre-bundle the dependencies it just discovered, and
 * the server drops in-flight connections when it does.
 */
async function fetchText(url, attempts = 5) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`${response.status} for ${url}`);
      return await response.text();
    } catch (error) {
      if (attempt >= attempts) throw error;
      await wait(300);
    }
  }
}

function step(label, ok, detail) {
  results.push({ label, ok, detail });
}

/** A Hippy engine: one global scope, no DOM, scripts fetched by URL. */
function createDevice(origin) {
  const record = {
    sceneBuilders: [],
    createdNodes: [],
    nativeCalls: [],
    logs: [],
    errors: [],
    loaded: [],
  };

  const context = vm.createContext({});
  const run = (code, name) => vm.runInContext(code, context, { filename: name });

  run('globalThis.global = globalThis;', 'engine:global');

  // `dynamicLoad` is how native fetches a script and evaluates it in this same scope. In
  // development the URLs are served by Vite instead of sitting next to the bundle.
  context.dynamicLoad = (url, ...rest) => {
    const callback = rest[rest.length - 1];
    const absolute = url.startsWith('http') ? url : `${origin}${url}`;
    record.loaded.push(absolute);
    fetchText(absolute)
      .then((code) => {
        run(code, absolute);
        if (typeof callback === 'function') callback(null);
      })
      .catch((error) => {
        record.errors.push(`dynamicLoad ${absolute}: ${error.message}`);
        if (typeof callback === 'function') callback(error);
      });
  };

  context.__HIPPYNATIVEGLOBAL__ = {
    OS: 'android',
    Platform: {
      OS: 'android',
      APILevel: 30,
      SDKVersion: '3.3.8',
      Localization: { country: 'CN', language: 'zh', direction: 0 },
    },
    Dimensions: {
      windowPhysicalPixels: {
        width: 1080, height: 1920, scale: 3, fontScale: 1, statusBarHeight: 60, navigationBarHeight: 0,
      },
      screenPhysicalPixels: {
        width: 1080, height: 1920, scale: 3, fontScale: 1, statusBarHeight: 60, navigationBarHeight: 0,
      },
    },
  };

  context.console = {
    log: (...args) => record.logs.push(args.join(' ')),
    warn: (...args) => record.logs.push(args.join(' ')),
    info: (...args) => record.logs.push(args.join(' ')),
    error: (...args) => record.errors.push(args.map(String).join(' ')),
    debug: () => {},
  };
  context.setTimeout = setTimeout;
  context.clearTimeout = clearTimeout;
  context.setInterval = setInterval;
  context.clearInterval = clearInterval;
  context.requestIdleCallback = cb => setTimeout(() => cb({ timeRemaining: () => 10 }), 0);
  context.cancelIdleCallback = clearTimeout;
  context.fetch = fetch;
  // Hippy installs a WebSocket implementation from its framework JS; Node's own stands in.
  context.WebSocket = WebSocket;
  context.Hippy = {};

  run(fs.readFileSync(path.join(libDir, 'global/Others.js'), 'utf8'), 'lib/global/Others.js');
  run('__GLOBAL__.appRegister = {}; __GLOBAL__.jsModuleList = {};', 'lib/global/android/global.js');
  run(fs.readFileSync(path.join(libDir, 'global/Platform.js'), 'utf8'), 'lib/global/Platform.js');
  run(fs.readFileSync(path.join(libDir, 'global/Event.js'), 'utf8'), 'lib/global/Event.js');

  context.Hippy.device.window = { width: 360, height: 640, scale: 3, statusBarHeight: 20 };
  context.Hippy.device.screen = { width: 360, height: 640, scale: 3, statusBarHeight: 20 };
  context.Hippy.device.pixelRatio = 3;

  /*
   * The `websocket` native module.
   *
   * `@hippy/vue-next` installs its own `global.WebSocket` on top of this, replacing whatever was
   * there, so the dev client ends up talking to native exactly as it does on a device. Emulating
   * the module — rather than leaving Node's WebSocket in place — is what makes the HMR path here
   * the same one that runs in production.
   */
  const sockets = new Map();
  let nextSocketId = 1;

  const emitSocketEvent = (id, type, data) => {
    const dispatcher = context.__GLOBAL__?.jsModuleList?.EventDispatcher;
    dispatcher?.receiveNativeEvent(['hippyWebsocketEvents', { id, type, data }]);
  };

  context.Hippy.bridge = {
    callNative: (...args) => {
      record.nativeCalls.push(args);
      const [module, method, params] = args;
      if (module !== 'websocket') return undefined;
      const socket = sockets.get(params?.id);
      if (method === 'send') socket?.send(params.data);
      if (method === 'close') socket?.close(params.code, params.reason);
      return undefined;
    },
    callNativeWithPromise: (...args) => {
      record.nativeCalls.push(args);
      const [module, method, params] = args;
      if (module !== 'websocket' || method !== 'connect') return Promise.resolve();

      const id = nextSocketId;
      nextSocketId += 1;
      const protocols = params.headers?.['Sec-WebSocket-Protocol'];
      const socket = new WebSocket(params.url, protocols ? protocols.split(',') : undefined);
      sockets.set(id, socket);

      socket.onopen = () => emitSocketEvent(id, 'onOpen');
      socket.onmessage = event => emitSocketEvent(id, 'onMessage', event.data);
      socket.onclose = event => emitSocketEvent(id, 'onClose', { code: event.code, reason: event.reason });
      socket.onerror = event => emitSocketEvent(id, 'onError', { reason: String(event?.message ?? event) });

      return Promise.resolve({ code: 0, id });
    },
  };
  context.Hippy.document = {
    createNode: () => {},
    updateNode: () => {},
    deleteNode: () => {},
    flushBatch: () => {},
    endBatch: () => {},
    callUIFunction: (...args) => record.nativeCalls.push(['callUIFunction', ...args]),
    sendRenderError: (err) => { if (err) throw err; },
  };
  context.Hippy.SceneBuilder = class SceneBuilder {
    constructor(rootViewId) {
      this.rootViewId = rootViewId;
      record.sceneBuilders.push(this);
    }

    create(nodes) {
      record.createdNodes.push(...nodes);
      return this;
    }

    update() { return this; }
    delete() { return this; }
    move() { return this; }
    addEventListener() { return this; }
    removeEventListener() { return this; }
    build() { this.built = true; return this; }
  };

  return { context, run, record };
}

/** Poll until `predicate` holds, so the run does not depend on fixed sleeps. */
async function until(predicate, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await wait(50);
  }
  return false;
}

const server = await createServer({
  root: demoDir,
  configFile: path.join(demoDir, 'vite.config.mjs'),
  logLevel: 'error',
  server: { host: '127.0.0.1', port: PORT, ws: { host: '127.0.0.1', port: PORT } },
});
await server.listen();

const origin = `http://127.0.0.1:${PORT}`;

// Warm the dependency optimiser before the device connects: its first run restarts the server,
// which would otherwise drop the app's requests mid-load.
await fetchText(`${origin}/src/main-native.ts`);
await wait(1000);

const device = createDevice(origin);

const editedFile = path.join(demoDir, 'src/components/demo/demo-button.vue');
const originalSource = fs.readFileSync(editedFile, 'utf8');

try {
  const bootstrap = await fetchText(`${origin}/index.bundle?platform=android`);

  step('bootstrap is a classic script', !/^\s*(?:import|export)\s/m.test(bootstrap));
  step('bootstrap carries the module loader', bootstrap.includes('global.System'));

  device.run(bootstrap, 'index.bundle');
  step('bootstrap registers the app', Object.keys(device.context.__GLOBAL__.appRegister).includes('Demo'));

  device.run('global.__loadInstance__({ name: "Demo", id: 1, params: {} })', 'engine:loadInstance');

  const rendered = await until(() => device.record.createdNodes.length > 0);
  step('app renders through SceneBuilder', rendered, `${device.record.createdNodes.length} nodes`);

  const moduleRequests = device.record.loaded.filter(url => url.includes('/src/'));
  step('modules are fetched individually over HTTP', moduleRequests.length > 5,
    `${device.record.loaded.length} requests`);

  const servedEntry = await fetchText(`${origin}/src/main-native.ts`);
  step('served modules are System.register scripts', servedEntry.includes('System.register('));

  // Any SFC gets a hot context, which is where the client import is injected.
  const servedComponent = await fetchText(`${origin}/src/app.vue`);
  step('modules import the Hippy dev client, not Vite\'s browser one',
    !servedComponent.includes('/@vite/client') && servedComponent.includes('hippy-vite-client'));

  const styles = device.context.__HIPPY_VUE_STYLES__;
  step('stylesheets arrive as parsed rules',
    Array.isArray(styles) ? styles.length > 0 : styles === undefined,
    Array.isArray(styles) ? `${styles.length} rules pending` : 'consumed by the runtime');

  // --- HMR -----------------------------------------------------------------
  const clientState = () => device.context.__HIPPY_VITE_CLIENT__;
  step('dev client is running on the device', Boolean(clientState()),
    clientState() ? `socket ${clientState().url}` : 'client module never executed');

  const connected = await until(() => clientState()?.connected);
  step('dev client connected to the HMR socket', connected);

  const before = device.record.logs.length;
  fs.writeFileSync(editedFile, originalSource.replace('按钮和状态绑定', '按钮和状态绑定 (edited)'));

  const hotUpdated = await until(() => device.record.logs
    .slice(before)
    .some(line => line.includes('hot updated')));
  step('an edit produces a hot update', hotUpdated,
    device.record.logs.slice(before).filter(l => l.includes('[hippy-vite]')).join(' | '));

  const reloaded = device.record.nativeCalls.some(call => call[0] === 'DevMenu' && call[1] === 'reload');
  step('the app was patched rather than restarted', !reloaded);
} finally {
  fs.writeFileSync(editedFile, originalSource);
  await server.close();
}

console.log('\n=== hippy-vue-next-demo / vite dev ===');
for (const { label, ok, detail } of results) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  -- ${detail}` : ''}`);
}

const { createdNodes, errors, logs } = device.record;
const nodeNames = [...new Set(createdNodes.map(node => node?.[0]?.name).filter(Boolean))];
console.log(`  -- nodes created: ${createdNodes.length}`);
if (nodeNames.length) console.log(`  -- node types rendered: ${nodeNames.join(', ')}`);

const clientLogs = logs.filter(line => line.includes('[hippy-vite]'));
if (clientLogs.length) console.log(`  -- dev client: ${clientLogs.join(' | ')}`);
if (errors.length) console.log(`  -- errors: ${errors.slice(0, 3).join(' | ')}`);

process.exit(results.every(result => result.ok) ? 0 : 1);
