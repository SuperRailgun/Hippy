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
 * The two halves of the development bootstrap: the module loader that runs on the device, and the
 * script that starts the app.
 *
 * Both are exercised in a `vm` with the globals a Hippy engine provides — no `window`, no ESM, and
 * scripts arriving only through `global.dynamicLoad`.
 */

import assert from 'node:assert/strict';
import vm from 'node:vm';
import { describe, it } from 'node:test';
import { renderIndexBundle } from '../src/serve/entry.ts';
import { SYSTEMJS_RUNTIME } from '../src/serve/systemjs.ts';

/** A device whose `dynamicLoad` serves modules from a map instead of the network. */
function createLoader(modules: Record<string, string>) {
  const context = vm.createContext({});
  const run = (code: string, name: string) => vm.runInContext(code, context, { filename: name });
  const executed: string[] = [];

  run('globalThis.global = globalThis;', 'engine:global');
  (context as Record<string, unknown>).__executed = executed;
  (context as Record<string, unknown>).dynamicLoad = (url: string, callback: (err: unknown) => void) => {
    const source = modules[url];
    if (source === undefined) {
      callback(new Error(`no module at ${url}`));
      return;
    }
    // Native fetches asynchronously, so the loader must not depend on a synchronous answer.
    setTimeout(() => {
      try {
        run(source, url);
        callback(null);
      } catch (error) {
        callback(error);
      }
    }, 0);
  };

  run(SYSTEMJS_RUNTIME, 'systemjs');
  return { context, run, executed };
}

describe('the device module loader', () => {
  it('executes dependencies before the module that imports them', async () => {
    const loader = createLoader({
      'http://host/entry.js': `System.register(["./dep.js"], function (_export, _context) {
        var value;
        return {
          setters: [function (dep) { value = dep.value; }],
          execute: function () {
            global.__executed.push("entry");
            _export("result", value + 1);
          }
        };
      });`,
      'http://host/dep.js': `System.register([], function (_export) {
        return {
          setters: [],
          execute: function () {
            global.__executed.push("dep");
            _export("value", 41);
          }
        };
      });`,
    });

    const namespace = await loader.run(
      'System.import("http://host/entry.js")',
      'test:import',
    ) as { result: number };

    assert.deepEqual(loader.executed, ['dep', 'entry']);
    assert.equal(namespace.result, 42);
  });

  it('resolves an import cycle instead of deadlocking', async () => {
    // `a` and `b` import each other; `b` reads a value `a` exported before it ran, which is what
    // hoisted exports are for and the case Vite's pre-bundled dependencies actually hit.
    const loader = createLoader({
      'http://host/a.js': `System.register(["./b.js"], function (_export, _context) {
        var fromB;
        _export("name", "a");
        return {
          setters: [function (b) { fromB = b.name; }],
          execute: function () {
            global.__executed.push("a");
            _export("seen", fromB);
          }
        };
      });`,
      'http://host/b.js': `System.register(["./a.js"], function (_export, _context) {
        var fromA;
        _export("name", "b");
        return {
          setters: [function (a) { fromA = a.name; }],
          execute: function () {
            global.__executed.push("b");
            _export("seen", fromA);
          }
        };
      });`,
    });

    const namespace = await loader.run(
      'System.import("http://host/a.js")',
      'test:import',
    ) as { seen: string };

    assert.equal(loader.executed.length, 2);
    assert.equal(namespace.seen, 'b');
  });

  it('waits for a module whose body uses top-level await', async () => {
    const loader = createLoader({
      'http://host/entry.js': `System.register(["./slow.js"], function (_export) {
        var ready;
        return {
          setters: [function (slow) { ready = slow.ready; }],
          execute: function () {
            global.__executed.push("entry:" + ready);
          }
        };
      });`,
      'http://host/slow.js': `System.register([], function (_export) {
        return {
          setters: [],
          execute: function () {
            return Promise.resolve().then(function () {
              global.__executed.push("slow");
              _export("ready", true);
            });
          }
        };
      });`,
    });

    await loader.run('System.import("http://host/entry.js")', 'test:import');
    assert.deepEqual(loader.executed, ['slow', 'entry:true']);
  });

  it('reports a module that fails to load', async () => {
    const loader = createLoader({});
    await assert.rejects(
      loader.run('System.import("http://host/missing.js")', 'test:import') as Promise<unknown>,
      /no module at/,
    );
  });
});

describe('the development bootstrap', () => {
  /** Run the bootstrap against a stubbed `Hippy.register` and report what it did. */
  function bootAndRegister() {
    const context = vm.createContext({});
    const run = (code: string, name: string) => vm.runInContext(code, context, { filename: name });
    const registered: { name: string; callback: (props: unknown) => void }[] = [];
    const imported: string[] = [];

    run('globalThis.global = globalThis;', 'engine:global');
    (context as Record<string, unknown>).console = { error: () => {}, log: () => {} };
    (context as Record<string, unknown>).Hippy = {
      register: {
        regist: (name: string, callback: (props: unknown) => void) => {
          registered.push({ name, callback });
        },
      },
    };

    run(renderIndexBundle({
      bundleName: 'Demo',
      entryUrl: 'http://host/src/main.ts',
      baseUrl: 'http://host',
      platform: 'android',
    }), 'index.bundle');

    // The loader is real, so replace the fetch half with a recorder.
    (context as Record<string, unknown>).__imported = imported;
    run('System.import = function (url) { global.__imported.push(url); return Promise.resolve({}); };', 'stub');

    return { context, run, registered, imported };
  }

  it('registers the app name native was given', () => {
    const boot = bootAndRegister();
    assert.deepEqual(boot.registered.map(entry => entry.name), ['Demo']);
  });

  it('loads the entry when native starts the app', () => {
    const boot = bootAndRegister();
    boot.registered[0]!.callback({ rootViewId: 7 });
    assert.deepEqual(boot.imported, ['http://host/src/main.ts']);
  });

  it('replays the start props to the app\'s own registration', () => {
    const boot = bootAndRegister();
    const superProps = { rootViewId: 7 };
    boot.registered[0]!.callback(superProps);

    // The app calls `regist` itself once its entry finishes loading, long after native moved on.
    let received: unknown = null;
    (boot.context as Record<string, unknown>).__appCallback = (props: unknown) => { received = props; };
    boot.run('global.Hippy.register.regist("Demo", global.__appCallback)', 'app:regist');

    assert.equal(boot.registered.length, 1, 'the second registration must not reach native');
    assert.deepEqual(received, superProps);
  });

  it('publishes the style globals the runtime drains', () => {
    const boot = bootAndRegister();
    boot.run('global.__insertHippyStyle(\'[{"hash":"h"}]\', "h")', 'style:insert');
    boot.run('global.__removeHippyStyle("h")', 'style:remove');

    // Read back as JSON: values built inside the `vm` come from another realm, so their
    // prototypes never match the host's.
    assert.equal(boot.run('JSON.stringify(global.__HIPPY_VUE_STYLES__)', 'read'), '[{"hash":"h"}]');
    assert.equal(boot.run('JSON.stringify(global.__HIPPY_VUE_DISPOSE_STYLES__)', 'read'), '["h"]');
  });
});
