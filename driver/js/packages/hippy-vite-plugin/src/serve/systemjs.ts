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
 * A module loader for the `System.register` format, running on the Hippy engines.
 *
 * In development the device behaves like a browser that happens to have no ESM: Vite serves one
 * transformed module per request, and something on the device has to fetch, link and execute them.
 * That is what this loader is. Modules arrive as `System.register([deps], declare)` -- a classic
 * script, which is the only thing `Scope::RunScript` accepts -- and are fetched through
 * `global.dynamicLoad`, the same native primitive child bundles already use.
 *
 * Fetching through `dynamicLoad` rather than `eval` matters: the engine evaluates the response
 * itself, so this works where `eval` is unavailable, and the debugger sees a real script with its
 * own URL.
 *
 * Linking follows the `System.register` contract: `instantiate` runs `declare` to collect setters
 * and the execute body, linking waits only on each dependency's *instantiation* so import cycles
 * cannot deadlock, and execution is post-order over the dependency graph.
 */
export const SYSTEMJS_RUNTIME = `(function () {
  var global = (0,eval)("this");
  if (global.System) return;

  var registry = {};
  var lastRegister;
  var toStringTag = typeof Symbol !== 'undefined' && Symbol.toStringTag;

  function resolveUrl(specifier, parentUrl) {
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(specifier)) return specifier;
    if (!parentUrl) return specifier;

    var origin = parentUrl.match(/^[a-zA-Z][a-zA-Z0-9+.-]*:\\/\\/[^\\/]*/);
    origin = origin ? origin[0] : '';

    if (specifier.indexOf('//') === 0) {
      return parentUrl.slice(0, parentUrl.indexOf(':') + 1) + specifier;
    }
    if (specifier.charAt(0) === '/') return origin + specifier;
    if (specifier.charAt(0) !== '.') return origin + '/' + specifier;

    // Resolve './' and '../' against the parent's directory, keeping any query string out of it.
    var parentPath = parentUrl.slice(origin.length).split('?')[0];
    var segments = parentPath.split('/');
    segments.pop();

    var query = '';
    var queryAt = specifier.indexOf('?');
    if (queryAt !== -1) {
      query = specifier.slice(queryAt);
      specifier = specifier.slice(0, queryAt);
    }

    var parts = specifier.split('/');
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      if (part === '.' || part === '') continue;
      if (part === '..') segments.pop();
      else segments.push(part);
    }
    return origin + segments.join('/') + query;
  }

  function createNamespace() {
    var ns = Object.create(null);
    if (toStringTag) Object.defineProperty(ns, toStringTag, { value: 'Module' });
    return ns;
  }

  function getOrCreateLoad(id) {
    var existing = registry[id];
    if (existing) return existing;

    var load = registry[id] = {
      id: id,
      ns: createNamespace(),
      setters: [],
      deps: undefined,
      execute: undefined,
      error: undefined,
      hoisted: false,
      executed: false,
      executing: undefined,
      topLevel: undefined,
      instantiated: undefined,
      linked: undefined
    };

    load.instantiated = Promise.resolve()
      .then(function () { return fetchRegistration(id); })
      .then(function (registration) {
        if (!registration) throw new Error('[hippy-vite] module did not register: ' + id);

        function _export(name, value) {
          // A hoisted export is visible to importers before this module executes, which is what
          // makes function declarations usable across an import cycle.
          load.hoisted = true;
          var changed = false;
          if (typeof name === 'string') {
            if (!(name in load.ns) || load.ns[name] !== value) {
              load.ns[name] = value;
              changed = true;
            }
          } else {
            for (var key in name) {
              var next = name[key];
              if (!(key in load.ns) || load.ns[key] !== next) {
                load.ns[key] = next;
                changed = true;
              }
            }
            if (name && name.__esModule) load.ns.__esModule = name.__esModule;
          }
          if (changed) {
            for (var i = 0; i < load.setters.length; i++) {
              if (load.setters[i]) load.setters[i](load.ns);
            }
          }
          return value;
        }

        var context = registration[1].length === 2 ? {
          import: function (specifier) { return System['import'](specifier, id); },
          meta: System.createContext(id)
        } : undefined;

        var declared = registration[1](_export, context);
        load.execute = declared.execute || function () {};
        return [registration[0] || [], declared.setters || []];
      }, function (error) {
        load.error = error;
        throw error;
      });

    // Linking waits on each dependency's instantiation only, never on its linking, so a cycle
    // resolves instead of deadlocking.
    load.linked = load.instantiated.then(function (result) {
      var depIds = result[0];
      var setters = result[1];
      return Promise.all(depIds.map(function (depId, index) {
        var setter = setters[index];
          return Promise.resolve(System.resolve(depId, id)).then(function (resolvedId) {
          var dep = getOrCreateLoad(resolvedId);
          return Promise.resolve(dep.instantiated).then(function () {
            if (setter) {
              dep.setters.push(setter);
              // A dependency that already hoisted its exports, or already ran, has values now.
              if (dep.hoisted || dep.executed) setter(dep.ns);
            }
            return dep;
          });
        });
      })).then(function (deps) { load.deps = deps; });
    });

    return load;
  }

  function fetchRegistration(url) {
    return new Promise(function (resolve, reject) {
      if (typeof global.dynamicLoad !== 'function') {
        reject(new Error('[hippy-vite] global.dynamicLoad is missing; the engine cannot fetch ' + url));
        return;
      }
      global.dynamicLoad(url, function (error) {
        if (error) {
          reject(error);
          return;
        }
        var registration = lastRegister;
        lastRegister = undefined;
        resolve(registration);
      });
    });
  }

  function linkAll(load, seen) {
    if (seen[load.id]) return;
    seen[load.id] = true;
    return Promise.resolve(load.linked).then(function () {
      return Promise.all(load.deps.map(function (dep) { return linkAll(dep, seen); }));
    });
  }

  /**
   * Execute a module after its dependencies, and say nothing when that finished synchronously.
   *
   * Returning undefined for the common case is what keeps ordering correct: a caller only defers
   * to a microtask when a dependency actually needs one (top-level await), so a module can rely on
   * its imports being initialised by the time its own body runs. Returning a promise every time
   * would push every module into the microtask queue and let a parent overtake its own dependency.
   *
   * Re-entering a module that is still on the stack returns undefined as well, which is what makes
   * an import cycle resolve instead of deadlock -- the same semantics ES modules have.
   */
  function executeAll(load, seen) {
    if (seen[load.id]) return undefined;
    seen[load.id] = true;

    if (!load.execute) {
      if (load.error) throw load.error;
      // Either already finished, or still awaiting its own top-level await.
      return load.executing;
    }

    var pending;
    for (var i = 0; i < load.deps.length; i++) {
      var result = executeAll(load.deps[i], seen);
      if (result) (pending = pending || []).push(result);
    }

    function run() {
      var execute = load.execute;
      load.execute = undefined;
      var maybePromise;
      try {
        maybePromise = execute.call(undefined);
      } catch (error) {
        load.error = error;
        throw error;
      }
      if (maybePromise && typeof maybePromise.then === 'function') {
        load.executing = maybePromise.then(function () {
          load.executed = true;
          load.executing = undefined;
        });
        return load.executing;
      }
      load.executed = true;
      return undefined;
    }

    return pending ? Promise.all(pending).then(run) : run();
  }

  var System = {
    registry: registry,

    register: function (deps, declare) {
      lastRegister = [deps, declare];
    },

    getRegister: function () {
      var registration = lastRegister;
      lastRegister = undefined;
      return registration;
    },

    resolve: function (specifier, parentUrl) {
      return resolveUrl(specifier, parentUrl || global.__HIPPY_VITE_BASE_URL__);
    },

    createContext: function (parentId) {
      return {
        url: parentId,
        env: global.__HIPPY_VITE_ENV__ || {},
        resolve: function (specifier, parentUrl) {
          return System.resolve(specifier, parentUrl || parentId);
        }
      };
    },

    /** Publish an already-materialised module, so it is never fetched. */
    set: function (id, namespace) {
      var load = getOrCreateLoad(id);
      load.ns = namespace;
      load.hoisted = true;
      load.executed = true;
      load.execute = undefined;
      load.deps = [];
      load.instantiated = Promise.resolve([[], []]);
      load.linked = Promise.resolve();
      load.topLevel = Promise.resolve(namespace);
      return namespace;
    },

    'import': function (specifier, parentUrl) {
      return Promise.resolve()
        .then(function () { return System.resolve(specifier, parentUrl); })
        .then(function (id) {
          var load = getOrCreateLoad(id);
          if (load.topLevel) return load.topLevel;
          load.topLevel = linkAll(load, {})
            .then(function () { return executeAll(load, {}); })
            .then(function () { return load.ns; });
          return load.topLevel;
        });
    }
  };

  global.System = System;
})();
`;
