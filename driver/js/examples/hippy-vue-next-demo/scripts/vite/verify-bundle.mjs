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
 * Run a pair of Hippy bundles the way the native side would, and report what the business code
 * did.
 *
 * This emulates the contract implemented by `Scope::RunScript` and `Scope::LoadInstance`:
 * every bundle is evaluated as a classic script in one shared global scope, then native calls
 * `global.__loadInstance__`. The Hippy core JS from `driver/js/lib` is reused verbatim so the
 * globals the business bundle sees are the real ones; only the pieces that are C++ bindings in
 * production (SceneBuilder, the bridge, timers) are replaced with recorders.
 *
 * Usage: node ./scripts/vite/verify-bundle.mjs <vendor.js> <index.js>
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const libDir = path.resolve(scriptDir, '../../../../lib');

const [vendorPath, indexPath] = process.argv.slice(2);
if (!vendorPath || !indexPath) {
  console.error('usage: node ./scripts/vite/verify-bundle.mjs <vendor.js> <index.js>');
  process.exit(1);
}

function createEngine() {
  const record = {
    sceneBuilders: [],
    createdNodes: [],
    nativeCalls: [],
    dynamicLoads: [],
    logs: [],
    errors: [],
  };

  const context = vm.createContext({});
  const run = (code, name) => vm.runInContext(code, context, { filename: name });

  // `global.dynamicLoad` is how native fetches a child bundle and evaluates it in this same
  // context (ContextifyModule::LoadUntrustedContent -> Scope::RunJS).
  context.dynamicLoad = (url, ...rest) => {
    const callback = rest[rest.length - 1];
    record.dynamicLoads.push(url);
    try {
      const file = path.resolve(context.__HIPPYCURDIR__, path.basename(url));
      run(fs.readFileSync(file, 'utf8'), path.basename(file));
      if (typeof callback === 'function') callback(null);
    } catch (err) {
      if (typeof callback === 'function') callback(err);
      else throw err;
    }
  };

  // Mirrors `RegisterGlobalObjectAndGlobalConfig`: native publishes the global object as `global`
  // and the device config as `__HIPPYNATIVEGLOBAL__`. Notably there is no window/document/self.
  run('globalThis.global = globalThis;', 'engine:global');
  context.__HIPPYNATIVEGLOBAL__ = {
    OS: 'android',
    Platform: { OS: 'android', APILevel: 30, SDKVersion: '3.3.8', Localization: { country: 'CN', language: 'zh', direction: 0 } },
    Dimensions: {
      windowPhysicalPixels: { width: 1080, height: 1920, scale: 3, fontScale: 1, statusBarHeight: 60, navigationBarHeight: 0 },
      screenPhysicalPixels: { width: 1080, height: 1920, scale: 3, fontScale: 1, statusBarHeight: 60, navigationBarHeight: 0 },
    },
  };
  context.__HIPPYCURDIR__ = path.dirname(path.resolve(vendorPath));
  context.console = {
    log: (...a) => record.logs.push(a.join(' ')),
    warn: (...a) => record.logs.push(a.join(' ')),
    info: (...a) => record.logs.push(a.join(' ')),
    error: (...a) => record.errors.push(a.join(' ')),
    debug: () => {},
  };
  context.setTimeout = setTimeout;
  context.clearTimeout = clearTimeout;
  context.setInterval = setInterval;
  context.clearInterval = clearInterval;
  context.requestIdleCallback = cb => setTimeout(() => cb({ timeRemaining: () => 10 }), 0);
  context.cancelIdleCallback = clearTimeout;
  context.Hippy = {};

  // Real Hippy core JS: app registration, event bus and the __loadInstance__ entry point.
  run(fs.readFileSync(path.join(libDir, 'global/Others.js'), 'utf8'), 'lib/global/Others.js');
  run('__GLOBAL__.appRegister = {}; __GLOBAL__.jsModuleList = {};', 'lib/global/android/global.js');
  run(fs.readFileSync(path.join(libDir, 'global/Platform.js'), 'utf8'), 'lib/global/Platform.js');
  run(fs.readFileSync(path.join(libDir, 'global/Event.js'), 'utf8'), 'lib/global/Event.js');

  // C++ bindings, replaced with recorders.
  context.Hippy.device.window = { width: 360, height: 640, scale: 3, statusBarHeight: 20 };
  context.Hippy.device.screen = { width: 360, height: 640, scale: 3, statusBarHeight: 20 };
  context.Hippy.device.pixelRatio = 3;
  context.Hippy.bridge = {
    callNative: (...args) => record.nativeCalls.push(args),
    callNativeWithPromise: (...args) => {
      record.nativeCalls.push(args);
      return Promise.resolve();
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

const engine = createEngine();
const results = [];

function step(label, fn) {
  try {
    fn();
    results.push({ label, ok: true });
  } catch (err) {
    results.push({ label, ok: false, error: err });
  }
}

step('vendor bundle evaluates', () => {
  engine.run(fs.readFileSync(vendorPath, 'utf8'), path.basename(vendorPath));
});

step('vendor publishes the shared registry', () => {
  const keys = engine.run(
    'Object.keys((0,eval)("this").hippyVueBase || (0,eval)("this").hippyReactBase || (0,eval)("this").__hippyVendorRegistry || {})',
    'check',
  );
  if (!keys || !keys.length) throw new Error('no shared module registry found on global');
});

/*
 * Keep a copy of every rule the bundle pushes.
 *
 * `@hippy/vue-next` drains `__HIPPY_VUE_STYLES__` when it builds its selector map, so by the time
 * the app has started the global says nothing about whether any styling arrived at all.
 */
engine.run(`(function () {
  var global = (0,eval)("this");
  var value = global.__HIPPY_VUE_STYLES__ || [];
  global.__hippyRecordedStyles = [];
  Object.defineProperty(global, '__HIPPY_VUE_STYLES__', {
    configurable: true,
    get: function () { return value; },
    set: function (next) {
      value = next;
      if (next && next.length) global.__hippyRecordedStyles = next.slice();
    },
  });
})();`, 'engine:style-recorder');

step('business bundle evaluates', () => {
  engine.run(fs.readFileSync(indexPath, 'utf8'), path.basename(indexPath));
});

step('stylesheets reach the runtime as parsed rules', () => {
  const rules = engine.run('(0,eval)("this").__hippyRecordedStyles || []', 'check');
  if (!rules.length) {
    throw new Error('nothing was pushed to __HIPPY_VUE_STYLES__; the stylesheets were either '
      + 'emitted as a CSS asset or dropped');
  }
  if (!rules.some(rule => rule?.selectors?.length && rule?.declarations?.length)) {
    throw new Error('styles were pushed but carry no compiled selectors');
  }
});

/*
 * `styleOptions.beforeLoadStyle` is handed a declaration before the runtime drops the unit itself,
 * which is where a project scales `px` against the window width — and that hook tests for a string
 * ending in `px`. Resolving the unit at build time would skip the adaptation with no error.
 */
step('lengths keep their px unit, so a runtime hook can still scale them', () => {
  const rules = engine.run('(0,eval)("this").__hippyRecordedStyles || []', 'check');
  const declarations = rules.flatMap(rule => rule.declarations ?? []);

  const withUnit = declarations.filter(d => typeof d.value === 'string' && /^-?[\d.]+px$/.test(d.value));
  if (!withUnit.length) throw new Error('every length was resolved to a number at build time');

  // Zero is the one length with nothing to scale, and a stylesheet writes it without a unit.
  const resolved = declarations.filter(d => /^(?:width|height|margin|padding)/i.test(d.property ?? '')
    && typeof d.value === 'number' && d.value !== 0);
  if (resolved.length) {
    const sample = resolved.slice(0, 3).map(d => `${d.property}: ${d.value}`).join(', ');
    throw new Error(`lengths reached native as bare numbers: ${sample}`);
  }
});

/*
 * The Tailwind rename runs over the stylesheet and over the finished chunk separately, so the
 * failure to watch for is one side being renamed and the other not: the runtime would then match
 * nothing and every node would render unstyled, silently.
 */
step('every class selector is spelled the way the code spells it', () => {
  const rules = engine.run('(0,eval)("this").__hippyRecordedStyles || []', 'check');
  const selectors = [...new Set(rules.flatMap(rule => rule.selectors ?? []))];
  const code = fs.readFileSync(indexPath, 'utf8');

  const escaped = selectors.filter(selector => selector.includes('\\'));
  if (escaped.length) {
    throw new Error(`selectors kept a CSS escape no engine accepts in a class: ${escaped.join(', ')}`);
  }

  // Plain single-class selectors only: anything scoped, descendant or id-based is not a bare class.
  const missing = selectors
    .filter(selector => /^\.[A-Za-z0-9_-]+$/.test(selector))
    .filter(selector => !code.includes(selector.slice(1)));
  if (missing.length) {
    throw new Error(`selectors match no class anywhere in the bundle: ${missing.join(', ')}`);
  }
});

step('business bundle registers the app', () => {
  const names = engine.run('Object.keys(__GLOBAL__.appRegister)', 'check');
  if (!names.includes('Demo')) {
    throw new Error(`expected app "Demo" to be registered, got [${names.join(', ')}]`);
  }
});

step('native loadInstance renders a scene', () => {
  engine.run('global.__loadInstance__({ name: "Demo", id: 1, params: {} })', 'engine:loadInstance');
});

// hippy-react flushes its node batch in a microtask, so let the queue drain before asserting.
await new Promise(resolve => setTimeout(resolve, 50));

step('scene builder received nodes', () => {
  const { sceneBuilders, createdNodes } = engine.record;
  if (!sceneBuilders.length) throw new Error('no SceneBuilder was constructed');
  if (!createdNodes.length) throw new Error('SceneBuilder.create() was never called with nodes');
  if (!sceneBuilders.some(b => b.built)) throw new Error('SceneBuilder.build() was never called');
});

// Child bundles are whatever sits next to the entry bundles; native loads them through the same
// `dynamicLoad` path, so evaluating them here exercises the full round trip.
const bundleDir = path.dirname(path.resolve(indexPath));
const childBundles = fs.readdirSync(bundleDir)
  .filter(f => f.endsWith('.js'))
  .filter(f => ![path.basename(vendorPath), path.basename(indexPath)].includes(f));

if (childBundles.length) {
  step(`child bundles load via dynamicLoad (${childBundles.length})`, () => {
    for (const file of childBundles) {
      let failure = null;
      engine.context.dynamicLoad(file, err => { failure = err; });
      if (failure) throw new Error(`${file}: ${failure.message}`);
    }
  });
}

const label = `${path.basename(path.dirname(path.resolve(indexPath)))}/${path.basename(indexPath)}`;
console.log(`\n=== ${label} ===`);
for (const { label: name, ok, error } of results) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (error) console.log(`        ${error.message}`);
}

const { sceneBuilders, createdNodes, nativeCalls, dynamicLoads, errors } = engine.record;
console.log(`  -- SceneBuilder instances: ${sceneBuilders.length}, nodes created: ${createdNodes.length}, `
  + `native calls: ${nativeCalls.length}`);
if (dynamicLoads.length) console.log(`  -- child bundles loaded: ${dynamicLoads.join(', ')}`);
if (createdNodes.length) {
  // A translated node is `[nativeNode, refInfo]`; `nativeNode.name` is the native component name.
  const names = [...new Set(createdNodes.map(n => n?.[0]?.name).filter(Boolean))];
  console.log(`  -- node types rendered: ${names.join(', ')}`);
}
if (errors.length) console.log(`  -- console.error output: ${errors.slice(0, 3).join(' | ')}`);

process.exit(results.every(r => r.ok) ? 0 : 1);
